import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../server/app";
import { MockStore } from "../../server/mock-store";
import { StoreError } from "../../server/store";
import type { BlockImageResponse, PageDetailResponse, PatchPageResponse, SearchResponse, TreeResponse } from "../../shared/types";

const env = { DEV_ALLOW_MOCK: "true", APP_VERSION: "test-version" };
let app: ReturnType<typeof createApp>;

const request = (path: string, init?: RequestInit) => app.request(`/api${path}`, init, env);
const jsonBody = (value: unknown) => ({ body: JSON.stringify(value), headers: { "Content-Type": "application/json" } });
async function login() {
  const response = await request("/auth/login", { method: "POST", ...jsonBody({ passphrase: "demo" }) });
  expect(response.status).toBe(200);
  return { response, cookie: response.headers.get("Set-Cookie")!.split(";", 1)[0] };
}

function signedRequest(cookie: string, path: string, method = "GET", body?: unknown) {
  const json = body === undefined ? undefined : jsonBody(body);
  return request(path, { method, body: json?.body, headers: { ...json?.headers, Cookie: cookie } });
}

beforeEach(() => { app = createApp(); });

describe("Notion Lite HTTP API", () => {
  it.each([
    ["GET", "/tree"], ["GET", "/search"], ["GET", "/pages/page-todo"], ["POST", "/pages"],
    ["PATCH", "/pages/page-todo"], ["DELETE", "/pages/page-todo"], ["GET", "/blocks/blk-img-expired-demo/image"],
    ["GET", "/blocks/blk-img-steady/image?asset=1"],
  ])("requires login for %s %s", async (method, path) => {
    const response = await request(path, { method });
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("reports health and session state, issues and clears the cookie", async () => {
    const health = await request("/health");
    expect(health.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(await health.json()).toMatchObject({ ok: true, service: "notion-lite", version: "test-version", mode: "mock" });
    expect(await (await request("/auth/status")).json()).toEqual({
      authenticated: false, mode: "mock", configured: true, demoHint: "Local demo workspace — passphrase: demo",
    });
    const { response, cookie } = await login();
    expect(response.headers.get("Set-Cookie")).toBe(`${cookie}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
    expect(await response.json()).toMatchObject({ authenticated: true, mode: "mock", expiresAt: expect.any(String) });
    expect(await (await signedRequest(cookie, "/auth/status")).json()).toMatchObject({ authenticated: true });
    const logout = await signedRequest(cookie, "/auth/logout", "POST");
    expect(await logout.json()).toEqual({ authenticated: false });
    expect(logout.headers.get("Set-Cookie")).toBe("nl_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    expect((await signedRequest("nl_session=", "/tree")).status).toBe(401);
  });

  it("serves the exact hierarchy, sorts naturally and enriches title and recent search", async () => {
    const { cookie } = await login();
    const tree: TreeResponse = await (await signedRequest(cookie, "/tree")).json();
    expect(tree.pageCount).toBe(21);
    expect(tree.inboxPageId).toBe("sec-inbox");
    expect(tree.sections.map(({ title, children }) => [title, children.map((child) => child.title)])).toEqual([
      ["1. Inbox", ["Messages Archive", "Pixel 7 PWA Checklist", "To Do", "Tools", "Unsorted"]],
      ["2. Private", ["Career & Study", "Creds", "Diary", "Dreams", "Reflections"]],
      ["3. Public (CMS)", ["Archive Notes", "Buying Guides", "Essays & Ideas", "Protocols", "Quick Reference", "Skills"]],
    ]);
    expect(tree.flatIndex["page-fast-tools-essay"].pathTitles).toEqual(["3. Public (CMS)", "Essays & Ideas", "Why Fast Tools Change How You Think"]);
    for (const title of ["Entry 10", "Entry 2"]) await signedRequest(cookie, "/pages", "POST", { title });
    const sorted: TreeResponse = await (await signedRequest(cookie, "/tree")).json();
    expect(sorted.sections[0].children.slice(0, 2).map(({ title }) => title)).toEqual(["Entry 2", "Entry 10"]);

    const search: SearchResponse = await (await signedRequest(cookie, "/search?q=%20mechanical%20&limit=1")).json();
    expect(search).toMatchObject({ query: "mechanical", results: [{
      id: "page-keyboards-2026", parentId: "page-buying-guides", sectionTitle: "3. Public (CMS)",
      pathTitles: ["3. Public (CMS)", "Buying Guides", "Mechanical Keyboards 2026"],
    }] });
    const recent: SearchResponse = await (await signedRequest(cookie, "/search?limit=3")).json();
    expect(recent.results).toHaveLength(3);
    const times = recent.results.map(({ lastEditedTime }) => Date.parse(lastEditedTime));
    expect(times).toEqual(times.slice().sort((a, b) => b - a));
  });

  it("captures in Inbox by default, validates the parent, and archives a page", async () => {
    const { cookie } = await login();
    const response = await signedRequest(cookie, "/pages", "POST", { title: "  ", parentId: "", markdown: "# Capture\n\n- [ ] Follow up" });
    expect(response.status).toBe(201);
    const page: PageDetailResponse = await response.json();
    expect(page).toMatchObject({ title: "Untitled", parentId: "sec-inbox", sectionId: "sec-inbox", pathTitles: ["1. Inbox", "Untitled"] });
    expect(page.blocks.map((block) => block.kind === "editable" && block.type)).toEqual(["heading_1", "to_do"]);
    expect((await signedRequest(cookie, "/pages", "POST", { title: "Bad", parentId: "missing" })).status).toBe(404);
    expect((await signedRequest(cookie, `/pages/${page.id}`)).status).toBe(200);
    const deletion = await signedRequest(cookie, `/pages/${page.id}`, "DELETE");
    expect(await deletion.json()).toEqual({ ok: true, id: page.id, archived: true, inTrash: true });
    expect(await (await signedRequest(cookie, `/pages/${page.id}`)).json()).toMatchObject({ code: "NOT_FOUND" });
    expect((await (await signedRequest(cookie, "/tree")).json() as TreeResponse).pageCount).toBe(21);
  });

  it("executes patches with exact stats and preserves opaque blocks around edits", async () => {
    const { cookie } = await login();
    const path = "/pages/page-career-study";
    const before: PageDetailResponse = await (await signedRequest(cookie, path)).json();
    const [above, opaque, below] = before.segments;
    expect(above.kind).toBe("markdown");
    expect(opaque.kind).toBe("opaque");
    const response = await signedRequest(cookie, path, "PATCH", {
      baseBlocks: before.blocks, expectedLastEditedTime: before.lastEditedTime,
      segments: [{ ...above, markdown: "New reading goal" }, opaque, { ...below, markdown: "### Review\n\n---" }],
      markdown: "lower priority fallback",
    });
    expect(response.status).toBe(200);
    const { page, stats }: PatchPageResponse = await response.json();
    expect(stats).toEqual({ unchanged: 0, updated: 1, inserted: 2, deleted: 2, preservedOpaque: 1, apiCalls: 4 });
    expect(page.opaqueBlocks).toEqual(before.opaqueBlocks);
    expect(page.blocks[0].id).toBe(before.blocks[0].id);
    expect(page.blocks[1]).toEqual(before.opaqueBlocks[0]);
    expect(page.markdown).toContain("New reading goal");
    expect(page.markdown).toContain("### Review");

    const unchanged: PatchPageResponse = await (await signedRequest(cookie, path, "PATCH", { markdown: page.markdown })).json();
    expect(unchanged.stats).toMatchObject({ unchanged: 3, apiCalls: 0 });
    expect(unchanged.page.lastEditedTime).toBe(page.lastEditedTime);
    const precedence: PatchPageResponse = await (await signedRequest(cookie, path, "PATCH", { blocks: [], markdown: "ignored" })).json();
    expect(precedence.page.blocks).toEqual(before.opaqueBlocks);
  });

  it("detects newer revisions and uses current blocks when force-overwriting", async () => {
    const { cookie } = await login();
    const path = "/pages/page-creds";
    const original: PageDetailResponse = await (await signedRequest(cookie, path)).json();
    const changed: PatchPageResponse = await (await signedRequest(cookie, path, "PATCH", { title: "Updated title" })).json();
    expect(changed.stats).toMatchObject({ apiCalls: 1, updated: 0, inserted: 0, deleted: 0 });
    expect(changed.page.blocks).toEqual(original.blocks);
    const body = { expectedLastEditedTime: original.lastEditedTime, markdown: "Forced text", baseBlocks: [] };
    const conflict = await signedRequest(cookie, path, "PATCH", body);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ code: "CONFLICT", currentLastEditedTime: changed.page.lastEditedTime });
    const forced: PatchPageResponse = await (await signedRequest(cookie, path, "PATCH", { ...body, forceOverwrite: true })).json();
    expect(forced.page.opaqueBlocks).toEqual(original.opaqueBlocks);
    expect(forced.page.markdown).toContain("Forced text");
  });

  it("seeds every editable block type and keeps long prose in surrogate-safe rich text chunks", async () => {
    const { cookie } = await login();
    const reference: PageDetailResponse = await (await signedRequest(cookie, "/pages/page-quick-ref")).json();
    expect(reference.blocks.flatMap((block) => block.kind === "editable" ? [block.type] : [])).toEqual([
      "heading_1", "heading_2", "heading_3", "paragraph", "bulleted_list_item", "numbered_list_item",
      "to_do", "quote", "divider", "code", "image",
    ]);
    const essay: PageDetailResponse = await (await signedRequest(cookie, "/pages/page-fast-tools-essay")).json();
    const passage = essay.blocks.at(-1);
    expect(passage?.kind).toBe("editable");
    if (passage?.kind !== "editable") throw new Error("Missing essay passage");
    const lengths = passage.richText.map(({ text }) => text.length);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(2000);
    expect(lengths.reduce((sum, length) => sum + length, 0)).toBeGreaterThan(2100);
    expect(essay.blocks[1]).toMatchObject({
      kind: "editable", richText: expect.arrayContaining([
        expect.objectContaining({ text: "A small delay changes what you remember.", annotations: expect.objectContaining({ bold: true, italic: true }) }),
      ]),
    });
  });

  it("recovers an expired image through JSON and redirects to the fresh SVG", async () => {
    const { cookie } = await login();
    const page: PageDetailResponse = await (await signedRequest(cookie, "/pages/page-reflections")).json();
    const [steady, expired] = page.blocks.filter((block) => block.kind === "editable" && block.type === "image");
    expect(steady).toMatchObject({ id: "blk-img-steady" });
    expect(expired).toMatchObject({ id: "blk-img-expired-demo", image: { expiryTime: null } });
    if (steady.kind !== "editable" || expired.kind !== "editable") throw new Error("Missing image fixtures");
    expect((await signedRequest(cookie, steady.image!.url.slice(4))).status).toBe(200);
    const initial = await signedRequest(cookie, expired.image!.url.slice(4));
    expect(initial.status).toBe(403);
    expect(initial.headers.get("Cache-Control")).toBe("private, no-store");
    const path = "/blocks/blk-img-expired-demo/image";
    const refresh: BlockImageResponse = await (await signedRequest(cookie, path)).json();
    expect(refresh).toMatchObject({ sourceType: "file", url: expect.stringMatching(/\?asset=1&token=\d+$/) });
    expect(Date.parse(refresh.expiresAt!)).toBeGreaterThan(Date.now());
    const asset = await signedRequest(cookie, refresh.url.slice(4));
    expect(asset.status).toBe(200);
    expect(asset.headers.get("Cache-Control")).toBe("private, no-store");
    expect(asset.headers.get("Content-Type")).toBe("image/svg+xml");
    expect(await asset.text()).toContain("<svg");
    const redirect = await signedRequest(cookie, `${path}?redirect=1`);
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await signedRequest(cookie, redirect.headers.get("Location")!.slice(4))).status).toBe(200);
    expect((await signedRequest(cookie, "/blocks/blk-tools-bookmark/image")).status).toBe(404);
  });

  it("rejects malformed bodies and maps injected store errors to JSON", async () => {
    class BrokenStore extends MockStore {
      async getTree(): Promise<TreeResponse> { throw new StoreError("NOTION_UPSTREAM_ERROR", "The Notion request failed."); }
    }
    app = createApp({ store: new BrokenStore() });
    const { cookie } = await login();
    expect((await signedRequest(cookie, "/pages", "POST", { title: 7 })).status).toBe(400);
    expect((await signedRequest(cookie, "/pages/page-todo", "PATCH", { blocks: [{ kind: "editable", type: "paragraph" }] })).status).toBe(400);
    expect((await signedRequest(cookie, "/pages/page-todo", "PATCH", { expectedLastEditedTime: "invalid" })).status).toBe(400);
    const upstream = await signedRequest(cookie, "/tree");
    expect(upstream.status).toBe(502);
    expect(await upstream.json()).toEqual({ error: "The Notion request failed.", code: "NOTION_UPSTREAM_ERROR" });
  });
});
