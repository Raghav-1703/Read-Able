// Configures Multer with in-memory buffering (no local disk writes) and strict PDF validation
import multer from "multer";
import path from "path";
import { config } from "../../config/env.js";
import { PayloadTooLargeError, ValidationError } from "../utils/errors.js";
import { validateUploadedPdf } from "../../features/documents/document.validation.js";

const storage = multer.memoryStorage();

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || "").toLowerCase();
  const mime = (file.mimetype || "").toLowerCase();

  // Basic client-side metadata check before buffering full upload
  if (ext !== ".pdf" || (mime !== "application/pdf" && mime !== "application/x-pdf")) {
    return cb(new ValidationError("Only PDF files (.pdf) are allowed"));
  }

  cb(null, true);
};

/**
 * Creates a multipart PDF upload middleware enforcing maxUploadMb.
 * @param {number} [maxUploadMb]
 */
export const createUploadDocumentMiddleware = (maxUploadMb = config.maxUploadMb) => {
  const maxBytes = Math.floor(maxUploadMb * 1024 * 1024);
  const upload = multer({
    storage,
    limits: {
      fileSize: maxBytes,
      files: 1,
    },
    fileFilter,
  });

  return (req, res, next) => {
    const contentType = req.headers["content-type"] || "";

    // If not multipart, pass through to preserve existing JSON metadata handling
    if (!contentType.toLowerCase().includes("multipart/form-data")) {
      return next();
    }

    upload.single("file")(req, res, async (err) => {
      if (err) {
        if (err instanceof multer.MulterError) {
          if (err.code === "LIMIT_FILE_SIZE") {
            return next(
              new PayloadTooLargeError(
                `PDF is too large. Maximum allowed size is ${maxUploadMb} MB`
              )
            );
          }
          if (err.code === "LIMIT_UNEXPECTED_FILE") {
            return next(
              new ValidationError(
                `Unexpected field '${err.field}'. File must be uploaded using field name 'file'`
              )
            );
          }
          return next(new ValidationError(err.message));
        }
        return next(err);
      }

      // Require file in multipart uploads
      if (!req.file) {
        return next(
          new ValidationError("File is required. Please upload a PDF file using field name 'file'")
        );
      }

      // Deep server-side validation (size + content signature check on in-memory buffer)
      try {
        await validateUploadedPdf(req.file, maxUploadMb);
        next();
      } catch (validationErr) {
        next(validationErr);
      }
    });
  };
};

export const uploadDocumentMiddleware = createUploadDocumentMiddleware();
