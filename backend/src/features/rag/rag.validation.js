// Validates RAG chat request inputs and enforces maximum question length limits
import { ValidationError } from "../../shared/utils/errors.js";

export const MAX_CHAT_QUESTION_LENGTH = 1000;

/**
 * Validates a chat question payload.
 *
 * @param {Object} body
 * @returns {{ question: string }}
 */
export const validateRagChatRequest = (body = {}) => {
  if (!body || typeof body !== "object") {
    throw new ValidationError("Request body is required");
  }

  const { question } = body;
  if (!question || typeof question !== "string") {
    throw new ValidationError("Question is required and must be a string");
  }

  const trimmed = question.trim();
  if (trimmed.length === 0) {
    throw new ValidationError("Question cannot be empty");
  }

  if (trimmed.length > MAX_CHAT_QUESTION_LENGTH) {
    throw new ValidationError(
      `Question length exceeds maximum allowed limit of ${MAX_CHAT_QUESTION_LENGTH} characters (received ${trimmed.length})`
    );
  }

  return { question: trimmed };
};
