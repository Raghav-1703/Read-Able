// Pluggable embedding provider interface for RAG indexing and retrieval
import { config, EMBEDDING_DIMENSION } from "../../config/env.js";
import { AppError, ValidationError } from "../../shared/utils/errors.js";

export const BGE_QUERY_PREFIX =
  "Represent this sentence for searching relevant passages: ";

export const DEFAULT_HF_BATCH_SIZE = 16;
export const DEFAULT_GEMINI_BATCH_SIZE = 10;
export const DEFAULT_INTER_BATCH_DELAY_MS = 250;
export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
export const DEFAULT_MAX_RETRIES = 3;
export const DEFAULT_BASE_DELAY_MS = 1000;

export class EmbeddingProviderError extends AppError {
  constructor(message, statusCode = 502, upstreamStatus = statusCode) {
    super(message, statusCode);
    this.upstreamStatus = upstreamStatus;
  }
}

/**
 * Returns true if the model belongs to the BGE family and benefits from query instruction prefixing.
 *
 * @param {string} modelName
 * @returns {boolean}
 */
export const isBgeModel = (modelName = "") => /bge/i.test(String(modelName));

/**
 * Applies BGE query prefix ONLY for BGE questions (never for document chunks or Gemini models).
 *
 * @param {string} query
 * @param {string} modelName
 * @returns {string}
 */
export const formatQueryForEmbeddingModel = (query, modelName = "") => {
  const clean = String(query || "").trim();
  if (!clean) return "";
  return isBgeModel(modelName) ? `${BGE_QUERY_PREFIX}${clean}` : clean;
};

/**
 * Validates numeric vector length against expectedDim (EMBEDDING_DIMENSION).
 *
 * @param {unknown} vec
 * @param {number} [expectedDim]
 * @param {number} [index]
 * @returns {number[]}
 */
export function validateVectorDimension(
  vec,
  expectedDim = EMBEDDING_DIMENSION,
  index = 0
) {
  if (!Array.isArray(vec) || vec.length !== expectedDim) {
    throw new EmbeddingProviderError(
      `Embedding dimension mismatch at index ${index}: expected ${expectedDim}, got ${Array.isArray(vec) ? vec.length : "non-array"}`,
      502
    );
  }

  return vec.map((val) => {
    const num = Number(val);
    if (!Number.isFinite(num)) {
      throw new EmbeddingProviderError(
        "Embedding vector contains non-finite numeric values",
        502
      );
    }
    return num;
  });
}

/**
 * L2-normalizes a numeric vector so unit vectors work accurately with cosine distance.
 * Required for gemini-embedding-001 when outputDimensionality < 3072.
 *
 * @param {number[]} vector
 * @returns {number[]}
 */
export function l2Normalize(vector) {
  let sumSq = 0;
  for (const val of vector) {
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm === 0) {
    throw new EmbeddingProviderError(
      "Embedding vector has zero magnitude and cannot be L2-normalized",
      502
    );
  }
  return vector.map((val) => val / norm);
}

/**
 * Normalizes a Hugging Face feature-extraction JSON payload into a 2D array of vectors.
 * Handles 1D (single vector), 2D (batch vectors), and 3D (token-level embeddings -> mean pooling).
 *
 * @param {unknown} payload
 * @param {number} expectedCount
 * @param {number} [expectedDim]
 * @returns {number[][]}
 */
export function normalizeEmbeddingMatrix(
  payload,
  expectedCount,
  expectedDim = EMBEDDING_DIMENSION
) {
  if (!Array.isArray(payload) || payload.length === 0) {
    throw new EmbeddingProviderError(
      "Embedding provider returned an empty response",
      502
    );
  }

  let vectors;

  if (typeof payload[0] === "number") {
    vectors = [payload];
  } else if (Array.isArray(payload[0]) && typeof payload[0][0] === "number") {
    vectors = payload;
  } else if (
    Array.isArray(payload[0]) &&
    Array.isArray(payload[0][0]) &&
    typeof payload[0][0][0] === "number"
  ) {
    // 3D token embeddings [batch][tokens][dim] -> mean pool across tokens
    vectors = payload.map((tokenMatrix) => {
      const tokenCount = tokenMatrix.length || 1;
      const dims = tokenMatrix[0]?.length || 0;
      const pooled = new Array(dims).fill(0);
      for (const tokenVec of tokenMatrix) {
        for (let i = 0; i < dims; i += 1) {
          pooled[i] += Number(tokenVec[i]) || 0;
        }
      }
      for (let i = 0; i < dims; i += 1) {
        pooled[i] /= tokenCount;
      }
      return pooled;
    });
  } else {
    throw new EmbeddingProviderError(
      "Unexpected embedding response format from provider",
      502
    );
  }

  if (vectors.length !== expectedCount) {
    throw new EmbeddingProviderError(
      `Embedding count mismatch: expected ${expectedCount}, received ${vectors.length}`,
      502
    );
  }

  return vectors.map((vec, index) =>
    validateVectorDimension(vec, expectedDim, index)
  );
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function parseHttpErrorDetails(res) {
  try {
    const text = await res.text();
    if (!text) return "";
    try {
      const parsed = JSON.parse(text);
      const errObj = parsed?.error;
      if (typeof errObj === "string") return errObj.slice(0, 240);
      if (errObj && typeof errObj.message === "string") {
        return errObj.message.slice(0, 240);
      }
      return String(parsed?.message || text).slice(0, 240);
    } catch {
      return text.slice(0, 240);
    }
  } catch {
    return "";
  }
}

/**
 * Hugging Face Inference API embedding provider.
 */
export class HuggingFaceEmbeddingProvider {
  constructor(options = {}) {
    this.name = "huggingface";
    this.token = (options.token ?? config.hfApiToken ?? "").trim();
    this.model = (
      options.model ||
      config.hfEmbeddingModel ||
      "BAAI/bge-small-en-v1.5"
    ).trim();
    this.dimension = options.dimension || EMBEDDING_DIMENSION;
    this.batchSize = Math.max(1, options.batchSize || DEFAULT_HF_BATCH_SIZE);
    this.requestTimeoutMs = Math.max(
      100,
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    );
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? 800);
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.sleepFn = options.sleepFn || defaultSleep;
  }

  _getEndpointUrl() {
    return `https://router.huggingface.co/hf-inference/models/${this.model}/pipeline/feature-extraction`;
  }

  _getTokenOrThrow() {
    if (!this.token) {
      throw new EmbeddingProviderError(
        "Hugging Face API token is not configured on the server (missing HF_API_TOKEN).",
        503,
        503
      );
    }
    return this.token;
  }

  async _embedBatchWithRetry(batch) {
    const token = this._getTokenOrThrow();
    const url = this._getEndpointUrl();

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.requestTimeoutMs);

      try {
        const res = await this.fetchFn(url, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            inputs: batch,
            options: { wait_for_model: true },
          }),
          signal: controller.signal,
        });

        if (res.ok) {
          const payload = await res.json();
          return normalizeEmbeddingMatrix(payload, batch.length, this.dimension);
        }

        const details = await parseHttpErrorDetails(res);

        if (res.status === 402) {
          throw new EmbeddingProviderError(
            "Hugging Face free inference credits exhausted (HTTP 402). Please check billing or switch EMBEDDING_PROVIDER.",
            402,
            402
          );
        }
        if (res.status === 401) {
          throw new EmbeddingProviderError(
            "Hugging Face API token is invalid or expired (HTTP 401).",
            503,
            401
          );
        }
        if (res.status === 403) {
          throw new EmbeddingProviderError(
            "Hugging Face token lacks 'Inference Providers' permission (HTTP 403).",
            503,
            403
          );
        }

        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt === this.maxRetries) {
          const finalStatus = res.status === 429 ? 429 : 502;
          const prefix =
            res.status === 429
              ? "Hugging Face rate limit exceeded (HTTP 429)."
              : `Hugging Face embedding request failed (HTTP ${res.status}).`;
          throw new EmbeddingProviderError(
            details ? `${prefix} ${details}` : prefix,
            finalStatus,
            res.status
          );
        }

        const backoffMs = this.baseDelayMs * Math.pow(2, attempt);
        await this.sleepFn(backoffMs);
      } catch (err) {
        if (err instanceof EmbeddingProviderError) {
          throw err;
        }
        const isTimeout = err?.name === "AbortError";
        if (attempt === this.maxRetries) {
          throw new EmbeddingProviderError(
            isTimeout
              ? `Hugging Face embedding request timed out after ${this.requestTimeoutMs}ms.`
              : `Embedding request failed: ${err?.message || "network error"}`,
            isTimeout ? 503 : 502,
            isTimeout ? 504 : 502
          );
        }
        const backoffMs = this.baseDelayMs * Math.pow(2, attempt);
        await this.sleepFn(backoffMs);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    throw new EmbeddingProviderError("Embedding request failed after retries", 502, 502);
  }

  async embedDocuments(texts) {
    if (!Array.isArray(texts) || texts.length === 0) {
      return [];
    }

    const cleaned = texts.map((t) => String(t || "").trim());
    const allVectors = [];

    for (let i = 0; i < cleaned.length; i += this.batchSize) {
      const batch = cleaned.slice(i, i + this.batchSize);
      const batchVectors = await this._embedBatchWithRetry(batch);
      allVectors.push(...batchVectors);
    }

    return allVectors;
  }

  async embedQuery(question) {
    const formatted = formatQueryForEmbeddingModel(question, this.model);
    if (!formatted) {
      throw new ValidationError("Question cannot be empty");
    }

    const [vector] = await this._embedBatchWithRetry([formatted]);
    return vector;
  }
}

/**
 * Google Gemini API embedding provider (gemini-embedding-001, 768 dims + L2 normalization).
 */
export class GeminiEmbeddingProvider {
  constructor(options = {}) {
    this.name = "gemini";
    this.apiKey = (options.apiKey ?? config.geminiApiKey ?? "").trim();
    this.model = (
      options.model ||
      config.geminiEmbeddingModel ||
      "gemini-embedding-001"
    ).trim();
    this.dimension = options.dimension || EMBEDDING_DIMENSION;
    this.batchSize = Math.max(1, options.batchSize || DEFAULT_GEMINI_BATCH_SIZE);
    this.interBatchDelayMs = Math.max(
      0,
      options.interBatchDelayMs ?? DEFAULT_INTER_BATCH_DELAY_MS
    );
    this.requestTimeoutMs = Math.max(
      100,
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    );
    this.maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
    this.baseDelayMs = Math.max(0, options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);
    this.fetchFn = options.fetchFn || globalThis.fetch;
    this.sleepFn = options.sleepFn || defaultSleep;
  }

  _getApiKeyOrThrow() {
    if (!this.apiKey) {
      throw new EmbeddingProviderError(
        "Gemini API key is not configured on the server (missing GEMINI_API_KEY).",
        503,
        503
      );
    }
    return this.apiKey;
  }

  _getEmbedContentUrl() {
    return `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:embedContent`;
  }

  _getBatchEmbedUrl() {
    return `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:batchEmbedContents`;
  }

  async _postWithRetry(url, body, retriesOverride = this.maxRetries) {
    const apiKey = this._getApiKeyOrThrow();
    const maxAttempts = Math.max(0, retriesOverride);

    for (let attempt = 0; attempt <= maxAttempts; attempt += 1) {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.requestTimeoutMs);

      try {
        const res = await this.fetchFn(url, {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (res.ok) {
          return await res.json();
        }

        const details = await parseHttpErrorDetails(res);

        // Non-retryable client / auth / permission errors
        if (res.status === 400) {
          throw new EmbeddingProviderError(
            details
              ? `Gemini rejected the embedding request (HTTP 400): ${details}`
              : "Gemini rejected the embedding request (HTTP 400).",
            400,
            400
          );
        }
        if (res.status === 401 || res.status === 403) {
          throw new EmbeddingProviderError(
            details
              ? `Gemini API key is invalid or unauthorized (HTTP ${res.status}): ${details}`
              : `Gemini API key is invalid or unauthorized (HTTP ${res.status}).`,
            503,
            res.status
          );
        }

        const retryable = res.status === 429 || res.status >= 500;
        if (!retryable || attempt === maxAttempts) {
          const finalStatus = res.status === 429 ? 429 : 502;
          const prefix =
            res.status === 429
              ? "Gemini embedding rate limit or free-tier quota exceeded (HTTP 429). Please wait and try again."
              : `Gemini embedding request failed (HTTP ${res.status}).`;
          throw new EmbeddingProviderError(
            details ? `${prefix} ${details}` : prefix,
            finalStatus,
            res.status
          );
        }

        const backoffMs = this.baseDelayMs * Math.pow(2, attempt);
        await this.sleepFn(backoffMs);
      } catch (err) {
        if (err instanceof EmbeddingProviderError) {
          throw err;
        }
        const isTimeout = err?.name === "AbortError";
        if (attempt === maxAttempts) {
          throw new EmbeddingProviderError(
            isTimeout
              ? `Gemini embedding request timed out after ${this.requestTimeoutMs}ms.`
              : `Gemini embedding request failed: ${err?.message || "network error"}`,
            isTimeout ? 503 : 502,
            isTimeout ? 504 : 502
          );
        }
        const backoffMs = this.baseDelayMs * Math.pow(2, attempt);
        await this.sleepFn(backoffMs);
      } finally {
        clearTimeout(timeoutId);
      }
    }

    throw new EmbeddingProviderError("Gemini embedding request failed after retries", 502, 502);
  }

  /**
   * Generates L2-normalized 768-dim document chunk embeddings in small batches with RETRIEVAL_DOCUMENT.
   *
   * @param {string[]} texts
   * @returns {Promise<number[][]>}
   */
  async embedDocuments(texts) {
    if (!Array.isArray(texts) || texts.length === 0) {
      return [];
    }

    const cleaned = texts.map((t) => String(t || "").trim());
    const url = this._getBatchEmbedUrl();
    const allVectors = [];

    for (let i = 0; i < cleaned.length; i += this.batchSize) {
      if (i > 0 && this.interBatchDelayMs > 0) {
        await this.sleepFn(this.interBatchDelayMs);
      }

      const batch = cleaned.slice(i, i + this.batchSize);
      const payload = await this._postWithRetry(url, {
        requests: batch.map((text) => ({
          model: `models/${this.model}`,
          content: { parts: [{ text }] },
          taskType: "RETRIEVAL_DOCUMENT",
          outputDimensionality: this.dimension,
        })),
      });

      const embeddings = payload?.embeddings;
      if (!Array.isArray(embeddings) || embeddings.length !== batch.length) {
        throw new EmbeddingProviderError(
          `Gemini batch embedding count mismatch: expected ${batch.length}, received ${Array.isArray(embeddings) ? embeddings.length : 0}`,
          502
        );
      }

      for (let idx = 0; idx < embeddings.length; idx += 1) {
        const validated = validateVectorDimension(
          embeddings[idx]?.values,
          this.dimension,
          i + idx
        );
        allVectors.push(l2Normalize(validated));
      }
    }

    return allVectors;
  }

  /**
   * Generates an L2-normalized 768-dim question embedding with RETRIEVAL_QUERY (no BGE prefix).
   *
   * @param {string} question
   * @returns {Promise<number[]>}
   */
  async embedQuery(question) {
    const clean = String(question || "").trim();
    if (!clean) {
      throw new ValidationError("Question cannot be empty");
    }

    const payload = await this._postWithRetry(
      this._getEmbedContentUrl(),
      {
        model: `models/${this.model}`,
        content: { parts: [{ text: clean }] },
        taskType: "RETRIEVAL_QUERY",
        outputDimensionality: this.dimension,
      },
      Math.max(1, this.maxRetries)
    );

    const validated = validateVectorDimension(
      payload?.embedding?.values,
      this.dimension,
      0
    );
    return l2Normalize(validated);
  }
}

/**
 * Factory creating the configured embedding provider.
 *
 * @param {string} [providerName]
 * @param {Object} [options]
 * @returns {HuggingFaceEmbeddingProvider | GeminiEmbeddingProvider}
 */
export function createEmbeddingProvider(
  providerName = config.embeddingProvider,
  options = {}
) {
  const normalized = (providerName || "huggingface").trim().toLowerCase();
  switch (normalized) {
    case "huggingface":
      return new HuggingFaceEmbeddingProvider(options);
    case "gemini":
      return new GeminiEmbeddingProvider(options);
    default:
      throw new EmbeddingProviderError(
        `Unsupported embedding provider '${providerName}'.`,
        500
      );
  }
}

let defaultProvider = null;

export const getEmbeddingProvider = () => {
  if (!defaultProvider) {
    defaultProvider = createEmbeddingProvider();
  }
  return defaultProvider;
};
