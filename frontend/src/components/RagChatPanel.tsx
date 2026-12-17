import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ragApi,
  type RagSource,
  type RagState,
} from "@/lib/api";

export const MAX_RAG_QUESTION_LENGTH = 1000;
const POLL_INTERVAL_MS = 3500;
const MAX_POLL_ATTEMPTS = 45;

export interface RagThemeColors {
  bg: string;
  card: string;
  text: string;
  textMuted: string;
  border: string;
  accent: string;
  accentTint: string;
  btnBg: string;
}

interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources?: RagSource[];
  isError?: boolean;
}

interface RagChatPanelProps {
  documentId: string;
  themeColors: RagThemeColors;
  onJumpToPage: (pageNumber: number) => void;
  isActiveTab: boolean;
}

function formatChatErrorMessage(err: unknown): {
  message: string;
  status?: number;
} {
  const axiosErr = err as {
    code?: string;
    message?: string;
    response?: { status?: number; data?: { message?: string } };
  };

  const status = axiosErr?.response?.status;
  const serverMessage = axiosErr?.response?.data?.message;

  if (status === 429) {
    return {
      status,
      message:
        serverMessage ||
        "Too many questions right now. Please wait a minute before asking again.",
    };
  }

  if (status === 409) {
    return {
      status,
      message:
        serverMessage ||
        "This document is not ready for chat yet. Check indexing status or click Re-index.",
    };
  }

  if (!axiosErr?.response || axiosErr?.code === "ERR_NETWORK") {
    return {
      message:
        "Network error. Please check your internet connection and try again.",
    };
  }

  const fallbackMessage =
    status && status >= 500
      ? `Upstream AI or database request failed (HTTP ${status}). Please try again.`
      : "Failed to generate an answer. Please try again.";

  return {
    status,
    message:
      typeof serverMessage === "string" && serverMessage.trim()
        ? serverMessage
        : fallbackMessage,
  };
}

export function RagChatPanel({
  documentId,
  themeColors,
  onJumpToPage,
  isActiveTab,
}: RagChatPanelProps) {
  const isDemo = documentId === "demo";

  const [ragState, setRagState] = useState<RagState | "LOADING">("LOADING");
  const [ragError, setRagError] = useState<string | null>(null);
  const [statusFetchError, setStatusFetchError] = useState<string | null>(null);
  const [reindexing, setReindexing] = useState(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);

  const pollCountRef = useRef(0);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const fetchStatus = useCallback(async () => {
    if (isDemo) return null;
    try {
      const res = await ragApi.getStatus(documentId);
      const data = res.data?.data;
      if (data) {
        setRagState(data.ragState);
        setRagError(data.ragError);
        setStatusFetchError(null);
      }
      return data;
    } catch (err) {
      const parsed = formatChatErrorMessage(err);
      setStatusFetchError(parsed.message);
      return null;
    }
  }, [documentId, isDemo]);

  // Reset session chat and load status when switching documents
  useEffect(() => {
    setMessages([]);
    setQuestion("");
    setSending(false);
    setRagError(null);
    setStatusFetchError(null);
    pollCountRef.current = 0;

    if (isDemo) {
      setRagState("NEEDS_INDEX");
      return;
    }

    setRagState("LOADING");
    void fetchStatus();
  }, [documentId, isDemo, fetchStatus]);

  // Refresh status once when user opens the Chat tab if not already READY
  useEffect(() => {
    if (isActiveTab && !isDemo && ragState !== "READY") {
      void fetchStatus();
    }
  }, [isActiveTab, isDemo, ragState, fetchStatus]);

  // Bounded polling ONLY while INDEXING; stops immediately on READY, FAILED, NEEDS_INDEX, or cap
  useEffect(() => {
    if (isDemo || ragState !== "INDEXING") {
      return;
    }

    const timer = window.setInterval(async () => {
      pollCountRef.current += 1;
      const data = await fetchStatus();
      if (
        !data ||
        data.ragState !== "INDEXING" ||
        pollCountRef.current >= MAX_POLL_ATTEMPTS
      ) {
        window.clearInterval(timer);
        if (
          data?.ragState === "INDEXING" &&
          pollCountRef.current >= MAX_POLL_ATTEMPTS
        ) {
          setStatusFetchError(
            "Indexing is taking longer than expected. Click Refresh or Re-index in a moment."
          );
        }
      }
    }, POLL_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [isDemo, ragState, fetchStatus]);

  // Scroll latest message into view
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  // Focus input when Chat tab becomes active and ready
  useEffect(() => {
    if (isActiveTab && ragState === "READY") {
      inputRef.current?.focus();
    }
  }, [isActiveTab, ragState]);

  const handleReindex = async () => {
    if (isDemo || reindexing) return;
    setReindexing(true);
    setStatusFetchError(null);
    setRagError(null);
    pollCountRef.current = 0;

    try {
      await ragApi.reindex(documentId);
      setRagState("INDEXING");
    } catch (err) {
      const parsed = formatChatErrorMessage(err);
      setStatusFetchError(parsed.message);
    } finally {
      setReindexing(false);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || sending || ragState !== "READY" || isDemo) return;
    if (trimmed.length > MAX_RAG_QUESTION_LENGTH) return;

    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: trimmed,
    };

    setMessages((prev) => [...prev, userMsg]);
    setQuestion("");
    setSending(true);

    try {
      const res = await ragApi.chat(documentId, trimmed);
      const data = res.data?.data;
      const assistantMsg: ChatMessage = {
        id: `assistant-${Date.now()}`,
        role: "assistant",
        content: data?.answer || "No response received.",
        sources: Array.isArray(data?.sources) ? data.sources : [],
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      const parsed = formatChatErrorMessage(err);
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: parsed.message,
          isError: true,
        },
      ]);
      if (parsed.status === 409) {
        void fetchStatus();
      }
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  if (isDemo) {
    return (
      <div
        style={{
          flex: 1,
          padding: 20,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          color: themeColors.textMuted,
          gap: 10,
        }}
      >
        <span style={{ fontSize: "1.75rem" }} aria-hidden="true">
          💬
        </span>
        <div style={{ fontWeight: 600, color: themeColors.text, fontSize: "0.9375rem" }}>
          Document Chat Unavailable for Demo
        </div>
        <p style={{ margin: 0, fontSize: "0.8125rem", lineHeight: 1.5 }}>
          Upload a PDF from your dashboard to chat with its pages and jump straight to cited sources.
        </p>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      {/* Status Banner / Non-READY States */}
      {ragState !== "READY" && (
        <div
          role="status"
          aria-live="polite"
          style={{
            flex: 1,
            padding: 18,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            textAlign: "center",
            gap: 12,
          }}
        >
          {(ragState === "LOADING" || ragState === "INDEXING") && (
            <>
              <div
                aria-hidden="true"
                style={{
                  width: 30,
                  height: 30,
                  border: `3px solid ${themeColors.border}`,
                  borderTop: `3px solid ${themeColors.accent}`,
                  borderRadius: "50%",
                  animation: "ragSpin 0.8s linear infinite",
                }}
              />
              <style>{`@keyframes ragSpin { to { transform: rotate(360deg); } }`}</style>
              <div style={{ fontSize: "0.9375rem", fontWeight: 600, color: themeColors.text }}>
                {ragState === "LOADING" ? "Checking chat status..." : "Indexing document..."}
              </div>
              <p
                style={{
                  margin: 0,
                  fontSize: "0.8125rem",
                  color: themeColors.textMuted,
                  lineHeight: 1.5,
                  maxWidth: 280,
                }}
              >
                {ragState === "INDEXING"
                  ? "Splitting pages and generating search embeddings in the background. You can keep reading while this finishes."
                  : "Checking whether this PDF is indexed for Q&A."}
              </p>
            </>
          )}

          {ragState === "NEEDS_INDEX" && (
            <div
              style={{
                width: "100%",
                padding: 16,
                background: themeColors.card,
                border: `1px solid ${themeColors.border}`,
                borderRadius: 10,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
              }}
            >
              <div style={{ fontSize: "0.9375rem", fontWeight: 600, color: themeColors.text }}>
                This document is not indexed yet
              </div>
              <p
                style={{
                  margin: 0,
                  fontSize: "0.8125rem",
                  color: themeColors.textMuted,
                  lineHeight: 1.5,
                }}
              >
                Index this PDF once to ask questions across all pages with clickable page citations.
              </p>
              <button
                type="button"
                onClick={handleReindex}
                disabled={reindexing}
                aria-label="Re-index document for chat"
                style={{
                  background: themeColors.accent,
                  color: "#fff",
                  border: "none",
                  borderRadius: 8,
                  padding: "8px 16px",
                  fontSize: "0.8125rem",
                  fontWeight: 600,
                  cursor: reindexing ? "not-allowed" : "pointer",
                  opacity: reindexing ? 0.65 : 1,
                }}
              >
                {reindexing ? "Starting..." : "Re-index Document"}
              </button>
            </div>
          )}

          {ragState === "FAILED" && (
            <div
              style={{
                width: "100%",
                padding: 16,
                background: "rgba(239, 68, 68, 0.08)",
                border: "1px solid rgba(239, 68, 68, 0.35)",
                borderRadius: 10,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
              }}
            >
              <div style={{ fontSize: "0.9375rem", fontWeight: 600, color: "#dc2626" }}>
                Document indexing failed
              </div>
              <p
                style={{
                  margin: 0,
                  fontSize: "0.8125rem",
                  color: themeColors.text,
                  lineHeight: 1.45,
                  wordBreak: "break-word",
                }}
              >
                {ragError || "Could not index this PDF for chat."}
              </p>
              <button
                type="button"
                onClick={handleReindex}
                disabled={reindexing}
                aria-label="Re-index document after failure"
                style={{
                  background: themeColors.accent,
                  color: "#fff",
                  border: "none",
                  borderRadius: 8,
                  padding: "8px 16px",
                  fontSize: "0.8125rem",
                  fontWeight: 600,
                  cursor: reindexing ? "not-allowed" : "pointer",
                  opacity: reindexing ? 0.65 : 1,
                }}
              >
                {reindexing ? "Starting..." : "Re-index Document"}
              </button>
            </div>
          )}

          {statusFetchError && (
            <div
              role="alert"
              style={{
                width: "100%",
                padding: "10px 12px",
                background: "rgba(239, 68, 68, 0.08)",
                border: "1px solid rgba(239, 68, 68, 0.3)",
                borderRadius: 8,
                fontSize: "0.75rem",
                color: themeColors.text,
                display: "flex",
                flexDirection: "column",
                gap: 6,
              }}
            >
              <span>{statusFetchError}</span>
              <button
                type="button"
                onClick={() => void fetchStatus()}
                style={{
                  alignSelf: "center",
                  background: themeColors.btnBg,
                  color: themeColors.text,
                  border: `1px solid ${themeColors.border}`,
                  borderRadius: 6,
                  padding: "4px 10px",
                  fontSize: "0.75rem",
                  cursor: "pointer",
                }}
              >
                Retry status check
              </button>
            </div>
          )}
        </div>
      )}

      {/* READY State: Chat Thread + Input */}
      {ragState === "READY" && (
        <>
          <div
            role="log"
            aria-label="PDF chat conversation"
            aria-live="polite"
            style={{
              flex: 1,
              overflowY: "auto",
              overflowX: "hidden",
              padding: 14,
              display: "flex",
              flexDirection: "column",
              gap: 12,
            }}
          >
            {messages.length === 0 && (
              <div
                style={{
                  margin: "auto 0",
                  padding: "24px 12px",
                  textAlign: "center",
                  color: themeColors.textMuted,
                }}
              >
                <div style={{ fontSize: "1.75rem", marginBottom: 8 }} aria-hidden="true">
                  💬
                </div>
                <div
                  style={{
                    fontSize: "0.9375rem",
                    fontWeight: 600,
                    color: themeColors.text,
                    marginBottom: 6,
                  }}
                >
                  Chat with this PDF
                </div>
                <p style={{ margin: 0, fontSize: "0.8125rem", lineHeight: 1.5 }}>
                  Ask any question about this document. Answers use only the document content and include clickable page links.
                </p>
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                style={{
                  display: "flex",
                  flexDirection: "column",
                  alignItems: msg.role === "user" ? "flex-end" : "flex-start",
                  gap: 6,
                }}
              >
                <div
                  style={{
                    maxWidth: "92%",
                    padding: "10px 12px",
                    borderRadius: 10,
                    background:
                      msg.role === "user"
                        ? themeColors.accent
                        : msg.isError
                          ? "rgba(239, 68, 68, 0.09)"
                          : themeColors.card,
                    color: msg.role === "user" ? "#fff" : themeColors.text,
                    border:
                      msg.role === "user"
                        ? "none"
                        : msg.isError
                          ? "1px solid rgba(239, 68, 68, 0.35)"
                          : `1px solid ${themeColors.border}`,
                    fontSize: "0.8125rem",
                    lineHeight: 1.55,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    overflowWrap: "anywhere",
                  }}
                >
                  {msg.isError && (
                    <span
                      style={{
                        display: "block",
                        fontWeight: 700,
                        color: "#dc2626",
                        marginBottom: 4,
                        fontSize: "0.75rem",
                      }}
                    >
                      Error
                    </span>
                  )}
                  {msg.content}
                </div>

                {/* Source Pills */}
                {msg.role === "assistant" &&
                  msg.sources &&
                  msg.sources.length > 0 && (
                    <div
                      aria-label="Answer sources"
                      style={{
                        width: "100%",
                        display: "flex",
                        flexDirection: "column",
                        gap: 6,
                      }}
                    >
                      <span
                        style={{
                          fontSize: "0.6875rem",
                          fontWeight: 700,
                          textTransform: "uppercase",
                          letterSpacing: "0.4px",
                          color: themeColors.textMuted,
                        }}
                      >
                        Sources
                      </span>
                      <div
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          gap: 6,
                        }}
                      >
                        {msg.sources.map((src) => (
                          <div
                            key={`${msg.id}-${src.chunkIndex}`}
                            style={{
                              background: themeColors.card,
                              border: `1px solid ${themeColors.border}`,
                              borderRadius: 8,
                              padding: "7px 9px",
                              display: "flex",
                              flexDirection: "column",
                              alignItems: "flex-start",
                              gap: 4,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => onJumpToPage(src.pageNumber)}
                              aria-label={`Jump to page ${src.pageNumber}`}
                              style={{
                                background: themeColors.accentTint,
                                color: themeColors.accent,
                                border: `1px solid ${themeColors.accent}`,
                                borderRadius: 999,
                                padding: "2px 9px",
                                fontSize: "0.75rem",
                                fontWeight: 700,
                                cursor: "pointer",
                              }}
                            >
                              Page {src.pageNumber}
                            </button>
                            <p
                              style={{
                                margin: 0,
                                fontSize: "0.75rem",
                                lineHeight: 1.4,
                                color: themeColors.textMuted,
                                wordBreak: "break-word",
                              }}
                            >
                              {src.snippet}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
              </div>
            ))}

            {sending && (
              <div
                aria-label="Generating answer"
                style={{
                  alignSelf: "flex-start",
                  padding: "9px 12px",
                  borderRadius: 10,
                  background: themeColors.card,
                  border: `1px solid ${themeColors.border}`,
                  color: themeColors.textMuted,
                  fontSize: "0.8125rem",
                }}
              >
                Searching PDF and thinking...
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Question Form */}
          <form
            onSubmit={(e) => void handleSubmit(e)}
            style={{
              padding: 12,
              borderTop: `1px solid ${themeColors.border}`,
              background: themeColors.card,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <label
              htmlFor="rag-chat-question-input"
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                overflow: "hidden",
                clip: "rect(0, 0, 0, 0)",
                whiteSpace: "nowrap",
              }}
            >
              Ask a question about this PDF
            </label>
            <textarea
              ref={inputRef}
              id="rag-chat-question-input"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={handleKeyDown}
              maxLength={MAX_RAG_QUESTION_LENGTH}
              rows={2}
              placeholder="Ask a question about this PDF..."
              disabled={sending}
              style={{
                width: "100%",
                resize: "none",
                boxSizing: "border-box",
                padding: "8px 10px",
                borderRadius: 8,
                border: `1px solid ${themeColors.border}`,
                background: themeColors.bg,
                color: themeColors.text,
                fontSize: "0.8125rem",
                lineHeight: 1.45,
                fontFamily: "inherit",
              }}
            />
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <span
                aria-live="polite"
                style={{
                  fontSize: "0.75rem",
                  color:
                    question.length >= MAX_RAG_QUESTION_LENGTH
                      ? "#dc2626"
                      : themeColors.textMuted,
                }}
              >
                {question.length} / {MAX_RAG_QUESTION_LENGTH}
              </span>
              <button
                type="submit"
                disabled={sending || !question.trim()}
                aria-label="Send question"
                style={{
                  background: themeColors.accent,
                  color: "#fff",
                  border: "none",
                  borderRadius: 8,
                  padding: "6px 14px",
                  fontSize: "0.8125rem",
                  fontWeight: 600,
                  cursor: sending || !question.trim() ? "not-allowed" : "pointer",
                  opacity: sending || !question.trim() ? 0.55 : 1,
                }}
              >
                {sending ? "Sending..." : "Send"}
              </button>
            </div>
          </form>
        </>
      )}
    </div>
  );
}
