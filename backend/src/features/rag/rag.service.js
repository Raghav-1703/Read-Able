// Orchestrates RAG chunking, background vector indexing, pgvector cosine retrieval, and Groq grounded chat
import prisma from "../../config/database.js";
import { config, EMBEDDING_DIMENSION } from "../../config/env.js";
import {
  AppError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../../shared/utils/errors.js";
import { createGroqCompletion } from "../ai/ai.service.js";
import { chunkDocumentPages } from "./chunker.js";
import { getEmbeddingProvider } from "./embedding.provider.js";

export const RAG_TOP_K = 5;
export const RAG_NOT_FOUND_ANSWER = "I could not find this in the document.";
const INSERT_BATCH_SIZE = 50;
const SNIPPET_MAX_CHARS = 220;

/**
 * Redacts API keys, Bearer tokens, and database credentials/URLs before logging errors.
 *
 * @param {unknown} input
 * @returns {string}
 */
export function redactSensitiveText(input) {
  let msg = String(input || "Unknown error").replace(/\s+/g, " ").trim();
  msg = msg.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "postgresql://[REDACTED]");
  msg = msg.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  msg = msg.replace(/\bAIza[0-9A-Za-z\-_]{10,}\b/g, "[REDACTED]");
  msg = msg.replace(/\bgsk_[0-9A-Za-z\-_]{10,}\b/g, "[REDACTED]");
  msg = msg.replace(/\bhf_[0-9A-Za-z\-_]{10,}\b/g, "[REDACTED]");
  msg = msg.replace(/\bvercel_blob_rw_[0-9A-Za-z\-_]{10,}\b/gi, "[REDACTED]");
  msg = msg.replace(/([?&](?:key|api_key|token|password)=)[^&\s]+/gi, "$1[REDACTED]");
  return msg.slice(0, 350);
}

/**
 * Logs a sanitized RAG pipeline failure with step label and HTTP/error status.
 */
export function logRagFailure({
  step,
  documentId,
  userId,
  provider,
  status,
  err,
  logger = console,
}) {
  const safeMsg = redactSensitiveText(err?.message || err);
  const parts = [
    `[RAG:${step}]`,
    `docId=${documentId ?? "?"}`,
    `userId=${userId ?? "?"}`,
    provider ? `provider=${provider}` : null,
    `status=${status ?? "unknown"}`,
    `message="${safeMsg}"`,
  ].filter(Boolean);

  logger.error(parts.join(" "));
}

const isDatabaseTimeoutError = (err) => {
  const msg = String(err?.message || "");
  return (
    err?.code === "P1001" ||
    err?.code === "P1008" ||
    err?.code === "P2024" ||
    err?.name === "PrismaClientInitializationError" ||
    /timed? ?out|connection pool|Can't reach database server/i.test(msg)
  );
};

// Tracks documents currently running extraction or embedding in this process
const activeIndexingDocIds = new Set();

export const markDocumentIndexing = (documentId) => {
  if (documentId) activeIndexingDocIds.add(Number(documentId));
};

export const unmarkDocumentIndexing = (documentId) => {
  if (documentId) activeIndexingDocIds.delete(Number(documentId));
};

export const isDocumentActivelyIndexing = (documentId) =>
  activeIndexingDocIds.has(Number(documentId));

/**
 * Distinguishes between:
 * - "READY": indexed chunks are ready for chat
 * - "INDEXING": extraction or embedding is currently running
 * - "NEEDS_INDEX": legacy or previously unindexed document (status=PROCESSED, ragStatus=PENDING, not active)
 * - "FAILED": indexing failed (check ragError)
 *
 * @param {{ id: number, status?: string, ragStatus?: string }} document
 * @returns {"READY" | "INDEXING" | "NEEDS_INDEX" | "FAILED"}
 */
export function resolveDocumentRagState(document) {
  if (!document) return "NEEDS_INDEX";

  if (document.ragStatus === "READY") {
    return "READY";
  }

  if (document.ragStatus === "FAILED") {
    return "FAILED";
  }

  // ragStatus === "PENDING"
  if (
    isDocumentActivelyIndexing(document.id) ||
    document.status === "UPLOADED" ||
    document.status === "PROCESSING"
  ) {
    return "INDEXING";
  }

  // e.g. existing document with status=PROCESSED that has never been indexed
  return "NEEDS_INDEX";
}

/**
 * Enriches a Document record with its computed ragState for frontend clarity.
 *
 * @template T
 * @param {T} document
 * @returns {T & { ragState: "READY" | "INDEXING" | "NEEDS_INDEX" | "FAILED" }}
 */
export function withDocumentRagState(document) {
  if (!document) return document;
  return {
    ...document,
    ragState: resolveDocumentRagState(document),
  };
}

/**
 * Validates a numeric embedding vector and formats it as a pgvector literal string '[...]'.
 *
 * @param {number[]} vector
 * @param {number} [expectedDim]
 * @returns {string}
 */
export function toPgVectorLiteral(vector, expectedDim = EMBEDDING_DIMENSION) {
  if (!Array.isArray(vector) || vector.length !== expectedDim) {
    throw new AppError(
      `Invalid embedding vector dimension: expected ${expectedDim}, got ${Array.isArray(vector) ? vector.length : "non-array"}`,
      500
    );
  }

  const parts = vector.map((val) => {
    const num = Number(val);
    if (!Number.isFinite(num)) {
      throw new AppError("Embedding vector contains non-finite value", 500);
    }
    return num.toFixed(8).replace(/\.?0+$/, "");
  });

  return `[${parts.join(",")}]`;
}

/**
 * Verifies a document exists and belongs to userId.
 *
 * @param {number} documentId
 * @param {number} userId
 * @param {import("@prisma/client").PrismaClient} [db]
 */
async function getOwnedDocumentOrThrow(documentId, userId, db = prisma) {
  const doc = await db.document.findUnique({
    where: { id: documentId },
  });

  if (!doc) {
    throw new NotFoundError("Document not found");
  }

  if (doc.userId !== userId) {
    throw new ForbiddenError("Access denied");
  }

  return doc;
}

/**
 * Deletes all stored vector chunks for a document before re-indexing with a new model or dimension.
 *
 * @param {number} documentId
 * @param {import("@prisma/client").PrismaClient} [db]
 */
export async function deleteDocumentChunks(documentId, db = prisma) {
  await db.$executeRaw`DELETE FROM "DocumentChunk" WHERE "documentId" = ${documentId}`;
}

/**
 * Persists DocumentChunk rows safely using parameterized raw SQL inside a transaction.
 *
 * @param {import("@prisma/client").Prisma.TransactionClient} tx
 * @param {number} documentId
 * @param {number} userId
 * @param {Array<{ pageNumber: number, chunkIndex: number, content: string, vectorLiteral: string }>} rows
 */
async function replaceChunksInTransaction(tx, documentId, userId, rows) {
  await deleteDocumentChunks(documentId, tx);

  for (let i = 0; i < rows.length; i += INSERT_BATCH_SIZE) {
    const batch = rows.slice(i, i + INSERT_BATCH_SIZE);
    const params = [];
    const valueTuples = [];

    for (const row of batch) {
      const base = params.length;
      params.push(
        row.pageNumber,
        row.chunkIndex,
        row.content,
        row.vectorLiteral,
        documentId,
        userId
      );
      valueTuples.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}::vector, $${base + 5}, $${base + 6})`
      );
    }

    const sql = `
      INSERT INTO "DocumentChunk" ("pageNumber", "chunkIndex", "content", "embedding", "documentId", "userId")
      VALUES ${valueTuples.join(", ")}
    `;

    await tx.$executeRawUnsafe(sql, ...params);
  }
}

/**
 * Chunks extracted pages of a document, computes embeddings, and stores them in DocumentChunk.
 * Never throws so background upload/extraction pipelines remain non-fatal; failures set ragStatus=FAILED.
 *
 * @param {number} documentId
 * @param {Object} [options]
 * @param {import("@prisma/client").PrismaClient} [options.db]
 * @param {ReturnType<typeof getEmbeddingProvider>} [options.embeddingProvider]
 * @returns {Promise<{ documentId: number, ragStatus: string, chunkCount: number, ragError?: string } | null>}
 */
export async function indexDocumentForRag(documentId, options = {}) {
  const db = options.db || prisma;
  const provider = options.embeddingProvider || getEmbeddingProvider();
  const docId = Number(documentId);

  markDocumentIndexing(docId);

  try {
    const doc = await db.document.findUnique({
      where: { id: docId },
      select: { id: true, userId: true },
    });

    if (!doc) {
      return null;
    }

    await db.document.update({
      where: { id: docId },
      data: { ragStatus: "PENDING", ragError: null },
    });

    const pages = await db.documentPage.findMany({
      where: { documentId: docId },
      orderBy: { pageNumber: "asc" },
      select: { pageNumber: true, text: true },
    });

    const chunks = chunkDocumentPages(pages);

    if (chunks.length === 0) {
      const message = "No extractable text found in this document to index for chat.";
      await db.document.update({
        where: { id: docId },
        data: { ragStatus: "FAILED", ragError: message },
      });
      return { documentId: docId, ragStatus: "FAILED", chunkCount: 0, ragError: message };
    }

    const embeddings = await provider.embedDocuments(chunks.map((c) => c.content));

    const chunkRows = chunks.map((chunk, idx) => ({
      pageNumber: chunk.pageNumber,
      chunkIndex: chunk.chunkIndex,
      content: chunk.content,
      vectorLiteral: toPgVectorLiteral(embeddings[idx], EMBEDDING_DIMENSION),
    }));

    // Check document still exists right before committing
    const stillExists = await db.document.findUnique({
      where: { id: docId },
      select: { id: true },
    });
    if (!stillExists) {
      return null;
    }

    await db.$transaction(async (tx) => {
      await replaceChunksInTransaction(tx, docId, doc.userId, chunkRows);
      await tx.document.update({
        where: { id: docId },
        data: {
          ragStatus: "READY",
          ragError: null,
          ragIndexedAt: new Date(),
        },
      });
    });

    return { documentId: docId, ragStatus: "READY", chunkCount: chunkRows.length };
  } catch (err) {
    const ragError = String(err?.message || "Failed to index document for RAG chat").slice(
      0,
      500
    );
    try {
      await db.document.update({
        where: { id: docId },
        data: { ragStatus: "FAILED", ragError },
      });
    } catch {
      // Ignore if document was deleted concurrently
    }
    return { documentId: docId, ragStatus: "FAILED", chunkCount: 0, ragError };
  } finally {
    unmarkDocumentIndexing(docId);
  }
}

/**
 * Retrieves top-K most similar chunks for THAT document and THAT user only via pgvector cosine distance.
 *
 * @param {Object} params
 * @param {number} params.documentId
 * @param {number} params.userId
 * @param {number[]} params.queryVector
 * @param {number} [params.topK]
 * @param {import("@prisma/client").PrismaClient} [db]
 */
export async function retrieveRelevantChunks(
  { documentId, userId, queryVector, topK = RAG_TOP_K },
  db = prisma
) {
  const vectorLiteral = toPgVectorLiteral(queryVector);

  const rows = await db.$queryRaw`
    SELECT
      "id",
      "pageNumber",
      "chunkIndex",
      "content",
      1 - ("embedding" <=> ${vectorLiteral}::vector) AS "similarity"
    FROM "DocumentChunk"
    WHERE "documentId" = ${documentId}
      AND "userId" = ${userId}
    ORDER BY "embedding" <=> ${vectorLiteral}::vector ASC
    LIMIT ${topK}
  `;

  return Array.isArray(rows) ? rows : [];
}

/**
 * Builds strict context-only system and user messages for Groq RAG chat.
 *
 * @param {string} question
 * @param {Array<{ pageNumber: number, content: string }>} chunks
 */
export function buildRagChatPrompts(question, chunks) {
  const contextBlocks = chunks.map(
    (c, idx) => `[Source ${idx + 1} - Page ${c.pageNumber}]\n${c.content}`
  );

  const systemPrompt = [
    "You are ReadAble's Document Q&A Assistant.",
    "RULES:",
    "1. Answer the user's question ONLY using the provided document context passages.",
    "2. Do NOT use outside knowledge, assumptions, or information not supported by the context.",
    `3. If the answer cannot be found in the provided context, respond strictly with: "${RAG_NOT_FOUND_ANSWER}"`,
    "4. Keep the answer clear, accurate, and concise.",
  ].join("\n");

  const userPrompt = [
    "DOCUMENT CONTEXT:",
    contextBlocks.join("\n\n---\n\n"),
    "",
    `QUESTION: ${question}`,
  ].join("\n");

  return { systemPrompt, userPrompt };
}

/**
 * Formats a concise snippet from chunk text for source citations.
 *
 * @param {string} content
 * @returns {string}
 */
export function makeSourceSnippet(content) {
  const compact = String(content || "").replace(/\s+/g, " ").trim();
  if (compact.length <= SNIPPET_MAX_CHARS) return compact;
  return `${compact.slice(0, SNIPPET_MAX_CHARS - 3).trimEnd()}...`;
}

/**
 * Handles a RAG chat question against a single owned document.
 *
 * @param {Object} params
 * @param {number} params.documentId
 * @param {number} params.userId
 * @param {string} params.question
 * @param {Object} [options]
 * @param {import("@prisma/client").PrismaClient} [options.db]
 * @param {ReturnType<typeof getEmbeddingProvider>} [options.embeddingProvider]
 * @param {import("groq-sdk").default} [options.groqClient]
 */
export async function chatWithDocument(
  { documentId, userId, question },
  options = {}
) {
  const db = options.db || prisma;
  const provider = options.embeddingProvider || getEmbeddingProvider();
  const logger = options.logger || console;

  let document;
  try {
    document = await getOwnedDocumentOrThrow(documentId, userId, db);
  } catch (err) {
    if (err instanceof AppError) throw err;
    const isTimeout = isDatabaseTimeoutError(err);
    logRagFailure({
      step: "vector_search",
      documentId,
      userId,
      status: isTimeout ? 503 : err?.code || 500,
      err,
      logger,
    });
    throw new AppError(
      isTimeout
        ? "Database connection timed out while loading document status. Please try again in a moment."
        : "Database error while loading document. Please try again.",
      isTimeout ? 503 : 502
    );
  }

  const ragState = resolveDocumentRagState(document);

  if (ragState === "INDEXING") {
    throw new ConflictError(
      "Document is currently being indexed for chat. Please wait a moment and try again."
    );
  }

  if (ragState === "NEEDS_INDEX") {
    throw new ConflictError(
      "This document has not been indexed for chat yet. Please click Re-index first."
    );
  }

  if (ragState === "FAILED") {
    throw new ConflictError(
      document.ragError || "Document indexing failed. Please re-index the document."
    );
  }

  // Step 1: Question embedding (Gemini / Hugging Face)
  let queryVector;
  try {
    queryVector = await provider.embedQuery(question);
  } catch (err) {
    const upstreamStatus = err?.upstreamStatus || err?.statusCode || 502;
    logRagFailure({
      step: "question_embedding",
      documentId,
      userId,
      provider: provider?.name || "embedding",
      status: upstreamStatus,
      err,
      logger,
    });

    if (upstreamStatus === 429) {
      throw new AppError(
        "Embedding rate limit exceeded while processing your question (429). Please wait a moment and try again.",
        429
      );
    }
    if (
      upstreamStatus === 401 ||
      upstreamStatus === 403 ||
      (err?.statusCode === 503 && /key|token|permission|configured/i.test(String(err?.message)))
    ) {
      throw new AppError(
        "Embedding service authentication or configuration failed. Please verify the server API key.",
        503
      );
    }
    if (upstreamStatus === 504 || upstreamStatus === 408 || /timed? ?out/i.test(String(err?.message))) {
      throw new AppError(
        "Question embedding timed out. Please try again.",
        503
      );
    }
    throw new AppError(
      `Question embedding failed (${provider?.name || "embedding"}): ${redactSensitiveText(err?.message)}`,
      502
    );
  }

  // Step 2: Vector similarity search ($queryRaw / Prisma)
  let topChunks;
  try {
    topChunks = await retrieveRelevantChunks(
      { documentId, userId, queryVector, topK: RAG_TOP_K },
      db
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    const isTimeout = isDatabaseTimeoutError(err);
    logRagFailure({
      step: "vector_search",
      documentId,
      userId,
      status: isTimeout ? 503 : err?.code || 502,
      err,
      logger,
    });

    if (isTimeout) {
      throw new AppError(
        "Database connection timed out during vector search. Please try again in a moment.",
        503
      );
    }
    throw new AppError(
      "Vector search failed in the database. Please try again.",
      502
    );
  }

  const model = config.groqModel || "openai/gpt-oss-120b";

  if (topChunks.length === 0) {
    return {
      documentId,
      answer: RAG_NOT_FOUND_ANSWER,
      sources: [],
      model,
    };
  }

  const { systemPrompt, userPrompt } = buildRagChatPrompts(question, topChunks);

  // Step 3: Answer generation (Groq LLM)
  let completionResult;
  try {
    completionResult = await createGroqCompletion({
      systemPrompt,
      userPrompt,
      temperature: 0.1,
      maxTokens: 1024,
      model,
      client: options.groqClient,
      timeoutMs: options.groqTimeoutMs,
      maxRetries: options.groqMaxRetries,
      baseDelayMs: options.groqBaseDelayMs,
      sleepFn: options.sleepFn,
    });
  } catch (err) {
    const upstreamStatus = err?.upstreamStatus || err?.statusCode || err?.status || 502;
    logRagFailure({
      step: "answer_generation",
      documentId,
      userId,
      provider: "groq",
      status: upstreamStatus,
      err,
      logger,
    });

    if (upstreamStatus === 429 || err?.statusCode === 429) {
      throw new AppError(
        "Groq LLM rate limit exceeded (429). Please wait a moment before asking another question.",
        429
      );
    }
    if (
      upstreamStatus === 504 ||
      upstreamStatus === 408 ||
      /timed? ?out/i.test(String(err?.message))
    ) {
      throw new AppError(
        "Answer generation timed out waiting for Groq. Please try again.",
        503
      );
    }
    if (upstreamStatus === 401 || upstreamStatus === 403 || err?.statusCode === 503) {
      throw new AppError(
        err?.message || "Groq AI service is temporarily unavailable.",
        503
      );
    }
    throw new AppError(
      err instanceof AppError
        ? err.message
        : "Groq LLM failed to generate an answer. Please try again.",
      err instanceof AppError && err.statusCode >= 400 ? err.statusCode : 502
    );
  }

  const { answer, model: usedModel } = completionResult;

  const normalizedNotFound = answer
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .includes("i could not find this in the document");

  const sources = normalizedNotFound
    ? []
    : topChunks.map((chunk) => ({
        pageNumber: Number(chunk.pageNumber),
        chunkIndex: Number(chunk.chunkIndex),
        snippet: makeSourceSnippet(chunk.content),
        similarity: Number(Number(chunk.similarity || 0).toFixed(4)),
      }));

  return {
    documentId,
    answer,
    sources,
    model: usedModel,
  };
}

/**
 * Returns RAG indexing status and chunk count for an owned document.
 *
 * @param {number} documentId
 * @param {number} userId
 * @param {import("@prisma/client").PrismaClient} [db]
 */
export async function getDocumentRagStatus(documentId, userId, db = prisma) {
  const doc = await getOwnedDocumentOrThrow(documentId, userId, db);
  const chunkCount = await db.documentChunk.count({
    where: { documentId: doc.id, userId },
  });

  return {
    documentId: doc.id,
    documentStatus: doc.status,
    ragStatus: doc.ragStatus,
    ragState: resolveDocumentRagState(doc),
    ragError: doc.ragError || null,
    ragIndexedAt: doc.ragIndexedAt || null,
    chunkCount,
  };
}
