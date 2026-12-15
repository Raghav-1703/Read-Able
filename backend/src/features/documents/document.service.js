// Contains business logic for document operations like file processing, storage, and metadata management
import crypto from "crypto";
import prisma from "../../config/database.js";
import { NotFoundError, ForbiddenError } from "../../shared/utils/errors.js";
import storageService from "../../shared/storage/storage.service.js";
import { invalidateDocumentContent } from "./extraction/document-extraction.service.js";
import readingProgressService from "../reading/reading.service.js";

export const getDocumentsByUser = async (userId) => {
  return await prisma.document.findMany({
    where: { userId },
    orderBy: { lastUploadedAt: "desc" },
  });
};

export const getDocumentById = async (id, userId) => {
  const document = await prisma.document.findUnique({
    where: { id },
  });

  if (!document) {
    throw new NotFoundError("Document not found");
  }

  if (document.userId !== userId) {
    throw new ForbiddenError("Access denied");
  }

  return document;
};

/**
 * Saves an uploaded file to permanent storage and creates a Document record in PostgreSQL.
 * If duplicate is detected by SHA-256 (or fileName+size for legacy), returns existing doc with duplicate: true.
 * If database insertion fails, executes a compensating rollback to remove the stored file.
 * @param {Object} params
 * @param {number} params.userId - Authenticated user ID
 * @param {Express.Multer.File} params.file - Validated file object
 * @param {string} [params.title] - Optional document title
 * @returns {Promise<import("@prisma/client").Document & { duplicate?: boolean }>}
 */
export const createDocumentFromFile = async ({ userId, file, title }) => {
  const docTitle =
    (title && typeof title === "string" && title.trim()) ||
    (file.originalname ? file.originalname.replace(/\.[^/.]+$/, "") : "Untitled Document");

  // Compute SHA-256 of the in-memory file buffer BEFORE storing to Vercel Blob
  const fileBuffer = file.buffer;
  const contentHash = crypto.createHash("sha256").update(fileBuffer).digest("hex");

  // Check for duplicate document for this user by contentHash first
  let existing = await prisma.document.findFirst({
    where: {
      userId,
      contentHash,
    },
  });

  // Fallback for older documents that have no contentHash: match by fileName and fileSize
  if (!existing) {
    existing = await prisma.document.findFirst({
      where: {
        userId,
        contentHash: null,
        fileName: file.originalname,
        fileSize: fileBuffer.length,
      },
    });
  }

  // If a duplicate match is found: reuse it when the stored PDF blob still exists;
  // otherwise upload the PDF to private Vercel Blob storage and update the existing record's fileUrl.
  if (existing) {
    const filePresent = existing.fileUrl ? await storageService.fileExists(existing.fileUrl) : false;

    if (filePresent) {
      const updated = await prisma.document.update({
        where: { id: existing.id },
        data: {
          lastUploadedAt: new Date(),
          contentHash: existing.contentHash || contentHash,
        },
      });

      return {
        ...updated,
        duplicate: true,
      };
    }

    const restoredStorage = await storageService.saveFile({
      buffer: fileBuffer,
      originalName: file.originalname,
      mimeType: file.mimetype,
      userId,
    });

    try {
      const updated = await prisma.document.update({
        where: { id: existing.id },
        data: {
          fileUrl: restoredStorage.url,
          fileSize: restoredStorage.size,
          fileName: restoredStorage.originalName,
          mimeType: restoredStorage.mimeType,
          lastUploadedAt: new Date(),
          contentHash: existing.contentHash || contentHash,
        },
      });

      return {
        ...updated,
        duplicate: false,
      };
    } catch (dbError) {
      try {
        await storageService.deleteFile(restoredStorage.url);
      } catch (cleanupErr) {
        console.error("Critical: Failed to clean up blob after database error:", cleanupErr);
      }
      throw dbError;
    }
  }

  // Save the in-memory PDF buffer into private Vercel Blob storage
  const storageResult = await storageService.saveFile({
    buffer: fileBuffer,
    originalName: file.originalname,
    mimeType: file.mimetype,
    userId,
  });

  try {
    const document = await prisma.document.create({
      data: {
        title: docTitle,
        fileName: storageResult.originalName,
        fileSize: storageResult.size,
        mimeType: storageResult.mimeType,
        fileUrl: storageResult.url,
        userId,
        contentHash,
        lastUploadedAt: new Date(),
      },
    });

    return {
      ...document,
      duplicate: false,
    };
  } catch (dbError) {
    // Compensating rollback: delete newly saved blob if DB persistence fails
    try {
      await storageService.deleteFile(storageResult.url);
    } catch (cleanupErr) {
      console.error("Critical: Failed to clean up blob after database error:", cleanupErr);
    }
    throw dbError;
  }
};

export const createDocument = async (userId, data) => {
  const { title, fileName, fileSize, mimeType, fileUrl } = data;
  const docFileName = fileName || title || "untitled.pdf";
  const docTitle = title || fileName || "Untitled Document";
  const docFileUrl = fileUrl || `doc-${userId}-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
  const docSize = typeof fileSize === "number" ? fileSize : 0;
  const docMime = mimeType || "application/octet-stream";

  return await prisma.document.create({
    data: {
      title: docTitle,
      fileName: docFileName,
      fileSize: docSize,
      mimeType: docMime,
      fileUrl: docFileUrl,
      userId,
    },
  });
};

export const updateDocument = async (id, userId, data) => {
  const document = await prisma.document.findUnique({
    where: { id },
  });

  if (!document) {
    throw new NotFoundError("Document not found");
  }

  if (document.userId !== userId) {
    throw new ForbiddenError("Access denied");
  }

  return await prisma.document.update({
    where: { id },
    data: {
      ...(data.title ? { title: data.title } : {}),
      ...(data.fileName ? { fileName: data.fileName } : {}),
    },
  });
};

export const deleteDocument = async (id, userId) => {
  const document = await prisma.document.findUnique({
    where: { id },
  });

  if (!document || document.userId !== userId) {
    throw new NotFoundError("Document not found");
  }

  // Delete the Document row inside a transaction; the database cascade-deletes
  // ReadingProgress, Note, Highlight, DocumentPage rows.
  // Explicitly delete related records inside the transaction for atomic consistency.
  await prisma.$transaction(async (tx) => {
    await tx.readingProgress.deleteMany({ where: { documentId: id } });
    await tx.note.deleteMany({ where: { documentId: id } });
    await tx.highlight.deleteMany({ where: { documentId: id } });
    await tx.documentPage.deleteMany({ where: { documentId: id } });
    await tx.document.delete({
      where: { id },
    });
  });

  // Clean up private blob from Vercel Blob storage (best-effort, never fails DB deletion)
  if (document.fileUrl) {
    try {
      await storageService.deleteFile(document.fileUrl);
    } catch (err) {
      console.error(`Failed to clean up blob for url ${document.fileUrl}:`, err);
    }
  }

  return { id };
};

