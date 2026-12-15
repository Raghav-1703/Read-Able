// Automated test suite for LocalStorageProvider, VercelBlobStorageProvider, and provider selection
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { LocalStorageProvider } from "../src/shared/storage/local.storage.js";
import { VercelBlobStorageProvider } from "../src/shared/storage/blob.storage.js";
import {
  createStorageProvider,
  resolveStorageProviderName,
} from "../src/shared/storage/storage.service.js";
import { AppError, ValidationError, NotFoundError } from "../src/shared/utils/errors.js";

function createMockBlobSdk() {
  const store = new Map();

  const makeNotFound = () => {
    const err = new Error("Vercel Blob: The requested blob does not exist");
    err.name = "BlobNotFoundError";
    return err;
  };

  return {
    store,
    sdk: {
      async put(pathname, body, options) {
        assert.equal(options.access, "private", "Blobs must be stored with private access");
        const buf = Buffer.isBuffer(body) ? Buffer.from(body) : Buffer.from(body);
        const url = `https://store-id.private.blob.vercel-storage.com/${pathname}`;
        store.set(url, {
          url,
          pathname,
          buffer: buf,
          contentType: options.contentType || "application/pdf",
        });
        return {
          url,
          downloadUrl: `${url}?download=1`,
          pathname,
          contentType: options.contentType || "application/pdf",
          contentDisposition: `inline; filename="${pathname}"`,
        };
      },
      async head(url) {
        const entry = store.get(url);
        if (!entry) throw makeNotFound();
        return {
          url: entry.url,
          pathname: entry.pathname,
          size: entry.buffer.length,
          contentType: entry.contentType,
        };
      },
      async get(url, options) {
        assert.equal(options.access, "private", "Private blobs must be fetched with private access");
        const entry = store.get(url);
        if (!entry) return null;
        return {
          statusCode: 200,
          stream: Readable.toWeb(Readable.from([entry.buffer])),
          headers: new Headers({ "content-type": entry.contentType }),
          blob: {
            url: entry.url,
            pathname: entry.pathname,
            contentType: entry.contentType,
            size: entry.buffer.length,
          },
        };
      },
      async del(url) {
        const deleted = store.delete(url);
        if (!deleted) throw makeNotFound();
      },
    },
  };
}

describe("LocalStorageProvider (in-memory buffer local storage)", () => {
  let isolatedBaseDir;
  let isolatedStorageDir;
  let storage;

  before(() => {
    isolatedBaseDir = fs.mkdtempSync(path.join(os.tmpdir(), "readable-local-storage-"));
    isolatedStorageDir = path.join(isolatedBaseDir, "nested", "uploads", "documents");
    storage = new LocalStorageProvider(isolatedStorageDir);
  });

  after(() => {
    if (isolatedBaseDir && fs.existsSync(isolatedBaseDir)) {
      fs.rmSync(isolatedBaseDir, { recursive: true, force: true });
    }
  });

  it("1. automatically creates missing storage directory and saves PDF buffer", async () => {
    assert.equal(fs.existsSync(isolatedStorageDir), true);

    const buffer = Buffer.from("%PDF-1.4\nLocalStorageTest\n%%EOF");
    const result = await storage.saveFile({
      buffer,
      originalName: "LocalReport.pdf",
      mimeType: "application/pdf",
      userId: 12,
    });

    assert.match(result.key, /^doc-12-\d+-[a-f0-9-]+\.pdf$/);
    assert.equal(result.url, result.key);
    assert.equal(result.size, buffer.length);
    assert.equal(await storage.fileExists(result.url), true);
  });

  it("2. streams exact binary PDF bytes and throws NotFoundError when missing", async () => {
    const originalBuffer = Buffer.from("%PDF-1.4\n\x00\x01\x02\xFFLocalStream\n%%EOF");
    const saved = await storage.saveFile({
      buffer: originalBuffer,
      originalName: "stream.pdf",
      userId: 7,
    });

    const stream = await storage.getStream(saved.url);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.equal(Buffer.compare(Buffer.concat(chunks), originalBuffer), 0);

    await assert.rejects(
      () => storage.getStream("doc-missing-123.pdf"),
      (err) => err instanceof NotFoundError
    );
  });

  it("3. rejects path traversal and handles remote Blob URLs safely as missing", async () => {
    assert.throws(() => storage.resolveSafePath("../escape.pdf"), ValidationError);
    assert.throws(() => storage.resolveSafePath("sub/dir.pdf"), ValidationError);
    assert.throws(() => storage.resolveSafePath(""), ValidationError);

    const remoteUrl = "https://store-id.private.blob.vercel-storage.com/documents/1/abc.pdf";
    assert.equal(await storage.fileExists(remoteUrl), false);
    assert.equal(await storage.deleteFile(remoteUrl), false);
    await assert.rejects(
      () => storage.getStream(remoteUrl),
      (err) => err instanceof NotFoundError
    );
  });

  it("4. deletes stored files cleanly and rejects empty buffers", async () => {
    const saved = await storage.saveFile({
      buffer: Buffer.from("%PDF-1.4 delete check"),
      originalName: "del.pdf",
      userId: 5,
    });
    assert.equal(await storage.deleteFile(saved.url), true);
    assert.equal(await storage.fileExists(saved.url), false);
    assert.equal(await storage.deleteFile(saved.url), false);

    await assert.rejects(
      () => storage.saveFile({ buffer: Buffer.alloc(0), originalName: "empty.pdf" }),
      (err) => err instanceof ValidationError
    );
  });
});

describe("Private Vercel Blob Storage Provider", () => {
  let mock;
  let storage;

  beforeEach(() => {
    mock = createMockBlobSdk();
    storage = new VercelBlobStorageProvider({
      token: "vercel_blob_rw_test_token",
      client: mock.sdk,
    });
  });

  it("1. uploads PDF buffer privately and returns private blob URL", async () => {
    const buffer = Buffer.from("%PDF-1.4 sample content");
    const result = await storage.saveFile({
      buffer,
      originalName: "MyReport.pdf",
      mimeType: "application/pdf",
      userId: 101,
    });

    assert.match(result.url, /^https:\/\/store-id\.private\.blob\.vercel-storage\.com\/documents\/101\/\d+-[a-f0-9-]+\.pdf$/);
    assert.equal(result.key, result.url);
    assert.equal(result.size, buffer.length);
    assert.equal(result.originalName, "MyReport.pdf");
    assert.equal(mock.store.size, 1);
  });

  it("2. streams exact binary PDF bytes from private blob and throws NotFoundError when missing", async () => {
    const originalBuffer = Buffer.from("%PDF-1.4\nBinary\x00\x01\x02\xFFStreamTest\n%%EOF");
    const saved = await storage.saveFile({
      buffer: originalBuffer,
      originalName: "binary.pdf",
      mimeType: "application/pdf",
      userId: 55,
    });

    const stream = await storage.getStream(saved.url);
    const chunks = [];
    for await (const chunk of stream) {
      chunks.push(chunk);
    }
    assert.equal(Buffer.compare(Buffer.concat(chunks), originalBuffer), 0);

    await assert.rejects(
      () => storage.getStream("https://store-id.private.blob.vercel-storage.com/documents/missing.pdf"),
      (err) => err instanceof NotFoundError
    );
  });

  it("3. treats legacy non-URL local keys cleanly as missing", async () => {
    assert.equal(await storage.fileExists("doc-1-legacy-local.pdf"), false);
    assert.equal(await storage.deleteFile("doc-1-legacy-local.pdf"), false);
    await assert.rejects(
      () => storage.getStream("doc-1-legacy-local.pdf"),
      (err) => err instanceof NotFoundError
    );
  });

  it("4. checks file existence and deletes private blobs cleanly", async () => {
    const saved = await storage.saveFile({
      buffer: Buffer.from("%PDF-1.4 delete check"),
      originalName: "del.pdf",
      userId: 9,
    });

    assert.equal(await storage.fileExists(saved.url), true);
    assert.equal(await storage.deleteFile(saved.url), true);
    assert.equal(await storage.fileExists(saved.url), false);
    assert.equal(await storage.deleteFile(saved.url), false);
  });

  it("5. rejects empty buffers and missing BLOB_READ_WRITE_TOKEN cleanly", async () => {
    await assert.rejects(
      () => storage.saveFile({ buffer: Buffer.alloc(0), originalName: "empty.pdf" }),
      (err) => err instanceof ValidationError
    );

    const unconfigured = new VercelBlobStorageProvider({ token: "", client: mock.sdk });
    const prevToken = process.env.BLOB_READ_WRITE_TOKEN;
    process.env.BLOB_READ_WRITE_TOKEN = "";
    try {
      await assert.rejects(
        () => unconfigured.saveFile({ buffer: Buffer.from("%PDF-1.4"), originalName: "x.pdf" }),
        (err) => err instanceof AppError && err.statusCode === 503
      );
    } finally {
      if (prevToken !== undefined) process.env.BLOB_READ_WRITE_TOKEN = prevToken;
      else delete process.env.BLOB_READ_WRITE_TOKEN;
    }
  });
});

describe("Storage Provider Selection (STORAGE_PROVIDER & NODE_ENV)", () => {
  let tmpDir;

  before(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "readable-factory-"));
  });

  after(() => {
    if (tmpDir && fs.existsSync(tmpDir)) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("selects local in development and blob in production when STORAGE_PROVIDER is unset", () => {
    assert.equal(resolveStorageProviderName({ NODE_ENV: "development" }), "local");
    assert.equal(resolveStorageProviderName({}), "local");
    assert.equal(resolveStorageProviderName({ NODE_ENV: "production" }), "blob");

    const devProvider = createStorageProvider({ NODE_ENV: "development" }, { localDir: tmpDir });
    const prodProvider = createStorageProvider(
      { NODE_ENV: "production", BLOB_READ_WRITE_TOKEN: "tok" },
      { localDir: tmpDir }
    );
    assert.ok(devProvider instanceof LocalStorageProvider);
    assert.ok(prodProvider instanceof VercelBlobStorageProvider);
  });

  it("respects explicit STORAGE_PROVIDER overrides and rejects invalid values", () => {
    assert.equal(
      resolveStorageProviderName({ STORAGE_PROVIDER: "local", NODE_ENV: "production" }),
      "local"
    );
    assert.equal(
      resolveStorageProviderName({ STORAGE_PROVIDER: "blob", NODE_ENV: "development" }),
      "blob"
    );

    const forcedLocal = createStorageProvider(
      { STORAGE_PROVIDER: "local", NODE_ENV: "production" },
      { localDir: tmpDir }
    );
    const forcedBlob = createStorageProvider(
      { STORAGE_PROVIDER: "blob", NODE_ENV: "development", BLOB_READ_WRITE_TOKEN: "tok" },
      { localDir: tmpDir }
    );
    assert.ok(forcedLocal instanceof LocalStorageProvider);
    assert.ok(forcedBlob instanceof VercelBlobStorageProvider);

    assert.throws(
      () => resolveStorageProviderName({ STORAGE_PROVIDER: "s3" }),
      (err) => err instanceof ValidationError
    );
  });
});
