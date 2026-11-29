import type { AppMode } from "../shared/types";
import type { RuntimeConfig } from "./env";

export const SESSION_COOKIE = "nl_session";
export const SESSION_TTL_SECONDS = 2_592_000;
const encoder = new TextEncoder();

export interface SessionPayload {
  v: 1;
  iat: number;
  exp: number;
  mode: AppMode;
}

function encodeBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const bytes = Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
  if (encodeBase64Url(bytes) !== value) throw new TypeError("Noncanonical token encoding");
  return bytes;
}

function sessionKey(secret: string, usage: "sign" | "verify") {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signSession(config: RuntimeConfig, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const payload: SessionPayload = { v: 1, iat, exp: iat + SESSION_TTL_SECONDS, mode: config.mode };
  const encoded = encodeBase64Url(encoder.encode(JSON.stringify(payload)));
  const signature = await crypto.subtle.sign("HMAC", await sessionKey(config.sessionSecret, "sign"), encoder.encode(encoded));
  return { token: `${encoded}.${encodeBase64Url(new Uint8Array(signature))}`, payload };
}

export async function verifySession(request: Request, config: RuntimeConfig, now = Date.now()): Promise<SessionPayload | null> {
  if (!config.configured) return null;
  const token = request.headers.get("Cookie")?.match(/(?:^|;\s*)nl_session=([^;]*)/)?.[1];
  const parts = token?.match(/^([\w-]{1,256})\.([\w-]{43})$/);
  if (!parts) return null;

  const [, body, signature] = parts;
  try {
    const valid = await crypto.subtle.verify(
      "HMAC", await sessionKey(config.sessionSecret, "verify"), decodeBase64Url(signature), encoder.encode(body),
    );
    if (!valid) return null;
    const payload: SessionPayload = JSON.parse(new TextDecoder().decode(decodeBase64Url(body)));
    const nowSeconds = Math.floor(now / 1000);
    if (payload.v !== 1 || payload.mode !== config.mode || !Number.isSafeInteger(payload.iat)
      || payload.iat > nowSeconds || payload.exp !== payload.iat + SESSION_TTL_SECONDS || payload.exp <= nowSeconds) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function sessionCookie(request: Request, token = ""): string {
  const url = new URL(request.url);
  const secure = url.protocol === "https:" || request.headers.get("X-Forwarded-Proto") === "https"
    || !LOOPBACK_HOSTS.has(url.hostname);
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${token ? SESSION_TTL_SECONDS : 0}${secure ? "; Secure" : ""}`;
}

export async function verifyPassphraseConstantTime(provided: string, expected: string): Promise<boolean> {
  const [actual, reference] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(provided)),
    crypto.subtle.digest("SHA-256", encoder.encode(expected)),
  ]);
  const a = new Uint8Array(actual);
  const b = new Uint8Array(reference);
  let diff = 0;
  for (let index = 0; index < 32; index++) diff |= a[index] ^ b[index];
  return diff === 0;
}

interface LoginAttemptState {
  windowStart: number;
  failures: number;
  lockedUntil: number;
}

export class LoginRateLimiter {
  private readonly attempts = new Map<string, LoginAttemptState>();

  private state(key: string, now: number) {
    const state = this.attempts.get(key);
    if (state && now - state.windowStart >= 900_000 && now >= state.lockedUntil) {
      this.attempts.delete(key);
      return undefined;
    }
    return state;
  }

  retryAfter(key: string, now = Date.now()): number {
    const state = this.state(key, now);
    return state ? Math.max(0, Math.ceil((state.lockedUntil - now) / 1000)) : 0;
  }

  fail(key: string, now = Date.now()): void {
    const state = this.state(key, now) ?? { windowStart: now, failures: 0, lockedUntil: 0 };
    state.failures++;
    if (state.failures >= 5) state.lockedUntil = now + 1000 * Math.min(300, 5 * 2 ** (state.failures - 5));
    if (!this.attempts.has(key) && this.attempts.size >= 500) {
      const oldest = this.attempts.keys().next();
      if (!oldest.done) this.attempts.delete(oldest.value);
    }
    this.attempts.set(key, state);
  }

  clear(key: string): void {
    this.attempts.delete(key);
  }
}

export function loginClientKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP")?.trim()
    || request.headers.get("X-Forwarded-For")?.split(",", 1)[0].trim() || "local";
}

export function hasAllowedOrigin(request: Request): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("Origin");
  const referer = request.headers.get("Referer");
  if (origin === null && referer === null) return true;

  const proto = request.headers.get("X-Forwarded-Proto");
  const host = request.headers.get("Host");
  try {
    const expected = host && (proto === "http" || proto === "https")
      ? new URL(`${proto}://${host}`).origin : new URL(request.url).origin;
    return origin !== null ? origin === expected : new URL(referer!).origin === expected;
  } catch {
    return false;
  }
}
