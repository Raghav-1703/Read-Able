// Defines Express routes for document management endpoints and maps them to controller methods
import { Router } from "express";
import { authenticate } from "../../shared/middleware/auth.middleware.js";
import {
  getDocuments,
  getDocument,
  createDocument,
  updateDocument,
  deleteDocument,
  streamDocument,
  getDocumentContent,
} from "./document.controller.js";
import { uploadDocumentMiddleware } from "../../shared/middleware/upload.middleware.js";
import { createRateLimiter } from "../../shared/middleware/rateLimit.middleware.js";
import documentReadingRoutes from "../reading/reading.document.routes.js";
import aiRoutes from "../ai/ai.routes.js";
import {
  chatDocumentController,
  getRagStatusController,
  reindexRagController,
} from "../rag/rag.controller.js";

const router = Router();

const chatRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 15,
  message: "Too many chat requests. Please wait a minute before asking more questions.",
});

const reindexRateLimiter = createRateLimiter({
  windowMs: 60_000,
  maxRequests: 5,
  message: "Too many re-index requests. Please wait a minute before trying again.",
});

// Protect all document endpoints with JWT authentication
router.use(authenticate);

router.get("/", getDocuments);
router.post("/", uploadDocumentMiddleware, createDocument);
router.get("/:id", getDocument);
router.put("/:id", updateDocument);
router.delete("/:id", deleteDocument);
router.get("/:id/stream", streamDocument);
router.get("/:id/content", getDocumentContent);
router.post("/:id/chat", chatRateLimiter, chatDocumentController);
router.get("/:id/rag/status", getRagStatusController);
router.post("/:id/rag/reindex", reindexRateLimiter, reindexRagController);
router.use("/:id/ai", aiRoutes);
router.use("/:documentId", documentReadingRoutes);

export default router;
