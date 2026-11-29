import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import type { Connect, Plugin } from "vite";
import app from "./app";
import { LOCAL_SESSION_SECRET, type AppBindings } from "./env";

const bindingNames = [
  "NOTION_TOKEN", "APP_PASSPHRASE", "SESSION_SECRET", "NOTION_MODE", "NOTION_INBOX_PAGE_ID", "DEV_ALLOW_MOCK", "APP_VERSION",
] as const;

function devVars(root: string): Record<string, string> {
  let content: string;
  try {
    content = readFileSync(resolve(root, ".dev.vars"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const values: Record<string, string> = Object.create(null);
  for (const line of content.split(/\r?\n/)) {
    const entry = /^\s*(?:export\s+)?([A-Za-z_][\w]*)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|([^#]*?))\s*(?:#.*)?$/.exec(line);
    if (!entry) continue;
    const [, name, doubleQuoted, singleQuoted, unquoted] = entry;
    values[name] = doubleQuoted?.replace(/\\(["\\nr])/g, (_, char: string) => ({ n: "\n", r: "\r" })[char] ?? char)
      ?? singleQuoted ?? unquoted ?? "";
  }
  return values;
}

function loadLocalEnv(root: string): AppBindings {
  const file = devVars(root);
  const env: AppBindings = {};
  for (const key of bindingNames) env[key] = process.env[key] ?? file[key];
  if (!env.NOTION_TOKEN?.trim() && env.NOTION_MODE !== "notion" && (env.DEV_ALLOW_MOCK === undefined || env.DEV_ALLOW_MOCK === "true")) {
    env.DEV_ALLOW_MOCK ??= "true";
    env.NOTION_MODE ||= "mock";
    env.APP_PASSPHRASE ||= "demo";
    env.SESSION_SECRET ||= LOCAL_SESSION_SECRET;
  }
  return env;
}

function toWebRequest(request: IncomingMessage): Request {
  const headers = new Headers();
  for (let index = 0; index < request.rawHeaders.length; index += 2) {
    headers.append(request.rawHeaders[index], request.rawHeaders[index + 1]);
  }
  const secure = "encrypted" in request.socket && request.socket.encrypted === true;
  const method = request.method ?? "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (method !== "GET" && method !== "HEAD") {
    init.body = Readable.toWeb(request) as BodyInit;
    init.duplex = "half";
  }
  return new Request(`${secure ? "https" : "http"}://${request.headers.host ?? "localhost"}${request.url}`, init);
}

async function sendResponse(request: IncomingMessage, response: Response, outgoing: ServerResponse): Promise<void> {
  outgoing.statusCode = response.status;
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie") outgoing.setHeader(name, value);
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length) outgoing.setHeader("Set-Cookie", cookies);
  if (response.body && request.method !== "HEAD") {
    await pipeline(Readable.fromWeb(response.body as ReadableStream), outgoing);
  } else {
    outgoing.end();
  }
}

function middleware(env: AppBindings): Connect.NextHandleFunction {
  return (request, response, next) => {
    const path = request.url?.split("?", 1)[0];
    if (path !== "/api" && !path?.startsWith("/api/")) return next();
    const forward = async () => sendResponse(request, await app.fetch(toWebRequest(request), env), response);
    void forward().catch((error: unknown) => {
      if (response.headersSent) response.destroy();
      else next(error);
    });
  };
}

export function notionLiteApiPlugin(): Plugin {
  return {
    name: "notion-lite-api",
    configureServer(server) {
      server.middlewares.use(middleware(loadLocalEnv(server.config.root)));
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware(loadLocalEnv(server.config.root)));
    },
  };
}
