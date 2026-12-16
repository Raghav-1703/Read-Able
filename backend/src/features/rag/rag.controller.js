// Express HTTP handlers for RAG chat, indexing status, and manual re-indexing
import * as extractionService from "../documents/extraction/document-extraction.service.js";
import * as documentService from "../documents/document.service.js";
import { validateRagChatRequest } from "./rag.validation.js";
import {
  chatWithDocument,
  deleteDocumentChunks,
  getDocumentRagStatus,
  indexDocumentForRag,
  isDocumentActivelyIndexing,
  logRagFailure,
  markDocumentIndexing,
  unmarkDocumentIndexing,
} from "./rag.service.js";
import prisma from "../../config/database.js";
import { sendSuccess } from "../../shared/utils/response.js";
import { AppError, ValidationError } from "../../shared/utils/errors.js";

const parseDocumentId = (req) => {
  const rawId = req.params.id || req.params.documentId;
  const documentId = Number.parseInt(rawId, 10);
  if (!Number.isInteger(documentId) || documentId <= 0) {
    throw new ValidationError("Invalid document ID");
  }
  return documentId;
};

/**
 * POST /api/documents/:id/chat
 */
export const chatDocumentController = async (req, res, next) => {
  try {
    const documentId = parseDocumentId(req);
    const { question } = validateRagChatRequest(req.body);

    const result = await chatWithDocument({
      documentId,
      userId: req.user.id,
      question,
    });

    return sendSuccess(res, result, "Chat response generated successfully", 200);
  } catch (err) {
    if (err instanceof AppError) {
      return next(err);
    }
    logRagFailure({
      step: "unknown",
      documentId: req.params?.id || req.params?.documentId,
      userId: req.user?.id,
      status: err?.statusCode || err?.status || 500,
      err,
    });
    return next(
      new AppError(
        "Unexpected error while answering your question. Please try again.",
        502
      )
    );
  }
};

/**
 * GET /api/documents/:id/rag/status
 */
export const getRagStatusController = async (req, res, next) => {
  try {
    const documentId = parseDocumentId(req);
    const status = await getDocumentRagStatus(documentId, req.user.id);
    return sendSuccess(res, status, "RAG status retrieved successfully", 200);
  } catch (err) {
    next(err);
  }
};

/**
 * POST /api/documents/:id/rag/reindex
 * Triggers background extraction (if needed) + RAG indexing for an existing document.
 */
export const reindexRagController = async (req, res, next) => {
  try {
    const documentId = parseDocumentId(req);
    const document = await documentService.getDocumentById(documentId, req.user.id);

    if (isDocumentActivelyIndexing(document.id)) {
      const status = await getDocumentRagStatus(document.id, req.user.id);
      return sendSuccess(res, status, "Document indexing is already in progress", 202);
    }

    markDocumentIndexing(document.id);
    // Delete old chunks immediately so vectors from different models/dimensions are never mixed
    await deleteDocumentChunks(document.id);
    await prisma.document.update({
      where: { id: document.id },
      data: { ragStatus: "PENDING", ragError: null, ragIndexedAt: null },
    });

    // Run extraction (if not already processed) + RAG indexing in background
    (async () => {
      try {
        const pageCount = await prisma.documentPage.count({
          where: { documentId: document.id },
        });
        if (document.status !== "PROCESSED" || pageCount === 0) {
          await extractionService.extractAndIndexDocument(document);
        } else {
          await indexDocumentForRag(document.id);
        }
      } catch (err) {
        console.error(`Background RAG reindex failed for document ${document.id}:`, err?.message);
        try {
          await prisma.document.update({
            where: { id: document.id },
            data: {
              ragStatus: "FAILED",
              ragError: String(err?.message || "Re-indexing failed").slice(0, 500),
            },
          });
        } catch {
          // Ignore status update errors if document was removed
        }
      } finally {
        unmarkDocumentIndexing(document.id);
      }
    })();

    return sendSuccess(
      res,
      {
        documentId: document.id,
        ragStatus: "PENDING",
        ragState: "INDEXING",
      },
      "Document re-indexing started",
      202
    );
  } catch (err) {
    next(err);
  }
};
