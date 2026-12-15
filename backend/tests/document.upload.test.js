// Focused Phase 1 checks for createDocumentFromFile with in-memory Multer buffers and Vercel Blob storage
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config({ path: path.resolve(__dirname, "../.env") });

const { default: prisma } = await import("../src/config/database.js");
const { default: storageService } = await import(
  "../src/shared/storage/storage.service.js"
);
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
