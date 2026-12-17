// Zero-dependency in-memory rate limiter middleware for protecting expensive AI/RAG endpoints
import { AppError } from "../utils/errors.js";

/**
 * Creates a sliding-window rate limiter middleware.
 * Keyed by authenticated userId when present, otherwise client IP.
 *
 * @param {Object} [options]
 * @param {number} [options.windowMs] - Window size in milliseconds (default 60_000 = 1 minute)
 * @param {number} [options.maxRequests] - Max requests allowed per key within window (default 15)
 * @param {string} [options.message]
 */
export const createRateLimiter = ({
  windowMs = 60_000,
  maxRequests = 15,
  message = "Too many requests. Please wait a moment before trying again.",
} = {}) => {
  const hits = new Map();

  return (req, res, next) => {
    const key = req.user?.id ? `user:${req.user.id}` : `ip:${req.ip || "unknown"}`;
    const now = Date.now();
    const cutoff = now - windowMs;

    const existing = hits.get(key) || [];
    const recent = existing.filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      hits.set(key, recent);
      return next(new AppError(message, 429));
    }

    recent.push(now);
    hits.set(key, recent);

    // Prevent unbounded growth on long-running processes
    if (hits.size > 5000) {
      for (const [k, timestamps] of hits.entries()) {
        const active = timestamps.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          hits.delete(k);
        } else {
          hits.set(k, active);
        }
      }
    }

    return next();
  };
};
