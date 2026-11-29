import "fake-indexeddb/auto";
import { deserialize, serialize } from "node:v8";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalBlocksToSegments, markdownToCanonicalBlocks, segmentsToCanonicalBlocks } from "../../shared/notion-markdown";
import type { PageDetailResponse } from "../../shared/types";
import { api, ApiError } from "../../src/lib/api";
import { clearOfflineStorage, getAllOffline, getOffline, writeOffline } from "../../src/lib/db";
import { WorkspaceSync } from "../../src/lib/sync";
import { makePage, makeTree, newer, stats, timestamp } from "./fixtures";

const original = makePage("note-1");
const segments = (markdown: string) => canonicalBlocksToSegments(markdownToCanonicalBlocks(markdown));
let workspace: WorkspaceSync;

async function hydrate(id: string | null = original.id) {
  await writeOffline([
    { store: "tree", value: { key: "current", data: makeTree(original), cachedAt: timestamp } },
    { store: "pages", value: { ...original, isLocalOnly: false, dirty: false, cachedAt: timestamp } },
  ]);
  await workspace.hydrateFromCache(id);
}

function mockPatch() {
  return vi.spyOn(api, "patchPage").mockImplementation(async (id, input) => ({
    page: { ...makePage(id, input.title, segmentsToCanonicalBlocks(input.segments ?? [], input.baseBlocks)), lastEditedTime: newer },
    stats,
  }));
}

async function settle(promise: Promise<unknown>) {
  await promise;
  await getAllOffline("queue");
}

describe("workspace synchronization", () => {
  beforeEach(() => {
    if (!globalThis.structuredClone) vi.stubGlobal("structuredClone", (value: unknown) => deserialize(serialize(value)));
    window.history.replaceState(null, "", "/");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.spyOn(api, "tree").mockResolvedValue(makeTree(original));
    vi.spyOn(api, "page").mockResolvedValue(original);
    workspace = new WorkspaceSync();
  });

  afterEach(async () => {
    await workspace.reset();
    await clearOfflineStorage();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hydrates the active note without network requests", async () => {
    await hydrate();
    expect(workspace.getSnapshot().page?.markdown).toBe("Original note");
    expect(workspace.getSnapshot().tree?.inboxPageId).toBe("inbox");
    expect(api.page).not.toHaveBeenCalled();
    expect(api.tree).not.toHaveBeenCalled();
  });

  it("debounces two edits into a single patch with the original base and timestamp", async () => {
    const patch = mockPatch();
    await hydrate();
    await workspace.connect();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    workspace.editPage(original.id, { title: "Changed", segments: segments("First") });
    await vi.advanceTimersByTimeAsync(400);
    workspace.editPage(original.id, { segments: segments("Second") });
    await vi.advanceTimersByTimeAsync(699);
    expect(patch).not.toHaveBeenCalled();
    expect(await getOffline("pages", original.id)).toMatchObject({ dirty: true, title: "Changed", markdown: "Second" });
    expect(await getAllOffline("queue")).toEqual([expect.objectContaining({
      baseBlocks: original.blocks, expectedLastEditedTime: original.lastEditedTime,
    })]);
    await vi.advanceTimersByTimeAsync(1);
    await settle(workspace.flushQueue());
    expect(patch).toHaveBeenCalledExactlyOnceWith(original.id, expect.objectContaining({
      title: "Changed", segments: segments("Second"), baseBlocks: original.blocks, expectedLastEditedTime: timestamp,
    }));
    expect(await getOffline("pages", original.id)).toMatchObject({ dirty: false, markdown: "Second" });
  });

  it("coalesces an offline capture and its edits into one create and replaces the active route", async () => {
    await hydrate(null);
    await workspace.connect(false);
    const id = workspace.createPage({ title: "First title", markdown: "Draft" });
    expect(id).toMatch(/^local-[0-9a-f-]{36}$/);
    workspace.editPage(id, { title: "Captured", segments: segments("Updated draft") });
    expect(window.location.pathname).toBe("/p/" + id);
    expect(workspace.getSnapshot().tree?.sections[0].children.some((child) => child.id === id)).toBe(true);
    expect(await getAllOffline("queue")).toEqual([expect.objectContaining({
      kind: "create_page", localId: id, parentId: "inbox", title: "Captured", markdown: "Updated draft",
    })]);
    const remote = makePage("remote-1", "Captured", markdownToCanonicalBlocks("Updated draft"));
    const create = vi.spyOn(api, "createPage").mockResolvedValue(remote);
    vi.mocked(api.tree).mockResolvedValue(makeTree(original, remote));
    vi.mocked(api.page).mockResolvedValue(remote);
    const replace = vi.spyOn(window.history, "replaceState");
    await workspace.connect();
    expect(create).toHaveBeenCalledExactlyOnceWith({ parentId: "inbox", title: "Captured", markdown: "Updated draft", icon: null });
    expect(replace).toHaveBeenCalledWith(null, "", "/p/remote-1");
    expect(window.location.pathname).toBe("/p/remote-1");
    expect(await getOffline("pages", id)).toBeUndefined();
    expect(await getOffline("pages", remote.id)).toMatchObject({ dirty: false, isLocalOnly: false });
    const tree = (await getOffline("tree", "current"))?.data;
    expect(tree?.flatIndex).not.toHaveProperty(id);
    expect(tree?.flatIndex[remote.id]).toMatchObject({ parentId: "inbox" });
    expect(tree?.sections[0].children.map((child) => child.id).sort()).toEqual(["note-1", "remote-1"]);
    expect(await getOffline("meta", "activePageId")).toMatchObject({ value: remote.id });
    expect(await getAllOffline("queue")).toEqual([]);
  });

  it("reloads inactive local drafts and reconciles dependent parents before sending children", async () => {
    await hydrate(null);
    await workspace.connect(false);
    const parent = workspace.createPage({ title: "New folder" });
    const child = workspace.createPage({ parentId: parent, title: "Child" });
    await settle(workspace.saveNow());
    workspace = new WorkspaceSync();
    await workspace.hydrateFromCache(child);
    const folder = makePage("remote-parent", "New folder", []);
    const nested = { ...makePage("remote-child", "Child", []), parentId: folder.id };
    const create = vi.spyOn(api, "createPage").mockResolvedValueOnce(folder).mockResolvedValueOnce(nested);
    const remove = vi.spyOn(api, "deletePage");
    vi.mocked(api.tree).mockResolvedValue(makeTree(original, folder, nested));
    vi.mocked(api.page).mockResolvedValue(nested);
    await workspace.connect();
    expect(create.mock.calls.map(([input]) => input.parentId)).toEqual(["inbox", "remote-parent"]);
    expect(remove).not.toHaveBeenCalled();
    expect(await getOffline("pages", parent)).toBeUndefined();
    expect(await getOffline("pages", child)).toBeUndefined();
    expect(await getOffline("pages", nested.id)).toMatchObject({ parentId: folder.id });
    expect(await getAllOffline("queue")).toEqual([]);
    expect(window.location.pathname).toBe("/p/remote-child");
  });

  it("preserves edits made during a single-flight create and saves them against the remote note", async () => {
    await hydrate(null);
    await workspace.connect(false);
    const id = workspace.createPage({ title: "Draft", markdown: "Sent first" });
    let finish!: (page: PageDetailResponse) => void;
    const create = vi.spyOn(api, "createPage").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    const patch = mockPatch();
    const remote = makePage("remote-1", "Draft", markdownToCanonicalBlocks("Sent first"));
    vi.mocked(api.tree).mockResolvedValue(makeTree(remote));
    vi.mocked(api.page).mockResolvedValue({ ...remote, ...makePage(remote.id, "Draft", markdownToCanonicalBlocks("New draft")) });
    const connection = workspace.connect();
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const inflight = workspace.flushQueue();
    expect(workspace.flushQueue()).toBe(inflight);
    workspace.editPage(id, { segments: segments("New draft") });
    finish(remote);
    await connection;
    await workspace.saveNow();
    expect(patch).toHaveBeenCalledExactlyOnceWith(remote.id, expect.objectContaining({
      segments: segments("New draft"), baseBlocks: remote.blocks,
    }));
    expect(workspace.getSnapshot().page?.markdown).toBe("New draft");
  });

  it("retains 409 conflicts and keeps the draft when an explicit overwrite is sent", async () => {
    await hydrate();
    await workspace.connect();
    const patch = mockPatch().mockRejectedValueOnce(new ApiError(409, {
      error: "Changed elsewhere.", code: "CONFLICT", currentLastEditedTime: newer,
    }));
    workspace.editPage(original.id, { segments: segments("My local copy") });
    await workspace.saveNow();
    expect(workspace.getSnapshot()).toMatchObject({ conflict: true, queued: 1 });
    expect(await getOffline("queue", "patch:" + original.id)).toMatchObject({
      lastError: "CONFLICT", segments: segments("My local copy"), baseBlocks: original.blocks,
    });
    await workspace.retry();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(workspace.getSnapshot().page?.markdown).toBe("My local copy");
    await workspace.keepMine(original.id);
    expect(patch).toHaveBeenLastCalledWith(original.id, expect.objectContaining({ forceOverwrite: true }));
    expect(workspace.getSnapshot()).toMatchObject({ conflict: false, queued: 0 });
  });

  it("renames an uncached page offline and replays only its title after reload", async () => {
    const unopened = makePage("uncached-page", "An unopened page");
    const remote = { ...unopened, title: "New title", lastEditedTime: newer };
    await writeOffline([{ store: "tree", value: { key: "current", data: makeTree(unopened), cachedAt: timestamp } }]);
    await workspace.hydrateFromCache();
    await workspace.connect(false);
    const patch = vi.spyOn(api, "patchPage").mockResolvedValue({ page: remote, stats });
    workspace.renamePage(unopened.id, " New title ");
    expect(workspace.getSnapshot().tree?.flatIndex[unopened.id]).toMatchObject({
      title: "New title", pathTitles: ["1. Inbox", "New title"],
    });
    expect(await getOffline("pages", unopened.id)).toBeUndefined();
    expect(await getOffline("queue", "patch:" + unopened.id)).toMatchObject({ title: "New title" });
    expect(api.page).not.toHaveBeenCalled();
    expect(patch).not.toHaveBeenCalled();

    workspace = new WorkspaceSync();
    await workspace.hydrateFromCache();
    expect(workspace.getSnapshot().tree?.flatIndex[unopened.id].title).toBe("New title");
    vi.mocked(api.tree).mockResolvedValue(makeTree(remote));
    await workspace.connect();
    expect(patch).toHaveBeenCalledExactlyOnceWith(unopened.id, {
      title: "New title", segments: undefined, baseBlocks: undefined,
      expectedLastEditedTime: undefined, forceOverwrite: undefined,
    });
    expect(await getOffline("pages", unopened.id)).toMatchObject({ markdown: unopened.markdown, dirty: false });
    expect(await getAllOffline("queue")).toHaveLength(0);
  });

  it("keeps an offline body edit intact when renaming the same page", async () => {
    await hydrate();
    await workspace.connect(false);
    workspace.editPage(original.id, { segments: segments("Edited content") });
    workspace.renamePage(original.id, "Renamed");
    expect(workspace.getSnapshot().page).toMatchObject({ title: "Renamed", markdown: "Edited content" });
    expect(await getOffline("queue", "patch:" + original.id)).toMatchObject({
      title: "Renamed", segments: segments("Edited content"), expectedLastEditedTime: timestamp,
    });
  });

  it("discards a conflicted draft only after the latest note is fetched successfully", async () => {
    await hydrate();
    await workspace.connect();
    mockPatch().mockRejectedValueOnce(new ApiError(409, { code: "CONFLICT" }));
    workspace.editPage(original.id, { segments: segments("My local copy") });
    await workspace.saveNow();
    vi.mocked(api.page).mockRejectedValueOnce(new Error("Disconnected"));
    await expect(workspace.loadLatest(original.id)).rejects.toThrow("Disconnected");
    expect(workspace.getSnapshot().page?.markdown).toBe("My local copy");
    const latest = makePage(original.id, "Remote title", markdownToCanonicalBlocks("Remote copy"));
    vi.mocked(api.page).mockResolvedValueOnce(latest);
    await workspace.loadLatest(original.id);
    expect(workspace.getSnapshot()).toMatchObject({ conflict: false, queued: 0, page: { markdown: "Remote copy" } });
  });

  it("discards unsent creates locally and replaces pending saved-note edits with a delete", async () => {
    await hydrate();
    await workspace.connect(false);
    const create = vi.spyOn(api, "createPage");
    const remove = vi.spyOn(api, "deletePage").mockResolvedValue({ ok: true, id: original.id, archived: true, inTrash: true });
    const draft = workspace.createPage({ title: "Discard" });
    await workspace.deletePage(draft);
    expect(workspace.getSnapshot().activePageId).toBe("inbox");
    expect(await getOffline("pages", draft)).toBeUndefined();
    expect(await getAllOffline("queue")).toHaveLength(0);
    await workspace.openPage(original.id);
    workspace.editPage(original.id, { title: "Pending" });
    await workspace.deletePage(original.id);
    expect(workspace.getSnapshot().activePageId).toBe("inbox");
    expect(await getAllOffline("queue")).toEqual([expect.objectContaining({ kind: "delete_page", pageId: original.id })]);
    vi.mocked(api.tree).mockResolvedValue(makeTree());
    await workspace.connect();
    expect(create).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledExactlyOnceWith(original.id);
    expect(await getAllOffline("queue")).toEqual([]);
  });
});
