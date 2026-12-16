// CLI script to index existing documents into pgvector for RAG chat.
// Usage (inside backend/):
//   node scripts/reindex-rag.js                  # Indexes documents where ragStatus != READY
//   node scripts/reindex-rag.js --all            # Re-indexes all documents
//   node scripts/reindex-rag.js --documentId=12  # Indexes a single document by ID
//   node scripts/reindex-rag.js --userId=3       # Indexes all documents for a specific user

import "dotenv/config";

const argList = process.argv.slice(2);
const hasFlag = (name) => argList.includes(`--${name}`);
const getArgValue = (name) => {
  const prefix = `--${name}=`;
  const match = argList.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length).trim() : null;
};

async function main() {
  const { default: prisma } = await import("../src/config/database.js");
  const extractionService = await import(
    "../src/features/documents/extraction/document-extraction.service.js"
  );
  const {
    deleteDocumentChunks,
    indexDocumentForRag,
  } = await import("../src/features/rag/rag.service.js");

  const reindexAll = hasFlag("all");
  const documentIdRaw = getArgValue("documentId");
  const userIdRaw = getArgValue("userId");

  const where = {};
  if (documentIdRaw) {
    where.id = Number.parseInt(documentIdRaw, 10);
  } else if (!reindexAll) {
    where.ragStatus = { not: "READY" };
  }
  if (userIdRaw) {
    where.userId = Number.parseInt(userIdRaw, 10);
  }

  try {
    const documents = await prisma.document.findMany({
      where,
      orderBy: { id: "asc" },
    });

    if (documents.length === 0) {
      console.log("No matching documents require RAG indexing.");
      return;
    }

    console.log(`Found ${documents.length} document(s) to index for RAG chat.`);

    let succeeded = 0;
    let failed = 0;

    for (const doc of documents) {
      console.log(`Processing Document #${doc.id} ("${doc.title}")...`);
      try {
        // Delete existing chunks first so vectors from different embedding models cannot mix
        await deleteDocumentChunks(doc.id);
        await prisma.document.update({
          where: { id: doc.id },
          data: { ragStatus: "PENDING", ragError: null, ragIndexedAt: null },
        });

        const pageCount = await prisma.documentPage.count({
          where: { documentId: doc.id },
        });
        if (doc.status !== "PROCESSED" || pageCount === 0) {
          await extractionService.extractAndIndexDocument(doc);
        } else {
          await indexDocumentForRag(doc.id);
        }

        const updated = await prisma.document.findUnique({
          where: { id: doc.id },
          select: { ragStatus: true, ragError: true },
        });

        if (updated?.ragStatus === "READY") {
          succeeded += 1;
          console.log(`  -> READY`);
        } else {
          failed += 1;
          console.warn(`  -> FAILED: ${updated?.ragError || "Unknown error"}`);
        }
      } catch (err) {
        failed += 1;
        console.error(`  -> ERROR: ${err?.message || err}`);
      }
    }

    console.log(`Completed RAG re-indexing. Ready: ${succeeded}, Failed: ${failed}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error("Fatal error in reindex-rag:", err);
  process.exit(1);
});
