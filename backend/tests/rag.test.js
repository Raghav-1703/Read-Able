import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import jwt from "jsonwebtoken";
import { config, EMBEDDING_DIMENSION } from "../src/config/env.js";
import { errorMiddleware } from "../src/shared/middleware/error.middleware.js";
import { createRateLimiter } from "../src/shared/middleware/rateLimit.middleware.js";
import documentRoutes from "../src/features/documents/document.routes.js";
import prisma from "../src/config/database.js";
import {
  chunkDocumentPages,
  chunkSinglePageText,
} from "../src/features/rag/chunker.js";
import {
  BGE_QUERY_PREFIX,
  createEmbeddingProvider,
  EmbeddingProviderError,
  formatQueryForEmbeddingModel,
  GeminiEmbeddingProvider,
  HuggingFaceEmbeddingProvider,
  l2Normalize,
} from "../src/features/rag/embedding.provider.js";
import { validateRagChatRequest } from "../src/features/rag/rag.validation.js";
import {
  chatWithDocument,
  indexDocumentForRag,
  markDocumentIndexing,
  RAG_NOT_FOUND_ANSWER,
  redactSensitiveText,
  resolveDocumentRagState,
  toPgVectorLiteral,
  unmarkDocumentIndexing,
} from "../src/features/rag/rag.service.js";

const makeDummyVec = (seed = 0.01) =>
  Array.from({ length: EMBEDDING_DIMENSION }, (_, i) => Number((seed + i * 0.0001).toFixed(6)));

describe("RAG Phase 2: Chunking", () => {
  it("keeps chunks inside single page boundaries and preserves pageNumber and overlap", () => {
    const page1 = "Page one sentence. ".repeat(120).trim(); // ~2279 chars (> 1350)
    const page2 = "Page two only content. ".repeat(30).trim(); // ~689 chars (< 1350)
    const page3 = "   \n\n  "; // empty page should produce 0 chunks

    const chunks = chunkDocumentPages([
      { pageNumber: 2, text: page2 },
      { pageNumber: 3, text: page3 },
      { pageNumber: 1, text: page1 },
    ]);

    const p1Chunks = chunks.filter((c) => c.pageNumber === 1);
    const p2Chunks = chunks.filter((c) => c.pageNumber === 2);
    const p3Chunks = chunks.filter((c) => c.pageNumber === 3);

    assert.ok(p1Chunks.length >= 2, "Long page 1 must split into multiple chunks");
    assert.equal(p2Chunks.length, 1, "Short page 2 stays one chunk");
    assert.equal(p3Chunks.length, 0, "Empty page produces zero chunks");

    for (const chunk of p1Chunks) {
      assert.ok(chunk.content.length <= 1350, "Each chunk respects ~300-350 token limit");
      assert.equal(chunk.content.includes("Page two"), false, "Page 1 chunk never crosses into page 2");
    }

    assert.equal(p2Chunks[0].content.includes("Page one"), false, "Page 2 chunk never contains page 1");
    assert.deepEqual(
      chunks.map((c) => c.chunkIndex),
      chunks.map((_, idx) => idx),
      "chunkIndex increments sequentially starting at 0"
    );

    // Check overlap: tail words of chunk 0 appear at start of chunk 1
    const tailWords = p1Chunks[0].content.slice(-80).trim();
    assert.ok(p1Chunks[1].content.includes(tailWords.slice(-30)), "Adjacent chunks overlap");
  });

  it("handles empty or non-string page text safely", () => {
    assert.deepEqual(chunkSinglePageText(""), []);
    assert.deepEqual(chunkSinglePageText(null), []);
    assert.deepEqual(chunkDocumentPages([]), []);
  });
});

describe("RAG Phase 2: Pluggable Embedding Provider", () => {
  it("applies BGE instruction prefix only to questions, not document chunks, and enforces 768 dimensions", async () => {
    assert.equal(EMBEDDING_DIMENSION, 768);
    assert.equal(
      formatQueryForEmbeddingModel("What is RAG?", "BAAI/bge-small-en-v1.5"),
      `${BGE_QUERY_PREFIX}What is RAG?`
    );
    assert.equal(
      formatQueryForEmbeddingModel("What is RAG?", "sentence-transformers/all-MiniLM-L6-v2"),
      "What is RAG?"
    );

    const calls = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, inputs: body.inputs });
      return {
        ok: true,
        status: 200,
        json: async () => body.inputs.map((_, idx) => makeDummyVec(0.01 * (idx + 1))),
      };
    };

    const provider = createEmbeddingProvider("huggingface", {
      token: "hf_test_token",
      model: "BAAI/bge-small-en-v1.5",
      batchSize: 2,
      fetchFn: mockFetch,
      sleepFn: async () => {},
    });

    const docVecs = await provider.embedDocuments(["Chunk A", "Chunk B", "Chunk C"]);
    assert.equal(docVecs.length, 3);
    assert.equal(docVecs[0].length, 768);
    // 3 items with batchSize=2 -> 2 batched requests
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].inputs, ["Chunk A", "Chunk B"]);
    assert.deepEqual(calls[1].inputs, ["Chunk C"]);

    const queryVec = await provider.embedQuery("Explain Chunk A");
    assert.equal(queryVec.length, 768);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].url, calls[0].url, "Indexing and query use the exact same model endpoint");
    assert.deepEqual(calls[2].inputs, [`${BGE_QUERY_PREFIX}Explain Chunk A`]);
  });

  it("supports Gemini gemini-embedding-001 with task types, L2 normalization, 768 dims, batching, and 429 retry", async () => {
    const calls = [];
    const sleeps = [];
    let attemptCounter = 0;

    // Raw non-unit vector [3, 4, 0, ...] has norm 5 -> normalized [0.6, 0.8, 0, ...]
    const makeNonUnit768 = (leadA = 3, leadB = 4) => {
      const arr = new Array(768).fill(0);
      arr[0] = leadA;
      arr[1] = leadB;
      return arr;
    };

    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ url, headers: init.headers, body });
      attemptCounter += 1;

      // Simulate transient 429 on very first call, then succeed
      if (attemptCounter === 1) {
        return {
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ error: { message: "Quota busy, retry" } }),
        };
      }

      if (url.endsWith(":batchEmbedContents")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            embeddings: body.requests.map((_, idx) => ({
              values: makeNonUnit768(3 + idx, 4),
            })),
          }),
        };
      }

      if (url.endsWith(":embedContent")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            embedding: { values: makeNonUnit768(6, 8) },
          }),
        };
      }

      throw new Error(`Unexpected URL: ${url}`);
    };

    const gemini = createEmbeddingProvider("gemini", {
      apiKey: "gemini_test_key",
      model: "gemini-embedding-001",
      batchSize: 2,
      interBatchDelayMs: 50,
      maxRetries: 2,
      baseDelayMs: 100,
      fetchFn: mockFetch,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    assert.ok(gemini instanceof GeminiEmbeddingProvider);
    assert.equal(gemini.dimension, 768);

    const docVecs = await gemini.embedDocuments(["Chunk 1", "Chunk 2", "Chunk 3"]);
    assert.equal(docVecs.length, 3);
    assert.equal(docVecs[0].length, 768);

    // L2 norm check (||[3,4,0...]|| -> 1.0)
    const norm0 = Math.sqrt(docVecs[0].reduce((acc, v) => acc + v * v, 0));
    assert.ok(Math.abs(norm0 - 1) < 1e-6, `Expected unit L2 norm, got ${norm0}`);
    assert.ok(Math.abs(docVecs[0][0] - 0.6) < 1e-6);
    assert.ok(Math.abs(docVecs[0][1] - 0.8) < 1e-6);

    // Verify retry sleep (100ms) + inter-batch delay (50ms)
    assert.deepEqual(sleeps, [100, 50]);

    // Check API key header (never in URL) & RETRIEVAL_DOCUMENT + outputDimensionality=768
    const firstBatchCall = calls[1];
    assert.match(firstBatchCall.url, /gemini-embedding-001:batchEmbedContents$/);
    assert.equal(firstBatchCall.url.includes("gemini_test_key"), false);
    assert.equal(firstBatchCall.headers["x-goog-api-key"], "gemini_test_key");
    assert.equal(firstBatchCall.body.requests[0].taskType, "RETRIEVAL_DOCUMENT");
    assert.equal(firstBatchCall.body.requests[0].outputDimensionality, 768);
    assert.equal(firstBatchCall.body.requests[0].content.parts[0].text, "Chunk 1");

    // Query check: RETRIEVAL_QUERY, no BGE prefix, normalized to unit length
    const qVec = await gemini.embedQuery("What is in chunk 1?");
    assert.equal(qVec.length, 768);
    const normQ = Math.sqrt(qVec.reduce((acc, v) => acc + v * v, 0));
    assert.ok(Math.abs(normQ - 1) < 1e-6);
    const queryCall = calls.at(-1);
    assert.match(queryCall.url, /gemini-embedding-001:embedContent$/);
    assert.equal(queryCall.body.taskType, "RETRIEVAL_QUERY");
    assert.equal(queryCall.body.outputDimensionality, 768);
    assert.equal(queryCall.body.content.parts[0].text, "What is in chunk 1?");
    assert.equal(queryCall.body.content.parts[0].text.includes(BGE_QUERY_PREFIX), false);
  });

  it("fails cleanly with clear error when returned dimension does not match EMBEDDING_DIMENSION (768)", async () => {
    const wrongDimGemini = new GeminiEmbeddingProvider({
      apiKey: "gemini_test_key",
      fetchFn: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          embedding: { values: new Array(384).fill(0.1) },
        }),
      }),
    });

    await assert.rejects(
      () => wrongDimGemini.embedQuery("test"),
      (err) => err instanceof EmbeddingProviderError && /expected 768, got 384/.test(err.message)
    );

    const zeroNormVec = new Array(768).fill(0);
    assert.throws(() => l2Normalize(zeroNormVec), /zero magnitude/);
  });

  it("retries transient 503/429 responses with backoff and fails cleanly on 402 credits exhausted", async () => {
    let attempts = 0;
    const sleeps = [];
    const retryProvider = new HuggingFaceEmbeddingProvider({
      token: "hf_test_token",
      maxRetries: 2,
      baseDelayMs: 100,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      fetchFn: async () => {
        attempts += 1;
        if (attempts < 3) {
          return {
            ok: false,
            status: attempts === 1 ? 503 : 429,
            text: async () => JSON.stringify({ error: "Model loading" }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => [makeDummyVec(0.05)],
        };
      },
    });

    const vec = await retryProvider.embedQuery("hello");
    assert.equal(vec.length, 768);
    assert.equal(attempts, 3);
    assert.deepEqual(sleeps, [100, 200]);

    const creditProvider = new HuggingFaceEmbeddingProvider({
      token: "hf_test_token",
      maxRetries: 2,
      sleepFn: async () => {},
      fetchFn: async () => ({
        ok: false,
        status: 402,
        text: async () => JSON.stringify({ error: "Monthly credits exceeded" }),
      }),
    });

    await assert.rejects(
      () => creditProvider.embedDocuments(["test chunk"]),
      (err) => err instanceof EmbeddingProviderError && err.statusCode === 402
    );
  });

  it("marks ragStatus=FAILED cleanly instead of crashing when embedding fails during background indexing", async () => {
    const updates = [];
    const mockDb = {
      document: {
        findUnique: async () => ({ id: 99, userId: 7 }),
        update: async ({ data }) => {
          updates.push(data);
          return { id: 99, ...data };
        },
      },
      documentPage: {
        findMany: async () => [{ pageNumber: 1, text: "Sample document text." }],
      },
    };

    const failingProvider = new HuggingFaceEmbeddingProvider({
      token: "hf_test_token",
      sleepFn: async () => {},
      fetchFn: async () => ({
        ok: false,
        status: 402,
        text: async () => "Payment Required",
      }),
    });

    const result = await indexDocumentForRag(99, {
      db: mockDb,
      embeddingProvider: failingProvider,
    });

    assert.equal(result.ragStatus, "FAILED");
    assert.match(result.ragError, /402|credits/i);
    assert.equal(updates.at(-1).ragStatus, "FAILED");
  });
});

describe("RAG Phase 2: Status Distinction, Validation, Rate Limiting & Auth/Ownership", () => {
  it("distinguishes legacy NEEDS_INDEX documents from currently INDEXING documents", () => {
    assert.equal(
      resolveDocumentRagState({ id: 5001, status: "PROCESSED", ragStatus: "PENDING" }),
      "NEEDS_INDEX"
    );
    assert.equal(
      resolveDocumentRagState({ id: 5002, status: "UPLOADED", ragStatus: "PENDING" }),
      "INDEXING"
    );
    assert.equal(
      resolveDocumentRagState({ id: 5003, status: "PROCESSING", ragStatus: "PENDING" }),
      "INDEXING"
    );
    markDocumentIndexing(5001);
    assert.equal(
      resolveDocumentRagState({ id: 5001, status: "PROCESSED", ragStatus: "PENDING" }),
      "INDEXING"
    );
    unmarkDocumentIndexing(5001);
    assert.equal(
      resolveDocumentRagState({ id: 5001, status: "PROCESSED", ragStatus: "READY" }),
      "READY"
    );
    assert.equal(
      resolveDocumentRagState({ id: 5001, status: "PROCESSED", ragStatus: "FAILED" }),
      "FAILED"
    );
  });

  it("validates question length and rejects oversized questions", () => {
    assert.throws(() => validateRagChatRequest({ question: "   " }), /cannot be empty/);
    assert.throws(
      () => validateRagChatRequest({ question: "a".repeat(1001) }),
      /exceeds maximum allowed limit/
    );
    assert.deepEqual(validateRagChatRequest({ question: "  What is on page 2?  " }), {
      question: "What is on page 2?",
    });
  });

  it("formats pgvector literal and retrieves only matching documentId & userId chunks", async () => {
    const literal = toPgVectorLiteral(makeDummyVec(0.1));
    assert.ok(literal.startsWith("[") && literal.endsWith("]"));

    let capturedValues = null;
    const mockDb = {
      document: {
        findUnique: async () => ({
          id: 12,
          userId: 44,
          status: "PROCESSED",
          ragStatus: "READY",
        }),
      },
      $queryRaw: async (_strings, ...values) => {
        capturedValues = values;
        return [
          {
            id: 1,
            pageNumber: 3,
            chunkIndex: 4,
            content: "Photosynthesis converts light energy into chemical energy.",
            similarity: 0.9123,
          },
        ];
      },
    };

    const fakeProvider = {
      embedQuery: async () => makeDummyVec(0.2),
    };
    const fakeGroq = {
      chat: {
        completions: {
          create: async () => ({
            choices: [
              {
                message: {
                  content: "Photosynthesis converts light energy into chemical energy.",
                },
              },
            ],
          }),
        },
      },
    };

    const res = await chatWithDocument(
      { documentId: 12, userId: 44, question: "How does photosynthesis work?" },
      { db: mockDb, embeddingProvider: fakeProvider, groqClient: fakeGroq }
    );

    assert.equal(res.documentId, 12);
    assert.match(res.answer, /Photosynthesis/);
    assert.equal(res.sources.length, 1);
    assert.equal(res.sources[0].pageNumber, 3);
    assert.ok(capturedValues.includes(12), "SQL query must bind documentId");
    assert.ok(capturedValues.includes(44), "SQL query must bind userId");

    // Not-found fallback clears misleading sources
    const notFoundGroq = {
      chat: {
        completions: {
          create: async () => ({ choices: [{ message: { content: RAG_NOT_FOUND_ANSWER } }] }),
        },
      },
    };
    const notFoundRes = await chatWithDocument(
      { documentId: 12, userId: 44, question: "Who won the 1998 world cup?" },
      { db: mockDb, embeddingProvider: fakeProvider, groqClient: notFoundGroq }
    );
    assert.equal(notFoundRes.answer, RAG_NOT_FOUND_ANSWER);
    assert.deepEqual(notFoundRes.sources, []);
  });

  it("enforces rate limiting (429) on protected endpoints", async () => {
    const app = express();
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    app.post("/limited", (req, _res, next) => {
      req.user = { id: 999 };
      next();
    }, limiter, (_req, res) => res.json({ ok: true }));
    app.use(errorMiddleware);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    try {
      const { port } = server.address();
      const r1 = await fetch(`http://127.0.0.1:${port}/limited`, { method: "POST" });
      const r2 = await fetch(`http://127.0.0.1:${port}/limited`, { method: "POST" });
      const r3 = await fetch(`http://127.0.0.1:${port}/limited`, { method: "POST" });
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      assert.equal(r3.status, 429);
      assert.ok(r3.headers.get("retry-after"));
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  describe("Express Auth & Ownership Enforcement on /chat and /rag routes", () => {
    const origDocFindUnique = prisma.document.findUnique;
    let server;
    let baseUrl;

    before(async () => {
      prisma.document.findUnique = async ({ where }) => {
        if (where.id === 101) {
          return { id: 101, userId: 1, status: "PROCESSED", ragStatus: "PENDING" };
        }
        return null;
      };

      const app = express();
      app.use(express.json());
      app.use("/api/documents", documentRoutes);
      app.use(errorMiddleware);

      server = await new Promise((resolve) => {
        const s = app.listen(0, "127.0.0.1", () => resolve(s));
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    });

    after(async () => {
      prisma.document.findUnique = origDocFindUnique;
      if (server) {
        await new Promise((resolve) => server.close(resolve));
      }
    });

    it("rejects unauthenticated requests with 401 and cross-user requests with 403", async () => {
      const unauthChat = await fetch(`${baseUrl}/api/documents/101/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: "Hello?" }),
      });
      assert.equal(unauthChat.status, 401);

      const otherUserToken = jwt.sign({ id: 2 }, config.jwtSecret, { expiresIn: "1h" });

      const forbiddenChat = await fetch(`${baseUrl}/api/documents/101/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${otherUserToken}`,
        },
        body: JSON.stringify({ question: "Secret?" }),
      });
      assert.equal(forbiddenChat.status, 403);

      const forbiddenStatus = await fetch(`${baseUrl}/api/documents/101/rag/status`, {
        headers: { Authorization: `Bearer ${otherUserToken}` },
      });
      assert.equal(forbiddenStatus.status, 403);

      const forbiddenReindex = await fetch(`${baseUrl}/api/documents/101/rag/reindex`, {
        method: "POST",
        headers: { Authorization: `Bearer ${otherUserToken}` },
      });
      assert.equal(forbiddenReindex.status, 403);
    });

    it("returns 409 NEEDS_INDEX when owner chats on an unindexed legacy document", async () => {
      const ownerToken = jwt.sign({ id: 1 }, config.jwtSecret, { expiresIn: "1h" });
      const res = await fetch(`${baseUrl}/api/documents/101/chat`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ question: "Summarize chapter 1" }),
      });
      assert.equal(res.status, 409);
      const body = await res.json();
      assert.match(body.message, /Re-index/i);
    });
  });

  describe("Step Logging, Timeouts, Retries & Error Isolation", () => {
    it("redacts API keys, tokens, and database URLs before logging", () => {
      const sanitized = redactSensitiveText(
        "Failed postgresql://admin:supersecret@ep-host/db with Bearer eyJabc.def and AIzaSyD1234567890abcdef and gsk_secret1234567890"
      );
      assert.equal(sanitized.includes("supersecret"), false);
      assert.equal(sanitized.includes("eyJabc"), false);
      assert.equal(sanitized.includes("AIzaSyD"), false);
      assert.equal(sanitized.includes("gsk_secret"), false);
      assert.match(sanitized, /\[REDACTED\]/);
    });

    it("retries transient Gemini query timeout once and succeeds", async () => {
      let calls = 0;
      const sleeps = [];
      const provider = new GeminiEmbeddingProvider({
        apiKey: "AIzaFakeTestKey123456",
        maxRetries: 1,
        baseDelayMs: 50,
        requestTimeoutMs: 500,
        sleepFn: async (ms) => sleeps.push(ms),
        fetchFn: async () => {
          calls += 1;
          if (calls === 1) {
            const abortErr = new Error("Aborted");
            abortErr.name = "AbortError";
            throw abortErr;
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ embedding: { values: makeDummyVec(0.25) } }),
          };
        },
      });

      const vec = await provider.embedQuery("What is in chapter 1?");
      assert.equal(vec.length, 768);
      assert.equal(calls, 2);
      assert.deepEqual(sleeps, [50]);
    });

    it("logs [RAG:question_embedding] and returns 429 on Gemini rate limit", async () => {
      const logged = [];
      const mockLogger = { error: (msg) => logged.push(msg) };
      const mockDb = {
        document: {
          findUnique: async () => ({ id: 12, userId: 44, status: "PROCESSED", ragStatus: "READY" }),
        },
      };

      const failingEmbedder = new GeminiEmbeddingProvider({
        apiKey: "AIzaSecretValueShouldNotLog",
        maxRetries: 0,
        fetchFn: async () => ({
          ok: false,
          status: 429,
          text: async () => JSON.stringify({ error: { message: "Quota exceeded for embedContent" } }),
        }),
      });

      await assert.rejects(
        () =>
          chatWithDocument(
            { documentId: 12, userId: 44, question: "Explain page 1" },
            { db: mockDb, embeddingProvider: failingEmbedder, logger: mockLogger }
          ),
        (err) => err.statusCode === 429 && /Embedding rate limit exceeded/i.test(err.message)
      );

      assert.equal(logged.length, 1);
      assert.match(logged[0], /^\[RAG:question_embedding\]/);
      assert.match(logged[0], /status=429/);
      assert.equal(logged[0].includes("AIzaSecretValue"), false);
    });

    it("logs [RAG:vector_search] and returns 503 on database timeout", async () => {
      const logged = [];
      const mockLogger = { error: (msg) => logged.push(msg) };
      const mockDb = {
        document: {
          findUnique: async () => ({ id: 12, userId: 44, status: "PROCESSED", ragStatus: "READY" }),
        },
        $queryRaw: async () => {
          const e = new Error("Can't reach database server at postgresql://user:pass@neon/db");
          e.code = "P1001";
          throw e;
        },
      };

      await assert.rejects(
        () =>
          chatWithDocument(
            { documentId: 12, userId: 44, question: "Explain page 1" },
            {
              db: mockDb,
              embeddingProvider: { name: "gemini", embedQuery: async () => makeDummyVec(0.2) },
              logger: mockLogger,
            }
          ),
        (err) => err.statusCode === 503 && /Database connection timed out/i.test(err.message)
      );

      assert.equal(logged.length, 1);
      assert.match(logged[0], /^\[RAG:vector_search\]/);
      assert.match(logged[0], /status=503/);
      assert.equal(logged[0].includes("user:pass"), false);
    });

    it("retries Groq 429 once and logs [RAG:answer_generation] on persistent failure or timeout", async () => {
      const logged = [];
      const sleeps = [];
      const mockLogger = { error: (msg) => logged.push(msg) };
      const mockDb = {
        document: {
          findUnique: async () => ({ id: 12, userId: 44, status: "PROCESSED", ragStatus: "READY" }),
        },
        $queryRaw: async () => [
          { id: 1, pageNumber: 2, chunkIndex: 0, content: "Chunk content", similarity: 0.9 },
        ],
      };
      const fakeEmbedder = { name: "gemini", embedQuery: async () => makeDummyVec(0.1) };

      // 1) Transient Groq 429 recovers on retry
      let groqAttempts = 0;
      const recoveringGroq = {
        chat: {
          completions: {
            create: async () => {
              groqAttempts += 1;
              if (groqAttempts === 1) {
                const err = new Error("Rate limit");
                err.status = 429;
                throw err;
              }
              return { choices: [{ message: { content: "Recovered answer from page 2." } }] };
            },
          },
        },
      };

      const okRes = await chatWithDocument(
        { documentId: 12, userId: 44, question: "What is on page 2?" },
        {
          db: mockDb,
          embeddingProvider: fakeEmbedder,
          groqClient: recoveringGroq,
          groqMaxRetries: 1,
          groqBaseDelayMs: 25,
          sleepFn: async (ms) => sleeps.push(ms),
          logger: mockLogger,
        }
      );
      assert.equal(groqAttempts, 2);
      assert.deepEqual(sleeps, [25]);
      assert.equal(okRes.answer, "Recovered answer from page 2.");
      assert.equal(logged.length, 0);

      // 2) Groq timeout logs [RAG:answer_generation] status=504 and returns 503
      const slowGroq = {
        chat: {
          completions: {
            create: () => new Promise(() => {}),
          },
        },
      };

      await assert.rejects(
        () =>
          chatWithDocument(
            { documentId: 12, userId: 44, question: "Will time out" },
            {
              db: mockDb,
              embeddingProvider: fakeEmbedder,
              groqClient: slowGroq,
              groqTimeoutMs: 40,
              groqMaxRetries: 0,
              logger: mockLogger,
            }
          ),
        (err) => err.statusCode === 503 && /timed out waiting for Groq/i.test(err.message)
      );

      assert.equal(logged.length, 1);
      assert.match(logged[0], /^\[RAG:answer_generation\]/);
      assert.match(logged[0], /provider=groq/);
      assert.match(logged[0], /status=504/);
    });
  });
});
