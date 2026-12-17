-- Remove existing chunks from previous embedding model/dimension before altering column
DELETE FROM "DocumentChunk";

-- Drop old 384-dim HNSW index
DROP INDEX IF EXISTS "DocumentChunk_embedding_hnsw_idx";

-- Change DocumentChunk.embedding from vector(384) to vector(768)
ALTER TABLE "DocumentChunk"
ALTER COLUMN "embedding" TYPE vector(768);

-- Recreate HNSW cosine similarity index for 768-dim vectors
CREATE INDEX "DocumentChunk_embedding_hnsw_idx" ON "DocumentChunk" USING hnsw ("embedding" vector_cosine_ops);

-- Reset all documents to PENDING so they are re-indexed cleanly with the 768-dim model
UPDATE "Document"
SET "ragStatus" = 'PENDING',
    "ragError" = NULL,
    "ragIndexedAt" = NULL;
