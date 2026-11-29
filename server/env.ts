import type { AppMode } from "../shared/types";

export interface AppBindings {
  NOTION_TOKEN?: string;
  APP_PASSPHRASE?: string;
  SESSION_SECRET?: string;
  NOTION_MODE?: string;
  NOTION_INBOX_PAGE_ID?: string;
  DEV_ALLOW_MOCK?: string;
  APP_VERSION?: string;
}

export interface RuntimeConfig {
  mode: AppMode;
  configured: boolean;
  token?: string;
  inboxPageId?: string;
  passphrase: string;
  sessionSecret: string;
  version: string;
  demoHint?: string;
}

export const LOCAL_SESSION_SECRET = "local-dev-session-secret-change-in-production-32b";

export function resolveRuntimeConfig(env: AppBindings = {}): RuntimeConfig {
  const allowLocalMock = env.DEV_ALLOW_MOCK === "true";
  const token = env.NOTION_TOKEN?.trim();
  const mode = env.NOTION_MODE === "mock" || (allowLocalMock && !token) ? "mock" : "notion";
  const localMock = mode === "mock" && allowLocalMock;
  const passphrase = (env.APP_PASSPHRASE || (localMock ? "demo" : "")).replace(/[\r\n]+$/g, "");
  const sessionSecret = (env.SESSION_SECRET || (localMock ? LOCAL_SESSION_SECRET : "")).replace(/[\r\n]+$/g, "");
  const configured = Boolean(passphrase.trim() && sessionSecret.trim() && (mode === "mock" || token));

  return {
    mode, configured, token, passphrase, sessionSecret,
    inboxPageId: env.NOTION_INBOX_PAGE_ID?.trim() || undefined,
    version: env.APP_VERSION?.trim() || "1.0.0",
    ...(configured && localMock && passphrase === "demo"
      ? { demoHint: "Local demo workspace — passphrase: demo" } : {}),
  };
}
