import { Hono, type Context, type MiddlewareHandler } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ApiErrorResponse, AuthStatusResponse, HealthResponse, LoginResponse, LogoutResponse } from "../shared/types";
import {
  hasAllowedOrigin, loginClientKey, LoginRateLimiter, sessionCookie, signSession, verifyPassphraseConstantTime, verifySession,
} from "./auth";
import { resolveRuntimeConfig, type AppBindings, type RuntimeConfig } from "./env";
import { MockStore } from "./mock-store";
import { NotionStore } from "./notion-store";
import { StoreError, type WorkspaceStore } from "./store";
import { createInput, patchInput, readBody } from "./validation";

type ApiEnv = { Bindings: AppBindings; Variables: { config: RuntimeConfig; store: WorkspaceStore } };
type ErrorCode = NonNullable<ApiErrorResponse["code"]>;

export interface CreateAppOptions {
  store?: WorkspaceStore;
  storeFactory?: (config: RuntimeConfig) => WorkspaceStore;
}

const errorStatus: Record<ErrorCode, ContentfulStatusCode> = {
  UNAUTHORIZED: 401, FORBIDDEN_ORIGIN: 403, RATE_LIMITED: 429, INVALID_REQUEST: 400, NOT_FOUND: 404,
  CONFLICT: 409, MISCONFIGURED: 503, NOTION_UPSTREAM_ERROR: 502, INTERNAL_ERROR: 500,
};

function failure(c: Context<ApiEnv>, code: ErrorCode, error: string, details?: Partial<ApiErrorResponse>) {
  return c.json<ApiErrorResponse>({ error, code, ...details }, errorStatus[code]);
}

function misconfigured(c: Context<ApiEnv>) {
  return failure(c, "MISCONFIGURED", "Notion Lite is missing required configuration.");
}

function unauthorized(c: Context<ApiEnv>) {
  return failure(c, "UNAUTHORIZED", "Unlock Notion Lite to continue.");
}

function rateLimited(c: Context<ApiEnv>, retryAfterSeconds: number) {
  c.header("Retry-After", String(retryAfterSeconds));
  return failure(c, "RATE_LIMITED", "Too many failed login attempts. Try again shortly.", { retryAfterSeconds });
}

export function createApp(options: CreateAppOptions = {}) {
  const app = new Hono<ApiEnv>().basePath("/api");
  const limiter = new LoginRateLimiter();
  let mock: { inboxPageId?: string; store: MockStore } | undefined;

  function getStore(config: RuntimeConfig): WorkspaceStore {
    if (options.store) return options.store;
    if (options.storeFactory) return options.storeFactory(config);
    if (config.mode === "notion") return new NotionStore(config.token!, config.inboxPageId);
    if (!mock || mock.inboxPageId !== config.inboxPageId) {
      mock = { inboxPageId: config.inboxPageId, store: new MockStore(config.inboxPageId) };
    }
    return mock.store;
  }

  app.use("*", async (c, next) => {
    if (["POST", "PATCH", "DELETE"].includes(c.req.method) && !hasAllowedOrigin(c.req.raw)) {
      c.res = failure(c, "FORBIDDEN_ORIGIN", "This request must come from the same origin.");
    } else {
      c.set("config", resolveRuntimeConfig(c.env));
      await next();
    }
    if (c.req.path !== "/api/health") c.header("Cache-Control", "private, no-store");
    c.header("X-Content-Type-Options", "nosniff");
    if (c.res.headers.get("Content-Type") === "application/json") {
      c.header("Content-Type", "application/json; charset=utf-8");
    }
  });

  const protect: MiddlewareHandler<ApiEnv> = async (c, next) => {
    const config = c.var.config;
    if (!config.configured) return misconfigured(c);
    if (!await verifySession(c.req.raw, config)) return unauthorized(c);
    c.set("store", getStore(config));
    await next();
  };

  app.get("/health", (c) => c.json<HealthResponse>({
    ok: true, service: "notion-lite", version: c.var.config.version, mode: c.var.config.mode, timestamp: new Date().toISOString(),
  }));

  app.get("/auth/status", async (c) => {
    const { mode, configured, demoHint } = c.var.config;
    return c.json<AuthStatusResponse>({
      authenticated: !!await verifySession(c.req.raw, c.var.config), mode, configured, ...(demoHint ? { demoHint } : {}),
    });
  });

  app.post("/auth/login", async (c) => {
    const config = c.var.config;
    if (!config.configured) return misconfigured(c);
    const key = loginClientKey(c.req.raw);
    const retryAfter = limiter.retryAfter(key);
    if (retryAfter) return rateLimited(c, retryAfter);
    const { passphrase } = await readBody(c.req.raw);
    if (typeof passphrase !== "string") return failure(c, "INVALID_REQUEST", "A passphrase is required.");

    const valid = await verifyPassphraseConstantTime(passphrase, config.passphrase);
    const concurrentRetryAfter = limiter.retryAfter(key);
    if (concurrentRetryAfter) return rateLimited(c, concurrentRetryAfter);
    if (!valid) {
      limiter.fail(key);
      return failure(c, "UNAUTHORIZED", "The passphrase is incorrect.");
    }
    limiter.clear(key);
    const { token, payload } = await signSession(config);
    c.header("Set-Cookie", sessionCookie(c.req.raw, token));
    return c.json<LoginResponse>({ authenticated: true, mode: config.mode, expiresAt: new Date(payload.exp * 1000).toISOString() });
  });

  app.post("/auth/logout", (c) => {
    c.header("Set-Cookie", sessionCookie(c.req.raw));
    return c.json<LogoutResponse>({ authenticated: false });
  });

  app.get("/tree", protect, async (c) => c.json(await c.var.store.getTree()));
  app.get("/search", protect, async (c) => {
    const query = c.req.query("q")?.trim() ?? "";
    const requested = Number(c.req.query("limit")?.trim() || "20");
    const limit = Number.isFinite(requested) ? Math.min(50, Math.max(1, Math.trunc(requested))) : 20;
    return c.json(await c.var.store.search(query, limit));
  });
  app.get("/pages/:id", protect, async (c) => c.json(await c.var.store.getPage(c.req.param("id"))));
  app.post("/pages", protect, async (c) => c.json(await c.var.store.createPage(createInput(await readBody(c.req.raw))), 201));
  app.patch("/pages/:id", protect, async (c) => c.json(await c.var.store.patchPage(
    c.req.param("id"), patchInput(await readBody(c.req.raw)), c.req.query("inspect") === "1",
  )));
  app.delete("/pages/:id", protect, async (c) => c.json(await c.var.store.deletePage(c.req.param("id"))));

  app.get("/blocks/:blockId/image", protect, async (c) => {
    const blockId = c.req.param("blockId");
    if (c.var.config.mode === "mock" && c.req.query("asset") === "1") {
      const token = c.req.query("token");
      const stale = token !== undefined && (!/^\d+$/.test(token) || Date.now() - Number(token) >= 3_600_000);
      const asset = c.var.store.renderMockImageAsset?.(blockId, stale || c.req.query("expired") === "1");
      return asset ?? failure(c, "NOT_FOUND", "The requested image was not found.");
    }

    const image = await c.var.store.getBlockImage(blockId);
    if (c.req.query("redirect") === "1") {
      const localAsset = c.var.config.mode === "mock" && image.url.startsWith("/api/blocks/");
      if (!localAsset && !/^https?:\/\/[^/?#]+/i.test(image.url)) {
        return failure(c, "NOTION_UPSTREAM_ERROR", "The image URL is invalid.");
      }
      return c.redirect(image.url, 302);
    }
    return c.json(image);
  });

  app.notFound((c) => failure(c, "NOT_FOUND", "This API route was not found."));
  app.onError((error, c) => {
    if (error instanceof StoreError) {
      return failure(c, error.code, error.message, error.currentLastEditedTime ? { currentLastEditedTime: error.currentLastEditedTime } : undefined);
    }
    return failure(c, "INTERNAL_ERROR", "Notion Lite could not complete the request.");
  });
  return app;
}

export const app = createApp();
export default app;
