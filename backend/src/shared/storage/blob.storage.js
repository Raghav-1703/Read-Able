// Private Vercel Blob implementation of the StorageProvider interface
import crypto from "crypto";
import path from "path";
import { Readable } from "stream";
import { put, get, head, del, BlobNotFoundError } from "@vercel/blob";
import { config } from "../../config/env.js";
import { AppError, NotFoundError, ValidationError } from "../utils/errors.js";

const isHttpUrl = (value) =>
  typeof value === "string" && /^https?:\/\//i.test(value.trim());

const isNotFoundBlobError = (err) =>
  err instanceof BlobNotFoundError ||
  err?.name === "BlobNotFoundError" ||
  err?.status === 404 ||
  err?.statusCode === 404;

export class VercelBlobStorageProvider {
  /**
   * @param {Object} [options]
   * @param {string} [options.token] - BLOB_READ_WRITE_TOKEN override
   * @param {Object} [options.client] - Optional @vercel/blob SDK override for testing
   */
  constructor({ token, client } = {}) {
    this.token = token;
    this.client = client || { put, get, head, del };
  }

  _getToken() {
    const resolved = (
      this.token ||
      config.blobReadWriteToken ||
      process.env.BLOB_READ_WRITE_TOKEN ||
      ""
    ).trim();

    if (!resolved) {
      throw new AppError(
        "Vercel Blob storage is not configured on the server (missing BLOB_READ_WRITE_TOKEN)",
        503
      );
    }

    return resolved;
  }

  /**
   * Generates a unique private blob pathname inside the documents/ prefix.
   * @param {Object} params
   * @param {string} [params.originalName]
   * @param {number|string} [params.userId]
   * @returns {string}
   */
  generatePathname({ originalName = "", userId } = {}) {
    const ext = path.extname(originalName).toLowerCase() || ".pdf";
    const userSegment = userId ? `${userId}/` : "";
    return `documents/${userSegment}${Date.now()}-${crypto.randomUUID()}${ext}`;
  }

  /**
   * Uploads an in-memory PDF buffer into private Vercel Blob storage.
   * @param {Object} options
   * @param {Buffer} options.buffer
   * @param {string} [options.originalName]
   * @param {string} [options.mimeType]
   * @param {number|string} [options.userId]
   */
  async saveFile({ buffer, originalName, mimeType = "application/pdf", userId }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new ValidationError("Uploaded file buffer is empty or invalid");
    }

    const token = this._getToken();
    const pathname = this.generatePathname({ originalName, userId });

    const blob = await this.client.put(pathname, buffer, {
      access: "private",
      contentType: mimeType || "application/pdf",
      addRandomSuffix: false,
      token,
    });

    return {
      key: blob.url,
      url: blob.url,
      pathname: blob.pathname || pathname,
      size: buffer.length,
      originalName: originalName || path.basename(pathname),
      mimeType: mimeType || "application/pdf",
    };
  }

  /**
   * Checks whether a stored Vercel Blob exists for the given private URL or pathname.
   * Non-URL legacy keys immediately return false so stale local records can be recovered.
   * @param {string} fileUrl
   * @returns {Promise<boolean>}
   */
  async fileExists(fileUrl) {
    if (!isHttpUrl(fileUrl)) {
      return false;
    }

    const token = this._getToken();

    try {
      await this.client.head(fileUrl.trim(), { token });
      return true;
    } catch (err) {
      if (isNotFoundBlobError(err)) {
        return false;
      }
      throw err;
    }
  }

  /**
   * Streams a private blob as a Node.js Readable stream.
   * @param {string} fileUrl
   * @returns {Promise<import("stream").Readable>}
   */
  async getStream(fileUrl) {
    if (!isHttpUrl(fileUrl)) {
      throw new NotFoundError("File not found in storage");
    }

    const token = this._getToken();

    let result;
    try {
      result = await this.client.get(fileUrl.trim(), {
        access: "private",
        token,
      });
    } catch (err) {
      if (isNotFoundBlobError(err)) {
        throw new NotFoundError("File not found in storage");
      }
      throw err;
    }

    if (!result || result.statusCode !== 200 || !result.stream) {
      throw new NotFoundError("File not found in storage");
    }

    return typeof result.stream.pipe === "function"
      ? result.stream
      : Readable.fromWeb(result.stream);
  }

  /**
   * Deletes a blob from Vercel Blob storage.
   * @param {string} fileUrl
   * @returns {Promise<boolean>}
   */
  async deleteFile(fileUrl) {
    if (!isHttpUrl(fileUrl)) {
      return false;
    }

    const token = this._getToken();

    try {
      await this.client.del(fileUrl.trim(), { token });
      return true;
    } catch (err) {
      if (isNotFoundBlobError(err)) {
        return false;
      }
      throw err;
    }
  }
}
