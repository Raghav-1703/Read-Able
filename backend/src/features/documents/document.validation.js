// Defines validation functions for document-related request payloads and in-memory PDF uploads
import path from "path";
import { config } from "../../config/env.js";
import { PayloadTooLargeError, ValidationError } from "../../shared/utils/errors.js";

const PDF_MAGIC_BYTES = "%PDF-";

/**
 * Validates the uploaded buffer magic bytes to ensure it is a true PDF.
 * @param {Buffer} buffer - Uploaded file buffer in memory
 * @returns {boolean}
 */
export const validatePdfMagicBytes = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 5) {
    throw new ValidationError("Invalid PDF file: file is truncated or empty");
  }

  if (buffer.subarray(0, 5).toString("utf8") !== PDF_MAGIC_BYTES) {
    throw new ValidationError("Invalid PDF file: content signature does not match PDF format (%PDF-)");
  }

  return true;
};

/**
 * Validates uploaded file metadata and in-memory binary signature.
 * Throws PayloadTooLargeError (413) or ValidationError (400) if any check fails.
 * @param {Express.Multer.File} file
 * @param {number} [maxUploadMb]
 */
export const validateUploadedPdf = async (file, maxUploadMb = config.maxUploadMb) => {
  if (!file) {
    throw new ValidationError("File is required. Please upload a PDF file using field name 'file'");
  }

  // Check file size against configured MAX_UPLOAD_MB limit
  const maxBytes = Math.floor(maxUploadMb * 1024 * 1024);
  const actualSize = Buffer.isBuffer(file.buffer) ? file.buffer.length : file.size;
  if (actualSize > maxBytes) {
    throw new PayloadTooLargeError(`PDF is too large. Maximum allowed size is ${maxUploadMb} MB`);
  }

  // Check file extension
  const ext = path.extname(file.originalname || "").toLowerCase();
  if (ext !== ".pdf") {
    throw new ValidationError("Only PDF files (.pdf) are allowed");
  }

  // Validate actual binary contents from memory buffer
  validatePdfMagicBytes(file.buffer);
};
