import "dotenv/config";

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

export const config = {
  port: Number(process.env.PORT) || 3001,
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  bcryptSaltRounds: Number(process.env.BCRYPT_SALT_ROUNDS) || 12,
  nodeEnv,
  corsOrigin: process.env.CORS_ORIGIN || "",
  storageProvider,
  blobReadWriteToken,
  groqApiKey: process.env.GROQ_API_KEY,
  groqModel: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
};
