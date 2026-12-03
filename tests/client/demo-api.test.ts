import "fake-indexeddb/auto";
import { deserialize, serialize } from "node:v8";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planBlockPatch, summarizeBlockPatch } from "../../shared/block-diff";
import { markdownToCanonicalBlocks } from "../../shared/notion-markdown";
import { api } from "../../src/lib/api";
import { demoOfflineStorage, privateOfflineStorage } from "../../src/lib/db";
import { getDemoLogs, resetDemoStore, subscribeDemoLog } from "../../src/lib/demo-api";
import { routePageId, WorkspaceSync } from "../../src/lib/sync";

const treeUrl = "/api/tree";
const authUrl = "/api/auth/status";

beforeEach(() => {
  vi.stubEnv("VITE_DEMO_ONLY", "");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  if (!globalThis.structuredClone) vi.stubGlobal("structuredClone", (value: unknown) => deserialize(serialize(value)));
  window.history.replaceState(null, "", "/");
  resetDemoStore();
});

afterEach(async () => {
  await Promise.all([demoOfflineStorage.clearOfflineStorage(), privateOfflineStorage.clearOfflineStorage()]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("demo gate", () => {
  it("keeps a Notion workspace locked and protected with ?demo=1", async () => {
    window.history.replaceState(null, "", "/?demo=1");
    const status = { authenticated: false, configured: true, mode: "notion" };
    const fetch = vi.fn().mockResolvedValueOnce(Response.json(status))
      .mockResolvedValueOnce(Response.json({ code: "UNAUTHORIZED", error: "Unlock to continue." }, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const { api, isDemoMode, setUnauthorizedHandler } = await import("../../src/lib/api");
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    try {
      expect(await api.authStatus()).toEqual(status);
      expect(isDemoMode()).toBe(false);
      await expect(api.tree()).rejects.toMatchObject({ status: 401 });
      expect(onUnauthorized).toHaveBeenCalledOnce();
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([authUrl, treeUrl]);
    } finally {
      setUnauthorizedHandler();
    }
  });

  it("fails closed when the mode probe fails", async () => {
    window.history.replaceState(null, "", "/?demo=1");
    const fetch = vi.fn().mockRejectedValue(new TypeError("Offline"));
    vi.stubGlobal("fetch", fetch);
    const { api, isDemoMode } = await import("../../src/lib/api");
    await expect(api.authStatus()).rejects.toThrow("Offline");
    expect(isDemoMode()).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps ordinary mock mode locked without a query opt-in", async () => {
    const status = { authenticated: false, configured: true, mode: "mock" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(status)));
    const { api, isDemoMode } = await import("../../src/lib/api");
    expect(await api.authStatus()).toEqual(status);
    expect(isDemoMode()).toBe(false);
  });

  it("requests the exact applied plan only for an opted-in inspector", async () => {
    const data = { page: { title: "Saved" }, diff: { counts: { keep: 2, update: 1, create: 0, delete: 0, preserve: 1 }, operations: [] } };
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json(data)));
    vi.stubGlobal("fetch", fetch);
    await api.patchPage("note-1", { title: "Saved" });
    expect(fetch.mock.calls[0][0]).toBe("/api/pages/note-1");
    expect(getDemoLogs()).toEqual([]);
    window.history.replaceState(null, "", "/?inspector=1");
    await api.patchPage("note-1", { title: "Saved" });
    expect(fetch.mock.calls[1][0]).toBe("/api/pages/note-1?inspect=1");
    expect(getDemoLogs()[0]).toMatchObject({ kind: "patch_page", pageId: "note-1", title: "Saved", ...data.diff });
  });

});

describe("static demo workspace", () => {
  beforeEach(() => {
    vi.stubEnv("VITE_DEMO_ONLY", "true");
    window.history.replaceState(null, "", "/notion-lite/");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("The static demo has no API server.")));
  });

  it("opens without a passphrase and serves the tree, search and images from the store", async () => {
    expect(await api.authStatus()).toEqual({ authenticated: true, configured: true, mode: "mock" });
    expect(await api.health()).toMatchObject({ ok: true, mode: "mock" });
    expect(await api.login({ passphrase: "" })).toMatchObject({ authenticated: true, mode: "mock" });
    expect(await api.logout()).toEqual({ authenticated: false });
    expect(await api.tree()).toMatchObject({ inboxPageId: "sec-inbox" });
    expect((await api.search(" Reflections ")).results.map((page) => page.id)).toEqual(["page-reflections"]);
    const page = await api.page("page-reflections");
    for (const [id, label] of [["blk-img-steady", "Weekly review"], ["blk-img-expired-demo", "Revised review cycle"]]) {
      const block = page.blocks.find((item) => item.id === id);
      const image = block?.kind === "editable" ? block.image : undefined;
      expect(image).toMatchObject({ sourceType: "file", expiryTime: null, url: expect.stringMatching(/^data:image\/svg\+xml;charset=utf-8,/) });
      expect(decodeURIComponent(image!.url)).toContain(`<title id="title">${label}</title>`);
      expect(await api.blockImage(id)).toEqual({ blockId: id, url: image!.url, expiresAt: null, sourceType: "file" });
    }
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("logs exact patch steps, retained blocks, failures and CRUD activity", async () => {
    const notify = vi.fn();
    const unsubscribe = subscribeDemoLog(notify);
    try {
      const created = await api.createPage({ title: "Sample", markdown: "Initial note" });
      expect(getDemoLogs()[0]).toMatchObject({ kind: "create_page", pageId: created.id, counts: { create: 1 } });
      const base = await api.page("page-tools");
      const blocks = [
        base.blocks[0], ...markdownToCanonicalBlocks("Edited paragraph\n\n> An inserted quote"), base.blocks.at(-1)!,
      ];
      const updated = await api.patchPage(base.id, { title: "New tools", blocks, expectedLastEditedTime: base.lastEditedTime });
      const expected = summarizeBlockPatch(planBlockPatch(base.blocks, blocks), base.blocks);
      expect(expected.counts).toEqual({ keep: 1, update: 1, create: 1, delete: 2, preserve: 1 });
      expect(updated.stats).toMatchObject({ apiCalls: 5 });
      expect(getDemoLogs()[0]).toMatchObject({ kind: "patch_page", pageId: base.id, title: "New tools", ...expected });
      expect(getDemoLogs()[0].durationMs).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(Date.parse(getDemoLogs()[0].timestamp))).toBe(true);
      await expect(api.patchPage(base.id, { title: "Stale title", expectedLastEditedTime: base.lastEditedTime }))
        .rejects.toMatchObject({ status: 409, code: "CONFLICT" });
      expect(getDemoLogs()[0]).toMatchObject({ kind: "patch_page", error: expect.stringContaining("changed elsewhere") });
      await expect(api.deletePage(created.id)).resolves.toMatchObject({ archived: true });
      await expect(api.page(created.id)).rejects.toMatchObject({ status: 404 });
      expect(getDemoLogs()[0]).toMatchObject({ kind: "delete_page", pageId: created.id, title: "Sample", operations: [] });
      expect(notify).toHaveBeenCalledTimes(4);
    } finally {
      unsubscribe();
    }
  });

  it("retains only the 30 newest mutation events", async () => {
    await Promise.all(Array.from({ length: 32 }, (_, index) => api.createPage({ title: `Note ${index}` })));
    const logs = getDemoLogs();
    expect(logs).toHaveLength(30);
    expect(logs[0].id - logs[29].id).toBe(29);
    expect(new Set(logs.map(({ pageId }) => pageId)).size).toBe(30);
  });

  it("keeps patches, captures and archives queued until the simulation reconnects", async () => {
    const workspace = new WorkspaceSync();
    const stop = workspace.listen();
    const sent = vi.fn();
    const unsubscribe = workspace.subscribe(() => {
      for (const entry of workspace.getSnapshot().queue) if (entry.status === "Sending") sent(entry.kind);
    });
    try {
      await workspace.connect();
      await workspace.openPage("page-tools");
      expect(window.location.pathname).toBe("/notion-lite/");
      expect(window.location.hash).toBe("#/p/page-tools");
      expect(routePageId()).toBe("page-tools");
      await workspace.setSimulatedOffline(true);
      workspace.editPage("page-tools", { title: "Edited offline" });
      const localId = workspace.createPage({ title: "Offline draft", markdown: "Draft" });
      await workspace.deletePage("page-todo");
      window.dispatchEvent(new Event("online"));
      await workspace.retry();
      expect(workspace.getSnapshot()).toMatchObject({ online: false, simulatedOffline: true, queued: 3, cachedPageCount: 2 });
      expect(workspace.getSnapshot().queue).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "patch_page", title: "Edited offline", pageId: "page-tools", status: "Pending" }),
        expect.objectContaining({ kind: "create_page", title: "Offline draft", pageId: localId, status: "Pending" }),
        expect.objectContaining({ kind: "delete_page", title: "To Do", pageId: "page-todo", status: "Pending" }),
      ]));
      expect(await demoOfflineStorage.getAllOffline("queue")).toHaveLength(3);
      expect(await privateOfflineStorage.getAllOffline("queue")).toEqual([]);
      expect(getDemoLogs()).toEqual([]);
      await workspace.setSimulatedOffline(false);
      expect(workspace.getSnapshot()).toMatchObject({ online: true, simulatedOffline: false, queued: 0, cachedPageCount: 2 });
      expect(await demoOfflineStorage.getAllOffline("queue")).toEqual([]);
      const remoteId = workspace.resolvePageId(localId);
      expect(remoteId).not.toBe(localId);
      expect(window.location.hash).toBe("#/p/" + remoteId);
      expect((await api.page(remoteId)).markdown).toBe("Draft");
      expect((await api.page("page-tools")).title).toBe("Edited offline");
      await expect(api.page("page-todo")).rejects.toMatchObject({ status: 404 });
      for (const kind of ["patch_page", "create_page", "delete_page"]) expect(sent).toHaveBeenCalledWith(kind);
    } finally {
      unsubscribe();
      stop();
      await workspace.reset();
    }
  });

  it("resets demo storage, data and telemetry while leaving the private cache intact", async () => {
    const workspace = new WorkspaceSync();
    await privateOfflineStorage.writeOffline([{ store: "meta", value: { key: "keep", value: "private" } }]);
    await workspace.connect();
    const { id } = await api.createPage({ title: "Temporary note" });
    await workspace.openPage(id);
    await workspace.setSimulatedOffline(true);
    workspace.editPage(id, { title: "Queued rename" });
    expect(await demoOfflineStorage.getAllOffline("queue")).toHaveLength(1);
    expect(await demoOfflineStorage.getAllOffline("pages")).toHaveLength(1);
    await workspace.resetDemoWorkspace();
    expect(workspace.getSnapshot()).toMatchObject({
      activePageId: null, queue: [], cachedPageCount: 0, simulatedOffline: false,
      tree: { inboxPageId: "sec-inbox" },
    });
    expect(window.location.hash).toBe("#/");
    expect(await demoOfflineStorage.getAllOffline("queue")).toEqual([]);
    expect(await demoOfflineStorage.getAllOffline("pages")).toEqual([]);
    expect(await privateOfflineStorage.getOffline("meta", "keep")).toMatchObject({ value: "private" });
    expect(getDemoLogs()).toEqual([]);
    await expect(api.page(id)).rejects.toMatchObject({ status: 404 });
  });

  it("drops in-flight work from the old demo store when resetting", async () => {
    const { demoApi } = await import("../../src/lib/demo-api");
    const create = demoApi.createPage({ title: "Discard during reset" });
    resetDemoStore();
    await expect(create).rejects.toMatchObject({ name: "AbortError" });
    expect(getDemoLogs()).toEqual([]);
    expect((await api.search("Discard during reset")).results).toEqual([]);
  });
});

it("opts into the browser mock only after the backend confirms mock mode", async () => {
  vi.resetModules();
  window.history.replaceState(null, "", "/?demo=1");
  const fetch = vi.fn().mockResolvedValue(Response.json({ authenticated: false, configured: true, mode: "mock" }));
  vi.stubGlobal("fetch", fetch);
  const { api, isDemoMode } = await import("../../src/lib/api");
  expect(isDemoMode()).toBe(false);
  expect(await api.authStatus()).toEqual({ authenticated: true, configured: true, mode: "mock" });
  expect(isDemoMode()).toBe(true);
  expect(await api.tree()).toMatchObject({ inboxPageId: "sec-inbox" });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([authUrl]);
});
