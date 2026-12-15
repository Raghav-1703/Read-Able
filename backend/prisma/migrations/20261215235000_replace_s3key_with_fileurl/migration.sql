-- AlterTable
ALTER TABLE "Document" RENAME COLUMN "s3Key" TO "fileUrl";

-- RenameIndex
ALTER INDEX "Document_s3Key_key" RENAME TO "Document_fileUrl_key";
