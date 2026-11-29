import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../server/app";
import { hasAllowedOrigin, LoginRateLimiter, SESSION_TTL_SECONDS, sessionCookie, signSession, verifyPassphraseConstantTime, verifySession } from "../../server/auth";
import { resolveRuntimeConfig, type AppBindings } from "../../server/env";

const local = { DEV_ALLOW_MOCK: "true" };
const now = Date.UTC(2026, 10, 29);
const config = resolveRuntimeConfig(local);
const sessionRequest = (token: string) => new Request("http://localhost/api/tree", { headers: { Cookie: `other=1; nl_session=${token}` } });

afterEach(() => vi.restoreAllMocks());

describe("sessions", () => {
  it("signs a versioned 30-day payload and rejects tampering, missing cookies, expiry and cross-mode reuse", async () => {
    const { token, payload } = await signSession(config, now);
    const iat = now / 1000;
    expect(payload).toEqual({ v: 1, mode: "mock", iat, exp: iat + SESSION_TTL_SECONDS });
    expect(await verifySession(sessionRequest(token), config, now)).toEqual(payload);
    const [body, signature] = token.split(".");
    const changedSignature = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    for (const changed of [`${body}.${changedSignature}`, `A${body.slice(1)}.${signature}`, `${token}=`, "broken", ""]) {
      expect(await verifySession(sessionRequest(changed), config, now)).toBeNull();
    }
    expect(await verifySession(sessionRequest(token), { ...config, sessionSecret: "rotated" }, now)).toBeNull();
    expect(await verifySession(sessionRequest(token), { ...config, mode: "notion" }, now)).toBeNull();
    expect(await verifySession(sessionRequest(token), config, now + SESSION_TTL_SECONDS * 1000 - 1)).toEqual(payload);
    expect(await verifySession(sessionRequest(token), config, now + SESSION_TTL_SECONDS * 1000)).toBeNull();
    expect(await verifySession(new Request("http://localhost/api/tree"), config, now)).toBeNull();
  });

  it.each([
    ["http://localhost:4173", undefined, false], ["http://127.0.0.1", undefined, false],
    ["http://[::1]", undefined, false], ["https://localhost", undefined, true],
    ["http://localhost", "https", true], ["http://example.test", undefined, true],
  ])("matches login and logout cookie attributes on %s (forwarded %s)", (url, proto, secure) => {
    const request = new Request(url, { headers: proto ? { "X-Forwarded-Proto": proto } : {} });
    const attributes = "; HttpOnly; SameSite=Lax; Path=/; Max-Age=";
    const suffix = secure ? "; Secure" : "";
    expect(sessionCookie(request, "signed-token")).toBe(`nl_session=signed-token${attributes}2592000${suffix}`);
    expect(sessionCookie(request)).toBe(`nl_session=${attributes}0${suffix}`);
  });

  it("compares whole UTF-8 passphrases by digest", async () => {
    const digest = vi.spyOn(crypto.subtle, "digest");
    expect(await verifyPassphraseConstantTime("a🔒Z", "a🔒Z")).toBe(true);
    expect(await verifyPassphraseConstantTime("a🔒Z", "a🔒z")).toBe(false);
    expect(await verifyPassphraseConstantTime("a", "a🔒Z")).toBe(false);
    expect(digest.mock.calls.map(([algorithm]) => algorithm)).toEqual(Array(6).fill("SHA-256"));
  });
});

describe("login lockout", () => {
  it("backs off on the fifth strike, honors Retry-After, and resets after login", async () => {
    let time = now;
    vi.spyOn(Date, "now").mockImplementation(() => time);
    const app = createApp();
    const login = (passphrase: string, ip = "192.0.2.8") => app.request("/api/auth/login", {
      method: "POST", headers: { "CF-Connecting-IP": ip, "X-Forwarded-For": "192.0.2.100" }, body: JSON.stringify({ passphrase }),
    }, local);
    for (let i = 0; i < 5; i++) expect((await login("bad")).status).toBe(401);
    const blocked = await login("demo");
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("5");
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 5 });
    expect((await login("demo", "192.0.2.9")).status).toBe(200);
    time += 5000;
    expect((await login("bad")).status).toBe(401);
    expect((await login("demo")).headers.get("Retry-After")).toBe("10");
    time += 10000;
    expect((await login("demo")).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await login("bad")).status).toBe(401);
    expect((await login("demo")).headers.get("Retry-After")).toBe("5");
  });

  it("expires old failure counts and evicts the oldest of more than 500 clients", () => {
    const limiter = new LoginRateLimiter();
    for (let i = 0; i < 5; i++) limiter.fail("oldest", now);
    expect(limiter.retryAfter("oldest", now)).toBe(5);
    for (let i = 0; i < 500; i++) limiter.fail(`key${i}`, now);
    expect(limiter.retryAfter("oldest", now)).toBe(0);
    for (let i = 0; i < 3; i++) limiter.fail("window", now);
    for (let i = 0; i < 3; i++) limiter.fail("window", now + 900_000);
    expect(limiter.retryAfter("window", now + 900_000)).toBe(0);
  });
});

describe("CSRF guard", () => {
  it.each([
    [{}, true], [{ "Sec-Fetch-Site": "none" }, true], [{ Origin: "https://site.test", "Sec-Fetch-Site": "same-origin" }, true],
    [{ "Sec-Fetch-Site": "same-site", Origin: "https://site.test" }, false], [{ "Sec-Fetch-Site": "cross-site" }, false],
    [{ Origin: "null" }, false], [{ Origin: "https://outside.test", Referer: "https://site.test/page" }, false],
    [{ Referer: "https://site.test/page?param=1" }, true], [{ Referer: "not-a-url" }, false],
    [{ Origin: "https://proxy.test", Host: "proxy.test", "X-Forwarded-Proto": "https" }, true],
  ])("checks fetch metadata and origin headers %#", (headers, allowed) => {
    expect(hasAllowedOrigin(new Request("https://site.test", { headers: headers as HeadersInit }))).toBe(allowed);
  });

  it("rejects cross-origin authentication and page mutations", async () => {
    const app = createApp();
    const attempts = [["POST", "auth/login"], ["POST", "auth/logout"], ["POST", "pages"], ["PATCH", "pages/one"], ["DELETE", "pages/one"]];
    for (const [method, path] of attempts) {
      const response = await app.request(`/api/${path}`, { method, headers: { "Sec-Fetch-Site": "cross-site" } }, local);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "FORBIDDEN_ORIGIN" });
    }
  });
});

describe("runtime configuration", () => {
  it("accepts CRLF-terminated bindings for login and session verification without trimming other whitespace", async () => {
    const passphrase = "  private note\nphrase ";
    const sessionSecret = "  test signing\r\n secret ";
    const clean = { NOTION_MODE: "mock", APP_PASSPHRASE: passphrase, SESSION_SECRET: sessionSecret };
    const env = { ...clean, APP_PASSPHRASE: passphrase + "\r\n", SESSION_SECRET: sessionSecret + "\r\n\n" };
    expect(resolveRuntimeConfig(env)).toMatchObject({ configured: true, passphrase, sessionSecret });

    const app = createApp();
    const login = await app.request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ passphrase }),
    }, env);
    expect(login.status).toBe(200);
    const cookie = login.headers.get("Set-Cookie")!.split(";", 1)[0];
    const status = await app.request("/api/auth/status", { headers: { Cookie: cookie } }, clean);
    expect(await status.json()).toMatchObject({ authenticated: true });
  });

  const incomplete: [AppBindings, "mock" | "notion"][] = [
    [{}, "notion"], [{ NOTION_TOKEN: "token", APP_PASSPHRASE: "pass" }, "notion"],
    [{ NOTION_MODE: "mock" }, "mock"], [{ NOTION_MODE: "mock", DEV_ALLOW_MOCK: "false", SESSION_SECRET: "secret" }, "mock"],
    [{ NOTION_TOKEN: "token", DEV_ALLOW_MOCK: "true" }, "notion"],
    [{ ...local, APP_PASSPHRASE: "\r\n" }, "mock"],
    [{ NOTION_MODE: "mock", APP_PASSPHRASE: "pass", SESSION_SECRET: "\r\n" }, "mock"],
  ];

  it.each(incomplete)("fails closed when required settings are absent %#", async (env, mode) => {
    const storeFactory = vi.fn();
    const app = createApp({ storeFactory });
    const status = await app.request("/api/auth/status", {}, env);
    expect(await status.json()).toEqual({ authenticated: false, mode, configured: false });
    for (const [method, path] of [["POST", "auth/login"], ["GET", "tree"], ["GET", "pages/foo"]]) {
      const response = await app.request(`/api/${path}`, { method }, env);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "MISCONFIGURED" });
    }
    expect(storeFactory).not.toHaveBeenCalled();
  });

  it("shows a hint only for local mock mode with the demo passphrase", () => {
    expect(resolveRuntimeConfig(local)).toMatchObject({ mode: "mock", configured: true, demoHint: "Local demo workspace — passphrase: demo" });
    expect(resolveRuntimeConfig({ ...local, NOTION_TOKEN: "token", NOTION_MODE: "mock" }).demoHint).toBeDefined();
    expect(resolveRuntimeConfig({ ...local, APP_PASSPHRASE: "test-passphrase" }).demoHint).toBeUndefined();
    const production = resolveRuntimeConfig({ NOTION_MODE: "mock", APP_PASSPHRASE: "demo", SESSION_SECRET: "test-secret" });
    expect(production.configured).toBe(true);
    expect(production.demoHint).toBeUndefined();
  });
});
