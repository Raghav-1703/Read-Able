// Creates and configures the Express application with middleware, routes, and error handling
import express from "express";
import cors from "cors";
import "dotenv/config";
import { config } from "./config/env.js";
import routes from "./routes/index.js";
import { errorMiddleware } from "./shared/middleware/error.middleware.js";

const app = express();

// Trust Render / reverse-proxy headers (X-Forwarded-*)
app.set("trust proxy", 1);

// CORS — allow local dev and configured production frontend origins
const allowedOrigins = [
  "http://localhost:5173",
  "http://localhost:3000",
  ...(config.corsOrigin
    ? config.corsOrigin
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter(Boolean)
    : []),
];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/+$/, "");
      if (allowedOrigins.includes(normalized)) {
        return callback(null, true);
      }
      return callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  })
);

app.use(express.json());

// Health check
app.get("/api/health", (req, res) => res.json({ status: "ok" }));

// All API routes
app.use("/api", routes);

// Global error handler
app.use(errorMiddleware);

export default app;
