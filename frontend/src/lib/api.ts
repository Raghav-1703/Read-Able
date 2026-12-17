
export interface WeekDayStat {
  day: string;
  date: string;
  minutes: number;
  completed: boolean;
  isToday: boolean;
}

export interface ReadingStats {
  userId: number;
  todayMinutes: number;
  goalMinutes: number;
  goalPercentage: number;
  streak: number;
  dailyRecords: Record<string, number>;
  weekDays: WeekDayStat[];
}


// Centralized API client for all backend calls
import axios from "axios";

const rawApiUrl = (import.meta.env.VITE_API_URL || "/api").trim().replace(/\/+$/, "");
export const API_BASE_URL =
  rawApiUrl === "/api" || rawApiUrl.endsWith("/api")
    ? rawApiUrl
    : `${rawApiUrl}/api`;

const api = axios.create({
  baseURL: API_BASE_URL,
});

// Attach JWT token automatically from localStorage
api.interceptors.request.use((config) => {
  const token =
    typeof window !== "undefined" ? localStorage.getItem("readable_token")?.trim() : null;
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Clear stale auth tokens when protected endpoints reject an expired or invalid JWT
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const status = error?.response?.status;
    const requestUrl = String(error?.config?.url || "");
    const isAuthAttempt =
      requestUrl.includes("/auth/login") || requestUrl.includes("/auth/register");

    if (status === 401 && !isAuthAttempt && typeof window !== "undefined") {
      localStorage.removeItem("readable_token");
      localStorage.removeItem("readable_user");
    }

    return Promise.reject(error);
  }
);

export const authApi = {
  register: (data: {
    name: string;
    email: string;
    phone: string;
    password: string;
  }) => api.post("/auth/register", data),

  login: (data: {
    identifier?: string;
    email?: string;
    phone?: string;
    password: string;
  }) => api.post("/auth/login", data),

  me: () => api.get("/auth/me"),
};

export interface DocumentItem {
  id: number;
  title: string;
  fileName: string;
  fileUrl: string;
  fileSize: number;
  mimeType: string;
  userId: number;
  contentHash?: string | null;
  lastUploadedAt?: string;
  duplicate?: boolean;
  ragStatus?: "PENDING" | "READY" | "FAILED";
  ragState?: RagState;
  createdAt: string;
  updatedAt: string;
}

export const documentApi = {
  getAll: () =>
    api.get<{ success: boolean; data: DocumentItem[] }>("/documents"),

  getById: (id: number) =>
    api.get<{ success: boolean; data: DocumentItem }>(`/documents/${id}`),

  // Existing JSON metadata creation; preserved for compatibility
  create: (data: {
    title: string;
    fileName?: string;
    fileSize?: number;
    mimeType?: string;
    fileUrl?: string;
  }) =>
    api.post<{ success: boolean; data: DocumentItem }>("/documents", data),

  // Upload the actual file using multipart/form-data
  upload: (file: File, title?: string) => {
    const formData = new FormData();
    formData.append("file", file);

    if (title?.trim()) {
      formData.append("title", title.trim());
    }

    return api.post<{ success: boolean; data: DocumentItem }>(
      "/documents",
      formData
    );
  },
  getStream: (id: number) =>
    api.get<Blob>(`/documents/${id}/stream`, {
      responseType: "blob",
    }),

  getContent: (id: number) =>
    api.get<{
      success: boolean;
      data: {
        documentId: number;
        title: string;
        fileName: string;
        status: string;
        totalPages: number;
        pages: Array<{
          pageNumber: number;
          text: string;
          paragraphs: string[];
        }>;
      };
    }>(`/documents/${id}/content`),

  update: (id: number, data: { title?: string; fileName?: string }) =>
    api.put<{ success: boolean; data: DocumentItem }>(
      `/documents/${id}`,
      data
    ),

  delete: (id: number) =>
    api.delete<{ success: boolean; data: { id: number } }>(
      `/documents/${id}`
    ),
};

export interface ReadingProgressData {
  documentId: string;
  currentPage: number;
  totalPages: number;
  percentage: number;
  lastReadAt: string;
}

export interface ReadingProgressRecord {
  id: number;
  lastPage: number;
  furthestPage?: number;
  totalPages?: number | null;
  percentage?: number;
  updatedAt: string;
  userId: number;
  documentId: number;
}

export interface NoteRecord {
  id: number;
  page: number | null;
  content: string;
  createdAt: string;
  updatedAt: string;
  userId: number;
  documentId: number;
}

export interface HighlightRecord {
  id: number;
  page: number;
  color: "RED" | "YELLOW";
  text: string;
  rects: any;
  createdAt: string;
  userId: number;
  documentId: number;
}

export interface ReadingPayload {
  progress: ReadingProgressRecord | null;
  notes: NoteRecord[];
  highlights: HighlightRecord[];
}

export interface RecentDocumentItem {
  documentId: number;
  title: string;
  fileName: string;
  lastPage: number;
  furthestPage?: number;
  totalPages?: number | null;
  percentage?: number;
  updatedAt: string;
}

export interface BookmarkDocumentItem {
  documentId: number;
  title: string;
  fileName: string;
  lastPage: number | null;
  furthestPage?: number;
  totalPages?: number | null;
  percentage?: number;
  updatedAt: string;
}

export interface DocumentWithNotes {
  documentId: number;
  title: string;
  notes: Array<{
    id: number;
    page: number | null;
    content: string;
    createdAt: string;
  }>;
}

export const readingApi = {
  getProgress: (documentId: string | number) =>
    api.get<{ success: boolean; data: ReadingProgressData | null }>(
      `/reading/progress/${documentId}`
    ),

  saveProgress: (
    documentId: string | number,
    data: { currentPage: number; totalPages?: number; lastReadAt?: string }
  ) =>
    api.post<{ success: boolean; data: ReadingProgressData }>(
      `/reading/progress/${documentId}`,
      data
    ),

  getAllProgress: () =>
    api.get<{ success: boolean; data: Record<string, ReadingProgressData> }>(
      "/reading/progress"
    ),

  // Phase 3 Reading Features
  getReading: (documentId: string | number) =>
    api.get<{ success: boolean; data: ReadingPayload }>(
      `/documents/${documentId}/reading`,
      { headers: { "Cache-Control": "no-store" } }
    ),

  putProgress: (documentId: string | number, lastPage: number, totalPages?: number) =>
    api.put<{ success: boolean; data: ReadingProgressRecord }>(
      `/documents/${documentId}/progress`,
      { lastPage, ...(totalPages !== undefined ? { totalPages } : {}) }
    ),

  resetProgress: (documentId: string | number) =>
    api.post<{ success: boolean; data: ReadingProgressRecord }>(
      `/documents/${documentId}/progress/reset`
    ),

  createNote: (
    documentId: string | number,
    data: { page?: number | null; content: string }
  ) =>
    api.post<{ success: boolean; data: NoteRecord }>(
      `/documents/${documentId}/notes`,
      data
    ),

  updateNote: (
    documentId: string | number,
    noteId: number,
    data: { content?: string; page?: number | null }
  ) =>
    api.patch<{ success: boolean; data: NoteRecord }>(
      `/documents/${documentId}/notes/${noteId}`,
      data
    ),

  deleteNote: (documentId: string | number, noteId: number) =>
    api.delete<{ success: boolean; data: NoteRecord }>(
      `/documents/${documentId}/notes/${noteId}`
    ),

  createHighlight: (
    documentId: string | number,
    data: { page: number; color: "RED" | "YELLOW"; text: string; rects: any }
  ) =>
    api.post<{ success: boolean; data: HighlightRecord }>(
      `/documents/${documentId}/highlights`,
      data
    ),

  updateHighlight: (
    documentId: string | number,
    highlightId: number,
    color: "RED" | "YELLOW"
  ) =>
    api.patch<{ success: boolean; data: HighlightRecord }>(
      `/documents/${documentId}/highlights/${highlightId}`,
      { color }
    ),

  deleteHighlight: (documentId: string | number, highlightId: number) =>
    api.delete<{ success: boolean; data: HighlightRecord }>(
      `/documents/${documentId}/highlights/${highlightId}`
    ),

  deleteHighlights: (documentId: string | number, ids: number[]) =>
    api.delete<{ success: boolean; data: { count: number } }>(
      `/documents/${documentId}/highlights`,
      { data: { ids } }
    ),

  getRecent: () =>
    api.get<{ success: boolean; data: RecentDocumentItem[] }>(
      "/reading/recent"
    ),

  getBookmarks: () =>
    api.get<{ success: boolean; data: BookmarkDocumentItem[] }>(
      "/reading/bookmarks"
    ),

  getNotes: () =>
    api.get<{ success: boolean; data: DocumentWithNotes[] }>(
      "/reading/notes"
    ),
getStats: () =>
    api.get<{ success: boolean; data: ReadingStats }>("/reading/stats"),

  logActivity: (data: { documentId?: number | string; minutes: number; date?: string }) =>
    api.post<{ success: boolean; data: ReadingStats }>("/reading/log-activity", data),

  updateGoal: (goalMinutes: number) =>
    api.patch<{ success: boolean; data: ReadingStats }>("/reading/goal", { goalMinutes }),
};

export type AiAction = "EXPLAIN" | "SUMMARIZE" | "DEFINE";
export type AiLevel = "SIMPLE" | "TECHNICAL";

export interface AiQueryPayload {
  action: AiAction;
  level?: AiLevel;
  text: string;
}

export interface AiQueryResponse {
  documentId: number;
  answer: string;
  result: string;
  action: AiAction;
  level: string;
  model: string;
}

export const aiApi = {
  query: (documentId: string | number, payload: AiQueryPayload) =>
    api.post<{ success: boolean; data: AiQueryResponse }>(
      `/documents/${documentId}/ai/query`,
      payload
    ),
};

export type RagStatusValue = "PENDING" | "READY" | "FAILED";
export type RagState = "READY" | "INDEXING" | "NEEDS_INDEX" | "FAILED";

export interface RagStatusResponse {
  documentId: number;
  documentStatus: string;
  ragStatus: RagStatusValue;
  ragState: RagState;
  ragError: string | null;
  ragIndexedAt: string | null;
  chunkCount: number;
}

export interface RagSource {
  pageNumber: number;
  chunkIndex: number;
  snippet: string;
  similarity: number;
}

export interface RagChatResponse {
  documentId: number;
  answer: string;
  sources: RagSource[];
  model: string;
}

export const ragApi = {
  getStatus: (documentId: string | number) =>
    api.get<{ success: boolean; data: RagStatusResponse }>(
      `/documents/${documentId}/rag/status`
    ),

  reindex: (documentId: string | number) =>
    api.post<{
      success: boolean;
      data: { documentId: number; ragStatus: RagStatusValue; ragState: RagState };
      message?: string;
    }>(`/documents/${documentId}/rag/reindex`),

  chat: (documentId: string | number, question: string) =>
    api.post<{ success: boolean; data: RagChatResponse }>(
      `/documents/${documentId}/chat`,
      { question }
    ),
};

export default api;


export interface UserProfile {
  id: number;
  name: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  updatedAt: string;
}

export const userApi = {
  getProfile: () =>
    api.get<{ success: boolean; data: UserProfile }>("/users/profile"),

  updateProfile: (data: { name?: string; phone?: string }) =>
    api.patch<{ success: boolean; data: UserProfile; message?: string }>("/users/profile", data),

  changePassword: (data: { currentPassword: string; newPassword: string }) =>
    api.post<{ success: boolean; message: string }>("/users/change-password", data),

  deleteAccount: (data: { password: string }) =>
    api.delete<{ success: boolean; message: string }>("/users/account", { data }),
};
