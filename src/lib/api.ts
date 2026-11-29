import type {
  ApiErrorCode, ApiErrorResponse, AuthStatusResponse, BlockImageResponse,
  CreatePageRequest, DeletePageResponse, HealthResponse, LoginRequest,
  LoginResponse, LogoutResponse, PageDetailResponse, PatchPageRequest,
  PatchPageResponse, SearchResponse, TreeResponse,
} from "../../shared/types";

export class ApiError extends Error {
  readonly code?: ApiErrorCode;
  readonly retryAfterSeconds?: number;
  readonly currentLastEditedTime?: string;

  constructor(readonly status: number, body: Partial<ApiErrorResponse> = {}, retryAfter?: string | null) {
    super(body.error || `Request failed (${status}).`);
    this.name = "ApiError";
    this.code = body.code;
    const seconds = retryAfter ? Number(retryAfter) : NaN;
    this.retryAfterSeconds = body.retryAfterSeconds ?? (Number.isFinite(seconds) ? seconds : undefined);
    this.currentLastEditedTime = body.currentLastEditedTime;
  }
}

let onUnauthorized: (() => void) | undefined;
let sessionGeneration = 0;

export function setUnauthorizedHandler(handler?: () => void) {
  onUnauthorized = handler;
  sessionGeneration++;
}

export function advanceApiSession() {
  sessionGeneration++;
}

async function request<T>(path: string, options: RequestInit = {}, protectedRoute = true): Promise<T> {
  const generation = sessionGeneration;
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
    headers: options.body ? { "Content-Type": "application/json" } : undefined,
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    const error = new ApiError(response.status, body ?? {}, response.headers.get("Retry-After"));
    if (protectedRoute && response.status === 401 && generation === sessionGeneration) {
      onUnauthorized?.();
    }
    throw error;
  }
  return response.json() as Promise<T>;
}

const pagePath = (id: string) => "/pages/" + encodeURIComponent(id);

export const api = {
  health: () => request<HealthResponse>("/health", {}, false),
  authStatus: () => request<AuthStatusResponse>("/auth/status", {}, false),
  login: (input: LoginRequest) => request<LoginResponse>("/auth/login", {
    method: "POST", body: JSON.stringify(input),
  }, false),
  logout: () => request<LogoutResponse>("/auth/logout", { method: "POST" }, false),
  tree: () => request<TreeResponse>("/tree"),
  search: (query: string, limit = 20, signal?: AbortSignal) => request<SearchResponse>(
    "/search?" + new URLSearchParams({ q: query, limit: String(limit) }), { signal },
  ),
  page: (id: string) => request<PageDetailResponse>(pagePath(id)),
  createPage: (input: CreatePageRequest) => request<PageDetailResponse>("/pages", {
    method: "POST", body: JSON.stringify(input),
  }),
  patchPage: (id: string, input: PatchPageRequest) => request<PatchPageResponse>(pagePath(id), {
    method: "PATCH", body: JSON.stringify(input),
  }),
  deletePage: (id: string) => request<DeletePageResponse>(pagePath(id), { method: "DELETE" }),
  blockImage: (id: string) => request<BlockImageResponse>("/blocks/" + encodeURIComponent(id) + "/image"),
};
