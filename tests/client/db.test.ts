import "fake-indexeddb/auto";
import { deserialize, serialize } from "node:v8";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearOfflineStorage, getAllOffline, getOffline, writeOffline } from "../../src/lib/db";
import { makePage, makeTree, timestamp } from "./fixtures";

const page = { ...makePage("note-1"), isLocalOnly: false, dirty: false, cachedAt: timestamp };
const tree = makeTree(page);
const mutation = { queueId: "delete:note-1", kind: "delete_page", pageId: "note-1", updatedAt: timestamp, attempts: 0 } as const;

async function seed() {
  return writeOffline([
    { store: "tree", value: { key: "current", data: tree, cachedAt: timestamp } },
    { store: "pages", value: page },
    { store: "queue", value: mutation },
    { store: "meta", value: { key: "activePageId", value: page.id } },
  ]);
}

describe("offline database", () => {
  beforeEach(() => {
    if (!globalThis.structuredClone) vi.stubGlobal("structuredClone", (value: unknown) => deserialize(serialize(value)));
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await clearOfflineStorage();
  });

  it("writes and retrieves tree, pages, queue and metadata in one transaction", async () => {
    expect(await seed()).toBe(true);
    expect((await getOffline("tree", "current"))?.data).toEqual(tree);
    expect(await getOffline("pages", page.id)).toEqual(page);
    expect(await getAllOffline("queue")).toEqual([mutation]);
    expect(await getOffline("meta", "activePageId")).toEqual({ key: "activePageId", value: page.id });
    await writeOffline([{ store: "queue", remove: mutation.queueId }]);
    expect(await getAllOffline("queue")).toEqual([]);
  });

  it("deletes the database and its four stores on sign out", async () => {
    await seed();
    expect((await indexedDB.databases()).map(({ name }) => name)).toContain("notion-lite");
    await clearOfflineStorage();
    expect(await indexedDB.databases()).toEqual([]);
    const records = await Promise.all([
      getAllOffline("tree"), getAllOffline("pages"), getAllOffline("queue"), getAllOffline("meta"),
    ]);
    expect(records).toEqual([[], [], [], []]);
  });

  it("uses temporary memory when IndexedDB is unavailable and purges it too", async () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(await seed()).toBe(false);
    expect(await getOffline("pages", page.id)).toEqual(page);
    expect(await getAllOffline("queue")).toHaveLength(1);
    await clearOfflineStorage();
    expect(await getAllOffline("pages")).toEqual([]);
    expect(await getAllOffline("queue")).toEqual([]);
  });
});
