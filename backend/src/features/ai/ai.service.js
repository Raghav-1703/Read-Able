import Groq from "groq-sdk";
import { config } from "../../config/env.js";
import { AppError } from "../../shared/utils/errors.js";

const ACTION_INSTRUCTIONS = {
  EXPLAIN:
    "Explain the provided text clearly, elaborating on its underlying meaning, context, and significance to help the reader comprehend it fully.",
  SUMMARIZE:
    "Provide a concise, well-structured summary capturing the core arguments, essential points, and main takeaways of the provided text.",
  DEFINE:
    "Identify and clearly define the key terms, technical concepts, or specialized vocabulary present in the provided text.",
};

const LEVEL_INSTRUCTIONS = {
  SIMPLE:
    "Audience & Style: Beginner / general reader. Use plain, everyday language and short sentences. Break down ideas with real-world analogies and concrete examples. Avoid all jargon; if a term is unavoidable, define it immediately in simple words. The goal is that a curious teenager could read this and fully understand it.",
  TECHNICAL:
    "Audience & Style: Advanced practitioner or domain specialist. Use precise technical terminology without softening. Provide rigorous reasoning, relevant edge cases, formal definitions where appropriate, and technical depth that a professional in the field would expect. Avoid over-simplifying.",
};

/**
 * Builds system prompt based on selected action and level.
 *
 * @param {string} action
 * @param {string} level
 * @returns {string}
 */
export const buildSystemPrompt = (action, level) => {
  const actionInstruction = ACTION_INSTRUCTIONS[action] || ACTION_INSTRUCTIONS.EXPLAIN;
  const levelInstruction = LEVEL_INSTRUCTIONS[level] || LEVEL_INSTRUCTIONS.SIMPLE;

  return [
    "You are ReadAble's AI Reading Assistant, designed to help readers understand, learn from, and engage with documents.",
    "",
    `TASK: ${actionInstruction}`,
    "",
    `DIFFICULTY LEVEL: ${levelInstruction}`,
    "",
    "GUIDELINES:",
    "- Focus directly on answering the reader's request accurately and thoroughly based on the passage provided.",
    "- Do not include conversational filler (e.g. 'Sure, here is an explanation' or 'As an AI model...').",
    "- Format the output cleanly with clear paragraphs or bullet points where appropriate.",
  ].join("\n");
};

/**
 * Builds user prompt containing the selected passage.
 *
 * @param {string} action
 * @param {string} level
 * @param {string} text
 * @returns {string}
 */
export const buildUserPrompt = (action, level, text) => {
  return [
    `Please ${action.toLowerCase()} the following passage at a ${level.toLowerCase()} level:`,
    "",
    "--- BEGIN PASSAGE ---",
    text,
    "--- END PASSAGE ---",
  ].join("\n");
};

const DEFAULT_GROQ_TIMEOUT_MS = 25_000;
const DEFAULT_GROQ_MAX_RETRIES = 1;
const DEFAULT_GROQ_RETRY_DELAY_MS = 800;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const isRetryableGroqError = (err) => {
  const status = err?.status || err?.statusCode;
  if (status === 429 || (status >= 500 && status < 600)) {
    return true;
  }
  const msg = String(err?.message || "");
  return (
    err?.name === "AbortError" ||
    err?.name === "APIConnectionTimeoutError" ||
    err?.name === "APIConnectionError" ||
    err?.code === "ETIMEDOUT" ||
    err?.code === "ECONNRESET" ||
    /timed? ?out|timeout|rate limit|connection/i.test(msg)
  );
};

/**
 * Instantiates the Groq client.
 *
 * @param {number} [timeoutMs]
 * @returns {Groq}
 */
export const getGroqClient = (timeoutMs = DEFAULT_GROQ_TIMEOUT_MS) => {
  if (!config.groqApiKey) {
    throw new AppError(
      "AI Assistant is not configured on the server (missing GROQ_API_KEY)",
      503
    );
  }

  return new Groq({ apiKey: config.groqApiKey, timeout: timeoutMs });
};

/**
 * Executes a Groq chat completion with shared timeout, retry, and error mapping across AI features.
 *
 * @param {Object} params
 * @param {string} params.systemPrompt
 * @param {string} params.userPrompt
 * @param {number} [params.temperature]
 * @param {number} [params.maxTokens]
 * @param {string} [params.model]
 * @param {Groq} [params.client]
 * @param {number} [params.timeoutMs]
 * @param {number} [params.maxRetries]
 * @param {number} [params.baseDelayMs]
 * @param {(ms: number) => Promise<void>} [params.sleepFn]
 * @returns {Promise<{ answer: string, model: string }>}
 */
export const createGroqCompletion = async ({
  systemPrompt,
  userPrompt,
  temperature = 0.3,
  maxTokens = 1024,
  model = config.groqModel || "openai/gpt-oss-120b",
  client,
  timeoutMs = DEFAULT_GROQ_TIMEOUT_MS,
  maxRetries = DEFAULT_GROQ_MAX_RETRIES,
  baseDelayMs = DEFAULT_GROQ_RETRY_DELAY_MS,
  sleepFn = defaultSleep,
}) => {
  const groq = client || getGroqClient(timeoutMs);
  const attemptsAllowed = Math.max(0, maxRetries);

  for (let attempt = 0; attempt <= attemptsAllowed; attempt += 1) {
    let timeoutId;
    try {
      const requestPromise = groq.chat.completions.create({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature,
        max_tokens: maxTokens,
      });

      const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
          const timeoutErr = new Error(`Groq request timed out after ${timeoutMs}ms`);
          timeoutErr.name = "APIConnectionTimeoutError";
          timeoutErr.status = 504;
          reject(timeoutErr);
        }, timeoutMs);
      });

      const completion = await Promise.race([requestPromise, timeoutPromise]);
      clearTimeout(timeoutId);

      const answer = completion.choices?.[0]?.message?.content?.trim() || "";

      if (!answer) {
        const emptyErr = new AppError("AI provider returned an empty response", 502);
        emptyErr.upstreamStatus = 502;
        throw emptyErr;
      }

      return { answer, model };
    } catch (err) {
      clearTimeout(timeoutId);

      if (err instanceof AppError) {
        throw err;
      }

      if (attempt < attemptsAllowed && isRetryableGroqError(err)) {
        const backoffMs = baseDelayMs * Math.pow(2, attempt);
        await sleepFn(backoffMs);
        continue;
      }

      const status = err.status || err.statusCode;
      const message = err.message || "Unknown provider error";
      const isTimeout =
        status === 504 ||
        err?.name === "APIConnectionTimeoutError" ||
        err?.name === "AbortError" ||
        /timed? ?out|timeout/i.test(message);

      if (isTimeout) {
        const appErr = new AppError(
          "Groq AI request timed out. Please try again.",
          503
        );
        appErr.upstreamStatus = 504;
        throw appErr;
      }

      if (status === 429) {
        const appErr = new AppError(
          "Groq API rate limit exceeded. Please wait a moment before trying again.",
          429
        );
        appErr.upstreamStatus = 429;
        throw appErr;
      }

      if (status === 401 || status === 403) {
        const appErr = new AppError(
          "AI provider authentication failed. Please verify the server configuration.",
          503
        );
        appErr.upstreamStatus = status;
        throw appErr;
      }

      if (status === 400) {
        const appErr = new AppError(`Invalid request sent to AI provider: ${message}`, 400);
        appErr.upstreamStatus = 400;
        throw appErr;
      }

      if (status >= 500 && status < 600) {
        const appErr = new AppError(
          "AI provider service is currently unavailable. Please try again later.",
          503
        );
        appErr.upstreamStatus = status;
        throw appErr;
      }

      const appErr = new AppError(`AI Assistant query failed: ${message}`, 502);
      appErr.upstreamStatus = status || 502;
      throw appErr;
    }
  }

  throw new AppError("AI provider failed after retries", 502);
};

/**
 * Processes an AI query on a document passage using Groq.
 *
 * @param {Object} params
 * @param {string} params.action - EXPLAIN | SUMMARIZE | DEFINE
 * @param {string} params.level - SIMPLE | TECHNICAL
 * @param {string} params.text - Passage text
 * @param {Object} [options]
 * @param {Groq} [options.client] - Optional client override for testing
 * @returns {Promise<{ answer: string, action: string, level: string, model: string }>}
 */
export const processAiQuery = async (
  { action, level, text },
  options = {}
) => {
  const systemPrompt = buildSystemPrompt(action, level);
  const userPrompt = buildUserPrompt(action, level, text);

  const { answer, model } = await createGroqCompletion({
    systemPrompt,
    userPrompt,
    temperature: 0.3,
    maxTokens: 1024,
    client: options.client,
  });

  return {
    answer,
    action,
    level,
    model,
  };
};

const aiService = {
  buildSystemPrompt,
  buildUserPrompt,
  getGroqClient,
  processAiQuery,
};

export default aiService;
