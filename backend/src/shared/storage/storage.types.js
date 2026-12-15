// JSDoc type definitions defining the StorageProvider contract for private Vercel Blob storage

/**
 * @typedef {Object} SaveFileOptions
 * @property {Buffer} buffer - In-memory file buffer from Multer memoryStorage
 * @property {string} originalName - Original filename from client
 * @property {string} [mimeType] - Validated MIME type
 * @property {number|string} [userId] - Owner user ID
 */

/**
 * @typedef {Object} SaveFileResult
 * @property {string} key - Stored private Vercel Blob URL
 * @property {string} url - Private Vercel Blob URL
 * @property {string} pathname - Pathname inside the Blob store
 * @property {number} size - File size in bytes
 * @property {string} originalName - Original client filename
 * @property {string} mimeType - MIME type
 */

/**
 * @typedef {Object} StorageProvider
 * @property {(options: SaveFileOptions) => Promise<SaveFileResult>} saveFile
 * @property {(fileUrl: string) => Promise<import("stream").Readable>} getStream
 * @property {(fileUrl: string) => Promise<boolean>} fileExists
 * @property {(fileUrl: string) => Promise<boolean>} deleteFile
 */
export {};
