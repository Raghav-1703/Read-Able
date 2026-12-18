# ReadAble

**An AI- and RAG-powered, accessibility-first PDF reading and study workspace.**

Long technical papers, dense layouts, and unfamiliar terminology create high visual and cognitive friction. **ReadAble** transforms passive PDF reading into an accessible, interactive study experience by combining **Retrieval-Augmented Generation (RAG) document chat with clickable page citations**, **context-aware AI passage explanations**, **dyslexia-friendly typography and browser text-to-speech**, **distraction-free focus mode**, and **persistent reading analytics** inside a single full-stack web application.

## Why ReadAble?

- **RAG-Grounded Comprehension over Generic AI:** Ask questions across an entire PDF using Retrieval-Augmented Generation (RAG) backed by Gemini embeddings and `pgvector` semantic search with page-level citations, or highlight any passage for tailored `Explain`, `Summarize`, and `Define` responses in `Simple` or `Technical` mode.
- **Built for Visual & Cognitive Accessibility:** Switch seamlessly between rendered PDF pages and a customizable text reader with `OpenDyslexic`/`Lexend` fonts, adjustable spacing, high-contrast/cream/dark themes, and chunked browser read-aloud (`window.speechSynthesis`).
- **Focused, Measurable Study Sessions:** Stay engaged with a minimalist Focus Mode (with an optional Pomodoro timer), automatic resume-reading progress, color-coded highlights, page-linked notes, and timezone-aware daily goals and streaks.
- **Production-Grade Architecture:** Enforces strict per-user document isolation, JWT-authenticated PDF streaming (`Cache-Control: private, no-store`), hybrid local/private-Blob storage, and PostgreSQL persistence across restarts.

## Live Demo

- **Live Application:** [https://read-able-plum.vercel.app/](https://read-able-plum.vercel.app/)
- **Backend Health Check:** [https://readable-backend-6qtx.onrender.com/api/health](https://readable-backend-6qtx.onrender.com/api/health)
- **Repository:** [https://github.com/Raghav-1703/Read-Able](https://github.com/Raghav-1703/Read-Able)

The production setup runs the React frontend on **Vercel**, the Express API on **Render**, and PostgreSQL on **Neon**.

---

## Features

### Document Management & Secure PDF Pipeline
- **Validated PDF Upload & Deduplication:** Upload `.pdf` files (10 MB default, configurable via `MAX_UPLOAD_MB`) with server-side `%PDF-` header validation and SHA-256 content hashing to prevent duplicate storage.
- **Personal Document Library:** Organize, search, rename, and remove uploaded PDFs with strict per-user data isolation.
- **Authenticated PDF Streaming:** Streams raw PDF bytes exclusively through JWT-protected backend routes (`/api/documents/:id/stream`) with ownership checks and `Cache-Control: private, no-store` headers.
- **Background Text Extraction:** Extracts and normalizes text page-by-page (`pdfjs-dist`) into clean paragraphs and caches structured content in PostgreSQL.

### Interactive Reader, AI & Study Tools
- **Dual-Mode Reader:** Toggle smoothly between the rendered PDF canvas (`react-pdf`) and a distraction-free, customizable text view.
- **Automatic Resume Reading & Bookmarks:** Tracks both current and furthest pages read so every document reopens exactly where you left off, alongside recent history and bookmarks.
- **Inline Highlights & Page-Linked Notes:** Annotate pages with color-coded highlights and maintain page-anchored notes with debounced autosave inside a horizontally resizable sidebar.
- **Distraction-Free Focus Mode:** Strips away surrounding navigation during deep reading sessions and includes an optional Pomodoro timer (`25` min focus / `5` min break) with pause, resume, and reset controls.
- **Context-Aware AI Assistant:** Select any passage to trigger Groq-powered `EXPLAIN`, `SUMMARIZE`, or `DEFINE` queries tailored to either a `SIMPLE` or `TECHNICAL` reading level.
- **Retrieval-Augmented PDF Chat (RAG):** Ask natural-language questions across multi-page documents; embeds queries with Gemini, retrieves top semantic chunks via `pgvector` cosine search, generates RAG-grounded answers strictly from document context with Groq, and provides clickable `Page X` source pills that jump straight to the referenced page.

### Accessibility, Personalization & Progress Analytics
- **Dyslexia-Friendly Typography & Themes:** Choose between `OpenDyslexic`, `Lexend`, `Inter`, and system fonts; fine-tune text size, zoom, line spacing, high-contrast/cream palettes, and reduced-motion preferences.
- **Synchronized Light & Dark Mode:** Toggle themes directly from the Dashboard or Settings page with instant UI synchronization and user preference persistence.
- **Chunked Read Aloud (Text-to-Speech):** Built-in browser speech synthesis (`window.speechSynthesis`) supporting voice selection, speed and pitch tuning, ordered playback across long pages, and optional auto-read.
- **Instant Global Search & Goal Tracking:** Locate documents quickly via case-insensitive global search (`Ctrl + K`), set daily reading goals, and monitor consecutive-day streaks and weekly completion with idle-aware time logging.
- **Complete Account & Data Controls:** Register and sign in using email or phone, manage profile credentials, export personal reading data as JSON, clear reading history, or permanently delete accounts.

---

## Screenshots

Application screenshots are not yet committed to the repository. Screenshots of the dashboard, PDF reader, and accessibility settings can be added under a `docs/screenshots/` directory and linked here.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite 8, TanStack Router (`@tanstack/react-router`, `@tanstack/router-plugin`), Tailwind CSS v4, Axios, Lucide React, `react-pdf`, `oxlint` |
| **Backend** | Node.js (ESM), Express 5, Multer (in-memory upload), `cors`, `dotenv` |
| **Database & ORM** | PostgreSQL + `pgvector` (Neon in production; Neon dev branch or `pgvector` Docker image locally), Prisma (`@prisma/client`, `prisma`) |
| **Authentication** | JSON Web Tokens (`jsonwebtoken`), `bcryptjs` |
| **PDF & Storage** | `pdfjs-dist` (extraction & rendering), Node `crypto` (SHA-256), `LocalStorageProvider` (`backend/uploads/documents/` in dev), Private Vercel Blob (`@vercel/blob` in production) |
| **AI & Embeddings** | Groq SDK (`groq-sdk`, answer generation & passage explanations), Google Gemini API (`gemini-embedding-001`, 768-dim embeddings with `pgvector`; pluggable HF fallback) |
| **Deployment** | Vercel (frontend & private Blob storage), Render (backend API), Neon (PostgreSQL + `pgvector`) |

---

## Application Architecture

```mermaid
flowchart LR
    User["Browser (React + Vite + TanStack Router)"] -->|HTTPS + JWT Bearer| API["Express 5 API (Render)"]
    User -->|PDF.js + Web Speech API| User
    API -->|Prisma ORM + pgvector| DB["PostgreSQL (Neon / pgvector)"]
    API -->|Local Dev| Disk["Local Disk (backend/uploads/)"]
    API -->|Production| Blob["Private Vercel Blob (@vercel/blob)"]
    API -->|Embeddings| Gemini["Google Gemini (gemini-embedding-001)"]
    API -->|Answers & Explain| Groq["Groq API"]
```

1. **Client (`frontend/`):** Authenticates users via `/api/auth/*`, stores the JWT in `localStorage` (`readable_token`), and attaches `Authorization: Bearer <token>` to Axios requests and PDF.js `fetch` streaming requests. Extracted text views, highlights, notes, AI chat, TTS playback, and reader preferences are managed in the browser and synced with the backend.
2. **Server (`backend/`):** Verifies JWTs via `authenticate` middleware, accepts in-memory PDF uploads with Multer (bounded by `MAX_UPLOAD_MB`), saves PDFs through `storageService` (local disk in development, private Vercel Blob in production), stores `fileUrl`, extracted pages, `pgvector` chunks (`DocumentChunk`), and reading streak/goal statistics (`UserReadingGoal` & `DailyReadingActivity`) in PostgreSQL via Prisma, extracts page text and RAG embeddings asynchronously in the background, and forwards passage explain and RAG chat queries to Groq.

### Storage & Protected Streaming
- **Hybrid Storage (`STORAGE_PROVIDER`):** Uses `LocalStorageProvider` (`backend/uploads/documents/`, auto-created and gitignored) when `STORAGE_PROVIDER=local` or when unset outside production, and `VercelBlobStorageProvider` (`@vercel/blob`, `access: "private"`) when `STORAGE_PROVIDER=blob` or `NODE_ENV=production`.
- **Protected `/api/documents/:id/stream` Flow:** Every stream request passes through JWT `authenticate` middleware, verifies that the document belongs to `req.user.id` (`documentService.getDocumentById`), checks file existence in the active storage provider, and pipes the PDF bytes back with `Cache-Control: private, no-store` and `X-Content-Type-Options: nosniff` so private Blob URLs are never exposed directly to the browser.

### RAG Architecture (Chat with PDF)
- **Indexing Flow:** After PDF upload and page-by-page text extraction (`DocumentPage`), background indexing splits each page into ~300–350 token (~1,350 character) chunks with ~50 tokens (~200 characters) overlap without crossing page boundaries. Chunks are embedded in small batches with rate-limit backoff and L2-normalized before being stored in PostgreSQL `DocumentChunk` (`vector(768)` with an HNSW cosine index). Upload and extraction still succeed if embedding fails.
- **Indexing States:** `Document.ragStatus` (`PENDING` / `READY` / `FAILED`) and computed `ragState` tell the reader UI the exact state:
  - `INDEXING`: Background extraction or embedding is currently running (UI polls status until completion).
  - `NEEDS_INDEX`: Existing/legacy document that has not been indexed yet (shows a **Re-index Document** button instead of spinning forever).
  - `READY`: Vector chunks are stored and chat is enabled.
  - `FAILED`: Indexing failed (`ragError` holds the reason; user can retry via **Re-index Document**).
- **Retrieval & Grounded Chat Flow:** `POST /api/documents/:id/chat` verifies JWT + document ownership, enforces a `1000`-character question limit and per-user rate limit (`15` req/min), embeds the question using the same model (`RETRIEVAL_QUERY`), runs a top-5 `pgvector` cosine similarity search filtered strictly by **both `documentId` and `userId`**, and sends those passages to Groq with a strict context-only prompt (`"I could not find this in the document."` fallback). Answers include clickable `Page X` citations that jump straight to that page in the PDF viewer.
- **Embedding Providers & `768` Dimension:** Uses `EMBEDDING_PROVIDER="gemini"` (`gemini-embedding-001` with `outputDimensionality = 768`, `RETRIEVAL_DOCUMENT` for chunks, `RETRIEVAL_QUERY` for questions, and L2 normalization in code) or `"huggingface"` behind a pluggable provider interface. Free-tier rate limits are respected via small batches, short inter-batch delays, and exponential backoff retries.
- **Re-indexing Rule:** Vectors from different embedding models or dimensions cannot be compared. Whenever you change `EMBEDDING_PROVIDER` or the embedding model, existing documents must be re-indexed (`POST /api/documents/:id/rag/reindex` via the **Re-index Document** button, or `node scripts/reindex-rag.js` inside `backend/`) — both delete a document's old chunks before creating new ones.

---

## Project Structure

```text
Read-Able/
├── backend/
│   ├── prisma/
│   │   ├── migrations/              # Existing Prisma database migrations
│   │   └── schema.prisma            # PostgreSQL schema (User, Document, DocumentPage, DocumentChunk, UserReadingGoal, DailyReadingActivity, ReadingProgress, Note, Highlight)
│   ├── scripts/
│   │   ├── import-reading-stats.js  # One-time idempotent import from local JSON files to PostgreSQL
│   │   └── reindex-rag.js           # CLI helper to clear old chunks & re-index documents for RAG
│   ├── src/
│   │   ├── config/                  # Environment validation and Prisma client setup
│   │   ├── features/
│   │   │   ├── ai/                  # Groq AI explanation, summary, and definition endpoints
│   │   │   ├── auth/                # Registration, login, and current-user endpoints
│   │   │   ├── documents/           # Upload, CRUD, PDF streaming, and text extraction pipeline
│   │   │   ├── rag/                 # Chunker, pluggable embeddings (Gemini/HF), vector search & chat
│   │   │   ├── reading/             # Progress, bookmarks, notes, highlights, and reading streak stats
│   │   │   └── users/               # Profile, password change, and account deletion
│   │   ├── routes/                  # Root /api router mounting feature routes
│   │   ├── shared/
│   │   │   ├── middleware/          # JWT authentication, Multer upload, and error handling
│   │   │   ├── storage/             # LocalStorageProvider & VercelBlobStorageProvider facade
│   │   │   └── utils/               # Custom errors and response helpers
│   │   ├── app.js                   # Express app, CORS, health route, and middleware
│   │   └── server.js                # Database connection and HTTP server entry point
│   ├── tests/                       # Node built-in test runner suites (node:test)
│   ├── .env.example
│   ├── nodemon.json                 # Watches only src/ so uploads/ or runtime writes never restart dev server
│   └── package.json
├── frontend/
│   ├── public/                      # Static icons
│   ├── src/
│   │   ├── assets/                  # Logos and static assets
│   │   ├── components/              # Dashboard, PDFReader, RagChatPanel, SettingsPage, Navbar, Footer, Preferences
│   │   ├── lib/                     # Axios API client, settings/TTS helpers, reading session hook
│   │   ├── routes/                  # TanStack file-based routes
│   │   ├── main.tsx                 # Router initialization and app mount
│   │   └── index.css                # Global and theme styles
│   ├── .env.example
│   ├── package.json
│   ├── vercel.json                  # SPA rewrite rules for Vercel
│   └── vite.config.ts               # Vite, Tailwind, and TanStack Router plugin config
├── scripts/
│   └── generate-demo-pdf.mjs        # Helper script to generate a sample demo PDF
├── docker-compose.yml               # Local PostgreSQL service on port 5433 (use pgvector image or Neon dev branch for RAG)
├── LICENSE                          # MIT License
└── README.md
```

---

## Getting Started / Local Setup

### Prerequisites
- **Node.js:** `>= 20.19`
- **npm**
- **PostgreSQL with `pgvector`:** `pgvector` is required locally for RAG vector migrations (`CREATE EXTENSION IF NOT EXISTS vector;`). Use either a **Neon development branch** (recommended, `pgvector` pre-installed) or a local Docker container running `pgvector/pgvector:pg16` (the default `docker-compose.yml` uses vanilla `postgres:16`, which does not bundle `pgvector`).

### 1. Clone the repository
```bash
git clone https://github.com/Raghav-1703/Read-Able.git
cd Read-Able
```

### 2. Install dependencies
```bash
cd backend
npm install

cd ../frontend
npm install
```

### 3. Configure environment variables
Copy the backend example file and configure at least `DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET` (>= 32 characters), and `STORAGE_PROVIDER="local"` (leave `MAX_UPLOAD_MB` empty locally so it uses the `10` MB default):

```bash
cd ../backend
cp .env.example .env
```

On Windows PowerShell:
```powershell
Copy-Item .env.example .env
```

*(Optional for local dev)* In `frontend/`, Vite automatically proxies `/api` requests to `http://localhost:3001`, so `frontend/.env` is not needed locally unless overriding the backend URL.

### 4. Set up the database with `pgvector` and apply Prisma migrations
Point `DATABASE_URL` (pooled) and `DIRECT_URL` (direct) in `backend/.env` to either a **Neon dev branch** or a local PostgreSQL instance with `pgvector` installed (if using `docker-compose.yml`, switch its image to `pgvector/pgvector:pg16` before `docker compose up -d`).

Then generate the Prisma Client and apply existing migrations from `backend/`:

```bash
cd backend
npx prisma generate
npx prisma migrate deploy
```

### 5. Run the application
Start the backend server (from `backend/`; configured via `backend/nodemon.json` to watch only `src/` and ignore `data/**`, `uploads/**`, and `node_modules/**`):
```bash
npm run dev
```

Start the frontend development server in a second terminal (from `frontend/`):
```bash
npm run dev
```

The frontend runs on `http://localhost:5173` and the backend API runs on `http://localhost:3001`.

### Useful Scripts
- **Backend tests:** `npm test` (inside `backend/`, uses `node --test tests/*.test.js`; integration suites require an active PostgreSQL connection)
- **Frontend build:** `npm run build` (inside `frontend/`, runs route generation, `tsc -b`, and `vite build`)
- **Frontend lint:** `npm run lint` (inside `frontend/`, runs `oxlint`)

---

## Environment Variables

Do not commit `.env` files or real credentials. Create local `.env` files from the provided `.env.example` templates.

### Backend (`backend/.env` — Local vs Render)

| Variable | Local Development | Render (Production) | Description |
| :--- | :--- | :--- | :--- |
| `NODE_ENV` | `development` | `production` | Runtime environment (`production` defaults storage to `blob`) |
| `STORAGE_PROVIDER` | `local` | `blob` (or unset) | Storage backend (`local` -> `backend/uploads/documents/`, `blob` -> private Vercel Blob) |
| `BLOB_READ_WRITE_TOKEN` | Not required | Required (`vercel_blob_rw_...`) | Private Vercel Blob store token (validated at startup when provider is `blob`) |
| `MAX_UPLOAD_MB` | Leave empty (`10` MB default) | Optional positive number (e.g. `10`) | Maximum PDF upload size in MB; invalid values fail startup |
| `JWT_SECRET` | Random string (>= 32 chars) | Fixed random secret (>= 32 chars) | Signing secret for JWTs; keep fixed in Render so logins survive restarts |
| `DATABASE_URL` | `postgresql://readable:YOUR_PASSWORD@localhost:5433/readable_db` | Neon pooled connection string (`-pooler`) | Primary PostgreSQL connection URL used by Prisma Client |
| `DIRECT_URL` | `postgresql://readable:YOUR_PASSWORD@localhost:5433/readable_db` | Neon direct connection string | Direct PostgreSQL URL used by `prisma migrate deploy` |
| `CORS_ORIGIN` | Optional | `https://your-frontend.vercel.app` | Comma-separated allowed frontend origins |
| `GROQ_API_KEY` | `your_groq_api_key` (for AI features) | `your_groq_api_key` | Groq API key for AI explain & RAG chat answer generation |
| `EMBEDDING_PROVIDER` | `gemini` (or `huggingface`) | `gemini` (or `huggingface`) | Pluggable embedding provider (`gemini` recommended, 768 dims) |
| `GEMINI_API_KEY` | `your_gemini_api_key` | `your_gemini_api_key` | Google Gemini API key for `gemini-embedding-001` (`768`-dim vectors) |
| `GEMINI_EMBEDDING_MODEL` | `gemini-embedding-001` | `gemini-embedding-001` | Optional Gemini embedding model override |
| `HF_API_TOKEN` | Optional | Optional | Hugging Face Inference token if `EMBEDDING_PROVIDER="huggingface"` |
| `HF_EMBEDDING_MODEL` | Optional | Optional | Optional Hugging Face model override (defaults to `BAAI/bge-small-en-v1.5`) |
| `APP_TIMEZONE` | Leave empty (uses local date) | `Asia/Kolkata` (recommended) | Optional IANA timezone for reading streak & daily goal day boundaries (prevents UTC midnight drift on Render) |

Optional backend overrides: `JWT_EXPIRES_IN` (default `7d`), `BCRYPT_SALT_ROUNDS` (default `12`), `PORT` (default `3001`), and `GROQ_MODEL` (default `openai/gpt-oss-120b`).

> **Important:** Keep backend API keys (`GEMINI_API_KEY`, `GROQ_API_KEY`, `BLOB_READ_WRITE_TOKEN`) and database URLs strictly on Render, **never** in Vercel frontend environment variables.

### Frontend (`frontend/.env` — based on `frontend/.env.example`)

| Variable | Required | Description | Example / Placeholder |
| :--- | :--- | :--- | :--- |
| `VITE_API_URL` | Prod | Base URL of the deployed backend API ending in `/api` (defaults to `/api` locally for Vite dev proxy) | `https://your-backend-service.onrender.com/api` |

---

## API Overview

All protected routes require `Authorization: Bearer <token>`.

### Health & Authentication

| Method | Endpoint | Purpose | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Service health check | Public |
| `POST` | `/api/auth/register` | Create a new user account | Public |
| `POST` | `/api/auth/login` | Authenticate user and return JWT | Public |
| `GET` | `/api/auth/me` | Get authenticated user details | JWT |

### Documents, Streaming & AI

| Method | Endpoint | Purpose | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/documents` | List documents owned by the user | JWT |
| `POST` | `/api/documents` | Upload a PDF (`multipart/form-data`) or create metadata | JWT |
| `GET` | `/api/documents/:id` | Retrieve single document metadata | JWT |
| `PUT` | `/api/documents/:id` | Update document title or filename | JWT |
| `DELETE` | `/api/documents/:id` | Delete document record and stored PDF file | JWT |
| `GET` | `/api/documents/:id/stream` | Stream the raw PDF file | JWT |
| `GET` | `/api/documents/:id/content` | Get extracted page text and status | JWT |
| `POST` | `/api/documents/:id/chat` | RAG chat Q&A over indexed document chunks | JWT |
| `GET` | `/api/documents/:id/rag/status` | Get RAG indexing state (`READY` / `INDEXING` / `NEEDS_INDEX` / `FAILED`) | JWT |
| `POST` | `/api/documents/:id/rag/reindex` | Delete old chunks and trigger background re-indexing | JWT |
| `POST` | `/api/documents/:id/ai/query` | Run AI `EXPLAIN`, `SUMMARIZE`, or `DEFINE` on a passage | JWT |

### Reading Progress, Annotations & Stats

| Method | Endpoint | Purpose | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/documents/:documentId/reading` | Fetch progress, notes, and highlights for a document | JWT |
| `PUT` | `/api/documents/:documentId/progress` | Save current reading page and progress | JWT |
| `POST` | `/api/documents/:documentId/progress/reset` | Reset reading progress for a document | JWT |
| `POST` / `PATCH` / `DELETE` | `/api/documents/:documentId/notes` | Create, update, or delete document notes | JWT |
| `POST` / `PATCH` / `DELETE` | `/api/documents/:documentId/highlights` | Create, recolor, or delete highlights | JWT |
| `GET` | `/api/reading/recent` | List recently read documents | JWT |
| `GET` | `/api/reading/bookmarks` | List documents with saved reading positions | JWT |
| `GET` | `/api/reading/notes` | Aggregate notes across user documents | JWT |
| `GET` | `/api/reading/stats` | Get streak, weekly days, and daily goal stats | JWT |
| `POST` | `/api/reading/log-activity` | Log reading activity minutes | JWT |
| `PATCH` | `/api/reading/goal` | Update daily reading goal target (minutes) | JWT |

### Users

| Method | Endpoint | Purpose | Auth |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/users/profile` | Retrieve user profile | JWT |
| `PATCH` | `/api/users/profile` | Update name or phone number | JWT |
| `POST` | `/api/users/change-password` | Change account password | JWT |
| `DELETE` | `/api/users/account` | Permanently delete user account and data | JWT |

---

## Deployment

1. **Database (Neon PostgreSQL):** Create a Neon project and copy both the pooled connection string (`-pooler`) for `DATABASE_URL` and the direct connection string for `DIRECT_URL`. (Keep a snapshot/backup branch of production before deploying schema updates.)
2. **File Storage (Vercel Blob — Private):** Create a **private** Blob store in Vercel and copy its token (`BLOB_READ_WRITE_TOKEN`) for Render.
3. **Backend (Render):**
   - Root directory: `backend`
   - Build command: `npm install` (`postinstall` runs `prisma generate`)
   - Start command: `npm run start:prod` (automatically runs `npx prisma migrate deploy && node src/server.js`)
   - Required env vars: `NODE_ENV=production`, `STORAGE_PROVIDER=blob`, `BLOB_READ_WRITE_TOKEN`, `DATABASE_URL`, `DIRECT_URL`, `JWT_SECRET`, `CORS_ORIGIN`, `GROQ_API_KEY`, `EMBEDDING_PROVIDER=gemini`, `GEMINI_API_KEY`, `APP_TIMEZONE=Asia/Kolkata`, and optional `MAX_UPLOAD_MB` (e.g. `10`) / `GEMINI_EMBEDDING_MODEL=gemini-embedding-001`
4. **Frontend (Vercel):**
   - Root directory: `frontend`
   - Build command: `npm run build` (`npm run generate:routes && tsc -b && vite build`)
   - Output directory: `dist`
   - Client-side route fallback handled via `frontend/vercel.json`
   - Production env var: `VITE_API_URL` pointing to the Render backend `/api` URL
5. **Re-index Existing Documents (after RAG deployment or model changes):**
   - Documents uploaded before RAG deployment appear in the **`NEEDS_INDEX`** state. Open any PDF -> **`💬 Chat`** tab -> click **Re-index Document**, or run `node scripts/reindex-rag.js` once inside `backend/` against your database.

### Privacy & Limitations
- **Gemini Free Tier Privacy:** Uploaded document chunks sent to the Google Gemini API free tier (`gemini-embedding-001`) may be used by Google to improve its products; **do not upload sensitive, confidential, or private documents**.
- **Free-Tier Rate Limits (Gemini & Groq):** Free API plans enforce per-minute/daily request quotas, which can temporarily slow down batch PDF indexing or throttle rapid Q&A requests (`429` retry-after).
- **Render Free Plan Sleep / Cold Starts:** Render free-tier web services spin down when idle, causing a brief wake-up delay on the first request.
- **PDF Upload Size Limit:** Multer buffers uploaded PDFs in memory before saving them, so uploads are capped server-side via `MAX_UPLOAD_MB` (default `10` MB) to stay within Render memory limits.

---

## Future Improvements

- Direct-to-Blob client uploads for large PDFs without buffering files in Render memory.
- Folder or tag-based document organization in the library.
- OCR support for scanned or image-only PDFs that contain no embedded text layer.
- Automated end-to-end browser tests covering upload, reader rendering, and AI workflows.

---

## Contributing

1. Fork the repository and create a feature branch from `main`.
2. Make focused changes and verify both `npm run build` / `npm run lint` in `frontend/` and `npm test` in `backend/`.
3. Open a pull request describing the changes and verification performed.

---

## License

This project is released under the [MIT License](LICENSE).
