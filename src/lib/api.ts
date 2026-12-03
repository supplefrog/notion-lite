import type {
  ApiErrorCode, ApiErrorResponse, AuthStatusResponse, BlockImageResponse,
  CreatePageRequest, DeletePageResponse, HealthResponse, LoginRequest,
  LoginResponse, LogoutResponse, PageDetailResponse, PatchPageRequest,
  PatchPageResponse, SearchResponse, TreeResponse,
} from "../../shared/types";
import { createdPageDiff, logMutation, type MutationResult, type SyncLogEvent } from "./sync-log";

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
export const isStaticDemo = () => import.meta.env.VITE_DEMO_ONLY === "true";
const hasFlag = (name: string) => new URLSearchParams(window.location.search).get(name) === "1";
export const wantsLocalDemo = () => !isStaticDemo() && hasFlag("demo");
export const hasInspectorFlag = () => hasFlag("inspector");
let confirmedMock = false;
export const isDemoMode = () => isStaticDemo() || confirmedMock;
const demo = () => import("./demo-api").then(({ demoApi }) => demoApi);

function logRemoteMutation<T>(kind: SyncLogEvent["kind"], page: Pick<SyncLogEvent, "pageId" | "title">,
  send: () => Promise<MutationResult<T>>,
) {
  const generation = sessionGeneration;
  return logMutation(kind, page, send, () => generation === sessionGeneration);
}

export const api = {
  health: () => isDemoMode() ? demo().then((client) => client.health()) : request<HealthResponse>("/health", {}, false),
  async authStatus(): Promise<AuthStatusResponse> {
    if (isDemoMode()) return (await demo()).authStatus();
    const status = await request<AuthStatusResponse>("/auth/status", {}, false);
    if (wantsLocalDemo() && status.mode === "mock") {
      confirmedMock = true;
      return (await demo()).authStatus();
    }
    return status;
  },
  login: (input: LoginRequest) => isDemoMode() ? demo().then((client) => client.login()) : request<LoginResponse>("/auth/login", {
    method: "POST", body: JSON.stringify(input),
  }, false),
  logout: () => isDemoMode() ? demo().then((client) => client.logout()) : request<LogoutResponse>("/auth/logout", { method: "POST" }, false),
  tree: () => isDemoMode() ? demo().then((client) => client.tree()) : request<TreeResponse>("/tree"),
  search: (query: string, limit = 20, signal?: AbortSignal) => isDemoMode()
    ? demo().then((client) => client.search(query, limit, signal)) : request<SearchResponse>(
    "/search?" + new URLSearchParams({ q: query, limit: String(limit) }), { signal },
  ),
  page: (id: string) => isDemoMode() ? demo().then((client) => client.page(id)) : request<PageDetailResponse>(pagePath(id)),
  createPage(input: CreatePageRequest) {
    if (isDemoMode()) return demo().then((client) => client.createPage(input));
    const send = () => request<PageDetailResponse>("/pages", { method: "POST", body: JSON.stringify(input) });
    if (!hasInspectorFlag()) return send();
    return logRemoteMutation("create_page", { pageId: "", title: input.title }, async () => {
      const page = await send();
      return { data: page, pageId: page.id, title: page.title, diff: createdPageDiff(page) };
    });
  },
  patchPage(id: string, input: PatchPageRequest) {
    if (isDemoMode()) return demo().then((client) => client.patchPage(id, input));
    const inspect = hasInspectorFlag();
    const send = () => request<PatchPageResponse>(pagePath(id) + (inspect ? "?inspect=1" : ""), {
      method: "PATCH", body: JSON.stringify(input),
    });
    if (!inspect) return send();
    return logRemoteMutation("patch_page", { pageId: id, title: input.title }, async () => {
      const data = await send();
      return { data, pageId: id, title: data.page.title, diff: data.diff };
    });
  },
  deletePage(id: string, title?: string) {
    if (isDemoMode()) return demo().then((client) => client.deletePage(id));
    const send = () => request<DeletePageResponse>(pagePath(id), { method: "DELETE" });
    if (!hasInspectorFlag()) return send();
    return logRemoteMutation("delete_page", { pageId: id, title }, async () => ({ data: await send(), pageId: id, title }));
  },
  blockImage: (id: string) => isDemoMode() ? demo().then((client) => client.blockImage(id))
    : request<BlockImageResponse>("/blocks/" + encodeURIComponent(id) + "/image"),
};
