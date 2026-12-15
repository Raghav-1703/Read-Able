// Focused Phase 1 checks for createDocumentFromFile with in-memory Multer buffers and Vercel Blob storage
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import express from "express";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { default: prisma } = await import("../src/config/database.js");
const { resolveMaxUploadMb, DEFAULT_MAX_UPLOAD_MB } = await import("../src/config/env.js");
const { default: storageService } = await import(
  "../src/shared/storage/storage.service.js"
);
const { createUploadDocumentMiddleware } = await import(
  "../src/shared/middleware/upload.middleware.js"
);
const { errorMiddleware } = await import("../src/shared/middleware/error.middleware.js");
const { validateUploadedPdf } = await import("../src/features/documents/document.validation.js");
const { PayloadTooLargeError } = await import("../src/shared/utils/errors.js");
const documentService = await import("../src/features/documents/document.service.js");

describe("Phase 1: upload buffer + document metadata", () => {
  const blobStore = new Map();
  let originalCreate;
  let originalFindFirst;
  let originalUpdate;
  let originalSaveFile;
  let originalDeleteFile;
  let originalFileExists;
  let originalGetStream;
  let lastSavedUrl;

  before(() => {
    originalSaveFile = storageService.saveFile;
    originalDeleteFile = storageService.deleteFile;
    originalFileExists = storageService.fileExists;
    originalGetStream = storageService.getStream;
    originalCreate = prisma.document.create.bind(prisma.document);
    originalFindFirst = prisma.document.findFirst.bind(prisma.document);
    originalUpdate = prisma.document.update.bind(prisma.document);

    storageService.saveFile = async ({ buffer, originalName, mimeType, userId }) => {
      const url = `https://store-id.private.blob.vercel-storage.com/documents/${userId}/${Date.now()}-${blobStore.size}.pdf`;
      blobStore.set(url, Buffer.from(buffer));
      lastSavedUrl = url;
      return {
        key: url,
        url,
        pathname: url,
        size: buffer.length,
        originalName,
        mimeType: mimeType || "application/pdf",
      };
    };
    storageService.deleteFile = async (url) => blobStore.delete(url);
    storageService.fileExists = async (url) => blobStore.has(url);
    storageService.getStream = async (url) => Readable.from([blobStore.get(url)]);
  });

  after(async () => {
    prisma.document.create = originalCreate;
    prisma.document.findFirst = originalFindFirst;
    prisma.document.update = originalUpdate;
    storageService.saveFile = originalSaveFile;
    storageService.deleteFile = originalDeleteFile;
    storageService.fileExists = originalFileExists;
    storageService.getStream = originalGetStream;

    try {
      await prisma.$disconnect();
    } catch {
      // ignore if DB connection was not opened
    }
  });

  it("uploads the in-memory PDF buffer, stores fileUrl, and verifies blob contents", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4 focused upload test\n%%EOF");
    lastSavedUrl = null;
    prisma.document.findFirst = async () => null;
    prisma.document.create = async ({ data }) => ({
      id: 42,
      ...data,
      createdAt: new Date("2026-10-15T00:00:00.000Z"),
      updatedAt: new Date("2026-10-15T00:00:00.000Z"),
    });

    const document = await documentService.createDocumentFromFile({
      userId: 17,
      file: {
        buffer: pdfBytes,
        size: pdfBytes.length,
        originalname: "Quarterly Report.pdf",
        mimetype: "application/pdf",
      },
      title: "Q3 Report",
    });

    assert.equal(document.id, 42);
    assert.equal(document.userId, 17);
    assert.equal(document.title, "Q3 Report");
    assert.equal(document.fileName, "Quarterly Report.pdf");
    assert.equal(document.fileSize, pdfBytes.length);
    assert.equal(document.mimeType, "application/pdf");
    assert.equal(document.fileUrl, lastSavedUrl);
    assert.match(document.fileUrl, /^https:\/\/store-id\.private\.blob\.vercel-storage\.com\//);
    assert.equal(await storageService.fileExists(document.fileUrl), true);
    assert.equal(blobStore.get(document.fileUrl).equals(pdfBytes), true);
  });

  it("re-uploads missing blob into storage when existing DB record points to a missing fileUrl", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4 recover missing blob test\n%%EOF");
    const staleLegacyKey = "doc-1-missing-local.pdf";

    prisma.document.findFirst = async () => ({
      id: 77,
      userId: 17,
      title: "Missing Legacy Doc",
      fileName: "Missing Legacy Doc.pdf",
      fileUrl: staleLegacyKey,
      fileSize: pdfBytes.length,
      mimeType: "application/pdf",
      contentHash: "existing-hash",
    });
    prisma.document.update = async ({ data }) => ({
      id: 77,
      userId: 17,
      title: "Missing Legacy Doc",
      ...data,
    });

    const recovered = await documentService.createDocumentFromFile({
      userId: 17,
      file: {
        buffer: pdfBytes,
        size: pdfBytes.length,
        originalname: "Missing Legacy Doc.pdf",
        mimetype: "application/pdf",
      },
    });

    assert.equal(recovered.id, 77);
    assert.equal(recovered.duplicate, false);
    assert.notEqual(recovered.fileUrl, staleLegacyKey);
    assert.equal(await storageService.fileExists(recovered.fileUrl), true);
  });

  it("deletes the uploaded blob when PostgreSQL insert fails after saveFile", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4 rollback\n%%EOF");
    lastSavedUrl = null;
    prisma.document.findFirst = async () => null;
    prisma.document.create = async () => {
      throw Object.assign(new Error("insert failed"), { code: "P2003" });
    };

    await assert.rejects(
      () =>
        documentService.createDocumentFromFile({
          userId: 17,
          file: {
            buffer: pdfBytes,
            size: pdfBytes.length,
            originalname: "orphan_prevent.pdf",
            mimetype: "application/pdf",
          },
          title: "Will Fail",
        }),
      (err) => err && err.code === "P2003"
    );

    assert.ok(lastSavedUrl, "saveFile must produce a fileUrl before the database failure");
    assert.equal(await storageService.fileExists(lastSavedUrl), false);
  });
});

describe("MAX_UPLOAD_MB configuration & HTTP 413 handling", () => {
  it("uses default 10 MB when MAX_UPLOAD_MB is unset or empty, parses custom positive values, and rejects invalid values", () => {
    assert.equal(resolveMaxUploadMb(undefined), DEFAULT_MAX_UPLOAD_MB);
    assert.equal(resolveMaxUploadMb(""), DEFAULT_MAX_UPLOAD_MB);
    assert.equal(resolveMaxUploadMb("  "), DEFAULT_MAX_UPLOAD_MB);
    assert.equal(resolveMaxUploadMb("25"), 25);
    assert.equal(resolveMaxUploadMb("2.5"), 2.5);

    assert.throws(() => resolveMaxUploadMb("0"), /positive number/);
    assert.throws(() => resolveMaxUploadMb("-5"), /positive number/);
    assert.throws(() => resolveMaxUploadMb("abc"), /positive number/);
    assert.throws(() => resolveMaxUploadMb("Infinity"), /positive number/);
  });

  it("throws PayloadTooLargeError (413) in validateUploadedPdf when buffer exceeds configured limit", async () => {
    const twoKbPdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2048, "a")]);
    await assert.rejects(
      () =>
        validateUploadedPdf(
          {
            buffer: twoKbPdf,
            size: twoKbPdf.length,
            originalname: "big.pdf",
            mimetype: "application/pdf",
          },
          0.001 // ~1048 bytes
        ),
      (err) =>
        err instanceof PayloadTooLargeError &&
        err.statusCode === 413 &&
        err.message === "PDF is too large. Maximum allowed size is 0.001 MB"
    );
  });

  it("returns HTTP 413 JSON response from Express upload middleware for oversized PDFs (default and custom limits)", async () => {
    const testApp = express();
    testApp.post("/upload-custom", createUploadDocumentMiddleware(0.001), (req, res) => {
      res.status(201).json({ success: true });
    });
    testApp.post("/upload-default", createUploadDocumentMiddleware(), (req, res) => {
      res.status(201).json({ success: true });
    });
    testApp.use(errorMiddleware);

    const server = await new Promise((resolve) => {
      const s = testApp.listen(0, "127.0.0.1", () => resolve(s));
    });

    try {
      const { port } = server.address();

      // Custom limit (0.001 MB) rejects ~2 KB PDF with 413
      const smallOversized = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(2048, "x")]);
      const customForm = new FormData();
      customForm.append("file", new Blob([smallOversized], { type: "application/pdf" }), "over.pdf");
      const customRes = await fetch(`http://127.0.0.1:${port}/upload-custom`, {
        method: "POST",
        body: customForm,
      });
      assert.equal(customRes.status, 413);
      assert.deepEqual(await customRes.json(), {
        success: false,
        message: "PDF is too large. Maximum allowed size is 0.001 MB",
      });

      // Default limit (10 MB) rejects ~10.1 MB PDF with 413
      const tenMbPlus = Buffer.concat([
        Buffer.from("%PDF-1.4\n"),
        Buffer.alloc(10 * 1024 * 1024 + 1024, "x"),
      ]);
      const defaultForm = new FormData();
      defaultForm.append("file", new Blob([tenMbPlus], { type: "application/pdf" }), "huge.pdf");
      const defaultRes = await fetch(`http://127.0.0.1:${port}/upload-default`, {
        method: "POST",
        body: defaultForm,
      });
      assert.equal(defaultRes.status, 413);
      assert.deepEqual(await defaultRes.json(), {
        success: false,
        message: `PDF is too large. Maximum allowed size is ${DEFAULT_MAX_UPLOAD_MB} MB`,
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
