// Local filesystem implementation of the StorageProvider interface (for local development)
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { NotFoundError, ValidationError } from "../utils/errors.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DOCUMENTS_DIR = path.resolve(__dirname, "../../../uploads/documents");
const SAFE_KEY_REGEX = /^[a-zA-Z0-9_\-\.]+$/;

export class LocalStorageProvider {
  /**
   * @param {string} [storageDir] - Directory for local PDF storage (defaults to backend/uploads/documents)
   */
  constructor(storageDir = DEFAULT_DOCUMENTS_DIR) {
    this.storageDir = path.resolve(storageDir);
    this._ensureDirectory();
  }

  /**
   * Ensures the local storage directory exists.
   * @private
   */
  _ensureDirectory() {
    if (!fs.existsSync(this.storageDir)) {
      fs.mkdirSync(this.storageDir, { recursive: true });
    }
  }

  /**
   * Generates a collision-resistant unique storage key.
   * @param {Object} params
   * @param {string} [params.originalName]
   * @param {number|string} [params.userId]
   * @returns {string}
   */
  generateKey({ originalName = "", userId } = {}) {
    const ext = path.extname(originalName).toLowerCase() || ".pdf";
    const userPrefix = userId ? `${userId}-` : "";
    return `doc-${userPrefix}${Date.now()}-${crypto.randomUUID()}${ext}`;
  }

  /**
   * Resolves a key to an absolute path inside storageDir with path traversal protection.
   * @param {string} key
   * @returns {string}
   */
  resolveSafePath(key) {
    if (!key || typeof key !== "string") {
      throw new ValidationError("Storage key must be a non-empty string");
    }

    const trimmedKey = key.trim();

    if (!SAFE_KEY_REGEX.test(trimmedKey) || trimmedKey.includes("..")) {
      throw new ValidationError("Invalid storage key: path traversal attempt detected");
    }

    const resolvedPath = path.resolve(this.storageDir, trimmedKey);

    if (
      path.dirname(resolvedPath) !== this.storageDir ||
      !resolvedPath.startsWith(this.storageDir)
    ) {
      throw new ValidationError("Invalid storage key: path traversal attempt detected");
    }

    return resolvedPath;
  }

  /**
   * Saves an in-memory PDF buffer to local disk using the same contract as VercelBlobStorageProvider.
   * @param {import("./storage.types.js").SaveFileOptions} options
   * @returns {Promise<import("./storage.types.js").SaveFileResult>}
   */
  async saveFile({ buffer, originalName, mimeType = "application/pdf", userId }) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new ValidationError("Uploaded file buffer is empty or invalid");
    }

    this._ensureDirectory();

    const key = this.generateKey({ originalName, userId });
    const targetPath = this.resolveSafePath(key);

    await fs.promises.writeFile(targetPath, buffer);
    const stat = await fs.promises.stat(targetPath);

    return {
      key,
      url: key,
      pathname: key,
      size: stat.size,
      originalName: originalName || key,
      mimeType: mimeType || "application/pdf",
    };
  }

  /**
   * Checks whether a stored PDF exists on local disk.
   * Returns false safely for missing files or non-local keys (such as remote Blob URLs).
   * @param {string} fileUrl
   * @returns {Promise<boolean>}
   */
  async fileExists(fileUrl) {
    try {
      const targetPath = this.resolveSafePath(fileUrl);
      await fs.promises.access(targetPath, fs.constants.F_OK);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Returns a readable file stream for a stored local PDF.
   * @param {string} fileUrl
   * @returns {Promise<import("stream").Readable>}
   */
  async getStream(fileUrl) {
    let targetPath;
    try {
      targetPath = this.resolveSafePath(fileUrl);
    } catch {
      throw new NotFoundError("File not found in storage");
    }

    const exists = await this.fileExists(fileUrl);
    if (!exists) {
      throw new NotFoundError("File not found in storage");
    }

    return fs.createReadStream(targetPath);
  }

  /**
   * Deletes a locally stored PDF file.
   * @param {string} fileUrl
   * @returns {Promise<boolean>}
   */
  async deleteFile(fileUrl) {
    let targetPath;
    try {
      targetPath = this.resolveSafePath(fileUrl);
    } catch {
      return false;
    }

    try {
      await fs.promises.unlink(targetPath);
      return true;
    } catch (err) {
      if (err.code === "ENOENT") {
        return false;
      }
      throw err;
    }
  }
}
