// Unified storage service facade selecting LocalStorageProvider or VercelBlobStorageProvider
import { LocalStorageProvider } from "./local.storage.js";
import { VercelBlobStorageProvider } from "./blob.storage.js";
import { ValidationError } from "../utils/errors.js";

/**
 * Resolves the storage provider name from STORAGE_PROVIDER and NODE_ENV:
 * - "local" -> LocalStorageProvider
 * - "blob"  -> VercelBlobStorageProvider
 * - unset   -> "blob" when NODE_ENV=production, otherwise "local"
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {"local" | "blob"}
 */
export const resolveStorageProviderName = (env = process.env) => {
  const explicit = (env.STORAGE_PROVIDER || "").trim().toLowerCase();
  if (explicit === "local" || explicit === "blob") {
    return explicit;
  }
  if (explicit) {
    throw new ValidationError(
      `Invalid STORAGE_PROVIDER '${env.STORAGE_PROVIDER}'. Expected 'local' or 'blob'.`
    );
  }

  const nodeEnv = (env.NODE_ENV || "").trim().toLowerCase();
  return nodeEnv === "production" ? "blob" : "local";
};

/**
 * Instantiates the active storage provider for the given environment.
 * @param {Record<string, string | undefined>} [env]
 * @param {{ localDir?: string, blobClient?: Object }} [options]
 * @returns {LocalStorageProvider | VercelBlobStorageProvider}
 */
export const createStorageProvider = (env = process.env, options = {}) => {
  const providerName = resolveStorageProviderName(env);
  if (providerName === "blob") {
    return new VercelBlobStorageProvider({
      token: env.BLOB_READ_WRITE_TOKEN,
      client: options.blobClient,
    });
  }
  return new LocalStorageProvider(options.localDir);
};

const defaultProvider = createStorageProvider();

export const storageService = {
  /**
   * @param {import("./storage.types.js").SaveFileOptions} options
   * @returns {Promise<import("./storage.types.js").SaveFileResult>}
   */
  saveFile: (options) => defaultProvider.saveFile(options),

  /**
   * @param {string} fileUrl
   * @returns {Promise<import("stream").Readable>}
   */
  getStream: (fileUrl) => defaultProvider.getStream(fileUrl),

  /**
   * @param {string} fileUrl
   * @returns {Promise<boolean>}
   */
  fileExists: (fileUrl) => defaultProvider.fileExists(fileUrl),

  /**
   * @param {string} fileUrl
   * @returns {Promise<boolean>}
   */
  deleteFile: (fileUrl) => defaultProvider.deleteFile(fileUrl),

  /**
   * @returns {"local" | "blob"}
   */
  getProviderName: () =>
    defaultProvider instanceof VercelBlobStorageProvider ? "blob" : "local",
};

export { LocalStorageProvider, VercelBlobStorageProvider };
export default storageService;
