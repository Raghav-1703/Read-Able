import "dotenv/config";

export const DEFAULT_MAX_UPLOAD_MB = 10;
export const EMBEDDING_DIMENSION = 768;
export const SUPPORTED_EMBEDDING_PROVIDERS = ["huggingface", "gemini"];

export const resolveAppTimezone = (rawValue = process.env.APP_TIMEZONE) => {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return "";
  }

  const trimmed = String(rawValue).trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
  } catch {
    throw new Error(
      `Invalid APP_TIMEZONE '${rawValue}'. Must be a valid IANA timezone name (for example 'Asia/Kolkata').`
    );
  }

  return trimmed;
};

export const resolveMaxUploadMb = (rawValue = process.env.MAX_UPLOAD_MB) => {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === "") {
    return DEFAULT_MAX_UPLOAD_MB;
  }

  const parsed = Number(String(rawValue).trim());
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(
      `Invalid MAX_UPLOAD_MB '${rawValue}'. Must be a positive number (in MB).`
    );
  }

  return parsed;
};

if (!process.env.JWT_SECRET) {
  console.error("FATAL: JWT_SECRET is not set.");
  process.exit(1);
}

if (process.env.JWT_SECRET.length < 32) {
  console.error("FATAL: JWT_SECRET must be at least 32 characters long.");
  process.exit(1);
}

const nodeEnv = (process.env.NODE_ENV || "development").trim();
const rawStorageProvider = (process.env.STORAGE_PROVIDER || "").trim().toLowerCase();

if (rawStorageProvider && rawStorageProvider !== "local" && rawStorageProvider !== "blob") {
  console.error(
    `FATAL: Invalid STORAGE_PROVIDER '${process.env.STORAGE_PROVIDER}'. Expected 'local' or 'blob'.`
  );
  process.exit(1);
}

const storageProvider =
  rawStorageProvider || (nodeEnv.toLowerCase() === "production" ? "blob" : "local");
const blobReadWriteToken = (process.env.BLOB_READ_WRITE_TOKEN || "").trim();

if (storageProvider === "blob" && !blobReadWriteToken) {
  console.error(
    "FATAL: BLOB_READ_WRITE_TOKEN is required when storage provider is 'blob'."
  );
  process.exit(1);
}

let maxUploadMb;
try {
  maxUploadMb = resolveMaxUploadMb(process.env.MAX_UPLOAD_MB);
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
}

const embeddingProvider = (process.env.EMBEDDING_PROVIDER || "huggingface")
  .trim()
  .toLowerCase();

if (!SUPPORTED_EMBEDDING_PROVIDERS.includes(embeddingProvider)) {
  console.error(
    `FATAL: Invalid EMBEDDING_PROVIDER '${process.env.EMBEDDING_PROVIDER}'. Supported providers: ${SUPPORTED_EMBEDDING_PROVIDERS.join(", ")}.`
  );
  process.exit(1);
}

let appTimezone;
try {
  appTimezone = resolveAppTimezone(process.env.APP_TIMEZONE);
} catch (err) {
  console.error(`FATAL: ${err.message}`);
  process.exit(1);
}

export const config = {
  port: Number(process.env.PORT) || 3001,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  bcryptSaltRounds: Number(process.env.BCRYPT_SALT_ROUNDS) || 12,
  nodeEnv,
  corsOrigin: process.env.CORS_ORIGIN || "",
  storageProvider,
  blobReadWriteToken,
  maxUploadMb,
  maxFileSizeBytes: Math.floor(maxUploadMb * 1024 * 1024),
  groqApiKey: process.env.GROQ_API_KEY,
  groqModel: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
  embeddingProvider,
  embeddingDimension: EMBEDDING_DIMENSION,
  geminiApiKey: (process.env.GEMINI_API_KEY || "").trim(),
  geminiEmbeddingModel: (process.env.GEMINI_EMBEDDING_MODEL || "gemini-embedding-001").trim(),
  hfApiToken: (process.env.HF_API_TOKEN || "").trim(),
  hfEmbeddingModel: (process.env.HF_EMBEDDING_MODEL || "BAAI/bge-small-en-v1.5").trim(),
  appTimezone,
};
