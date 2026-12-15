// Middleware to verify JWT tokens and protect routes that require authentication
import jwt from "jsonwebtoken";
import { config } from "../../config/env.js";
import { UnauthorizedError } from "../utils/errors.js";

export const authenticate = (req, res, next) => {
  const authHeader = req.headers.authorization;

  if (!authHeader || typeof authHeader !== "string") {
    return next(new UnauthorizedError("No token provided"));
  }

  const match = authHeader.trim().match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : "";

  if (!token) {
    return next(new UnauthorizedError("No token provided"));
  }

  try {
    const decoded = jwt.verify(token, config.jwtSecret);
    req.user = decoded; // { id }
    next();
  } catch (err) {
    return next(new UnauthorizedError("Invalid or expired token"));
  }
};
