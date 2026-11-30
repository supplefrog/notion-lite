import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientOptions, PageObjectResponse } from "@notionhq/client";
import { NotionStore } from "../../server/notion-store";
import { markdownToEditableBlocks } from "../../shared/notion-markdown";

const sdk = vi.hoisted(() => ({
  construct: vi.fn(), search: vi.fn(), retrievePage: vi.fn(), createPage: vi.fn(), updatePage: vi.fn(),
  list: vi.fn(), append: vi.fn(), updateBlock: vi.fn(), deleteBlock: vi.fn(), retrieveBlock: vi.fn(),
}));

vi.mock("@notionhq/client", () => ({
  Client: class {
    constructor(options: ClientOptions) { sdk.construct(options); }
    search = sdk.search;
    pages = { retrieve: sdk.retrievePage, create: sdk.createPage, update: sdk.updatePage };
    blocks = { retrieve: sdk.retrieveBlock, update: sdk.updateBlock, delete: sdk.deleteBlock, children: { list: sdk.list, append: sdk.append } };
  },
}));

const edited = "2026-11-25T08:00:00.000Z";
function page(id: string, title = id, parent: PageObjectResponse["parent"] = { type: "workspace", workspace: true }, inTrash = false) {
  return {
    object: "page", id, parent, created_time: edited, last_edited_time: edited, in_trash: inTrash,
    icon: null, url: `https://www.notion.so/${id}`, properties: { Name: { type: "title", title: [{ plain_text: title }] } },
  };
}

function list<T>(results: T[], cursor: string | null = null) {
  return { results, has_more: cursor !== null, next_cursor: cursor };
}

function paragraph(id: string, content: string, hasChildren = false) {
  return { id, type: "paragraph", has_children: hasChildren, paragraph: { rich_text: [{ plain_text: content }] } };
}

beforeEach(() => {
  for (const mock of Object.values(sdk)) mock.mockReset();
  sdk.retrievePage.mockImplementation(async ({ page_id }) => page(page_id));
  sdk.list.mockResolvedValue(list([]));
  sdk.search.mockResolvedValue(list([]));
  sdk.append.mockImplementation(async ({ children }) => list(children.map((_: unknown, i: number) => ({ id: `new-${sdk.append.mock.calls.length}-${i}` }))));
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("Notion adapter", () => {
  it("pins the API version and looks up the current global fetch when called", async () => {
    new NotionStore("test-token");
    expect(sdk.construct).toHaveBeenCalledWith(expect.objectContaining({ auth: "test-token", notionVersion: "2026-03-11", retry: false }));
    const [[options]] = sdk.construct.mock.calls;
    const fetch = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    const init = { method: "POST" };
    await options.fetch("https://api.notion.com/v1/search", init);
    expect(fetch).toHaveBeenCalledWith("https://api.notion.com/v1/search", init);
  });

  it("paginates search and keeps inaccessible-parent, database and data-source pages visible", async () => {
    sdk.search.mockResolvedValueOnce(list([
      page("root", "1. Inbox"), page("ten", "Note 10", { type: "page_id", page_id: "root" }),
      page("missing", "Missing parent", { type: "page_id", page_id: "no-access" }),
      page("trashed", "Trash", undefined, true),
    ], "more")).mockResolvedValueOnce(list([
      page("two", "Note 2", { type: "block_id", block_id: "root" }),
      page("database", "Database note", { type: "database_id", database_id: "db" }),
      page("source", "Data source note", { type: "data_source_id", data_source_id: "ds", database_id: "db" }),
    ]));
    const tree = await new NotionStore("test-token", "two").getTree();
    const args = { filter: { value: "page", property: "object" }, page_size: 100 };
    expect(sdk.search.mock.calls).toEqual([[args], [{ ...args, start_cursor: "more" }]]);
    expect(tree.pageCount).toBe(6);
    expect(tree.inboxPageId).toBe("two");
    expect(tree.sections[0].children.map(({ id }) => id)).toEqual(["two", "ten"]);
    expect(tree.sections.map(({ id }) => id)).toEqual(["root", "source", "database", "missing"]);
    expect(tree.flatIndex.two.pathTitles).toEqual(["1. Inbox", "Note 2"]);
  });

  it("uses title search and enriches results from the unfiltered parents", async () => {
    const child = page("note", "A guide", { type: "page_id", page_id: "root" });
    const other = { ...page("recent", "Recently edited"), last_edited_time: "2026-11-28T08:00:00.000Z" };
    sdk.search.mockResolvedValueOnce(list([page("root", "Guides"), other, child]))
      .mockResolvedValueOnce(list([child]))
      .mockResolvedValueOnce(list([child, other]));
    const store = new NotionStore("test-token");
    expect(await store.search("guide", 1)).toMatchObject({ results: [{ id: "note", sectionTitle: "Guides", pathTitles: ["Guides", "A guide"] }] });
    expect(sdk.search).toHaveBeenNthCalledWith(2, expect.objectContaining({ query: "guide" }));
    expect((await store.search("", 1)).results.map(({ id }) => id)).toEqual(["recent"]);
  });

  it.each([
    { icon: { type: "emoji", emoji: "📥" }, expected: "📥" },
    { icon: { type: "icon", icon: { name: "inbox", color: "gray" } }, expected: "https://www.notion.so/icons/inbox_gray.svg" },
    { icon: { type: "icon", icon: { name: "file/archive" } }, expected: "https://www.notion.so/icons/file%2Farchive_gray.svg" },
    { icon: { type: "icon", icon: { name: "check mark", color: "light blue" } },
      expected: "https://www.notion.so/icons/check%20mark_light%20blue.svg" },
    { icon: { type: "icon", icon: {} }, expected: null },
    { icon: { type: "external", external: { url: "https://example.com/icon.svg" } }, expected: "https://example.com/icon.svg" },
    { icon: { type: "file", file: { url: "https://example.com/icon.png?expired=1", expiry_time: "2000-01-01T00:00:00Z" } },
      expected: "https://example.com/icon.png?expired=1" },
    { icon: { type: "custom_emoji", custom_emoji: { url: "https://example.com/emoji.png" } },
      expected: "https://example.com/emoji.png" },
  ])("maps $icon.type icons in navigation, search and page details ($expected)", async ({ icon, expected }) => {
    const entry = { ...page("note"), icon };
    sdk.search.mockResolvedValue(list([entry]));
    sdk.retrievePage.mockResolvedValue(entry);
    const store = new NotionStore("test-token");
    expect((await store.getTree()).sections[0].icon).toBe(expected);
    expect((await store.search("", 1)).results[0].icon).toBe(expected);
    expect((await store.getPage("note")).icon).toBe(expected);
  });

  it("reads page metadata and every block cursor and computes its ancestry", async () => {
    sdk.retrievePage.mockResolvedValueOnce(page("note", "Notes", { type: "page_id", page_id: "root" }))
      .mockResolvedValueOnce(page("root", "1. Inbox"));
    sdk.list.mockResolvedValueOnce(list([paragraph("text", "First")], "blocks-next"))
      .mockResolvedValueOnce(list([paragraph("nested", "Nested", true), paragraph("end", "Last")]));
    const detail = await new NotionStore("test-token").getPage("note");
    expect(sdk.list.mock.calls).toEqual([[{ block_id: "note", page_size: 100 }], [{ block_id: "note", page_size: 100, start_cursor: "blocks-next" }]]);
    expect(detail).toMatchObject({ pathTitles: ["1. Inbox", "Notes"], parentId: "root", sectionId: "root" });
    expect(detail.segments.map(({ kind }) => kind)).toEqual(["markdown", "opaque", "markdown"]);
    expect(detail.markdown).toBe("First\n\n<!-- notion-opaque:nested:paragraph -->\n\nLast");
  });

  it("creates in Inbox, batches the remaining children at end and archives with in_trash", async () => {
    sdk.search.mockResolvedValueOnce(list([page("root", "1. Inbox")]));
    sdk.createPage.mockResolvedValue(page("created"));
    const store = new NotionStore("test-token");
    const markdown = Array.from({ length: 201 }, (_, index) => `- Item ${index}`).join("\n");
    expect((await store.createPage({ title: "  New note ", markdown })).id).toBe("created");
    expect(sdk.createPage).toHaveBeenCalledWith(expect.objectContaining({ parent: { page_id: "root" }, properties: {
      title: { type: "title", title: [{ type: "text", text: { content: "New note" } }] },
    } }));
    expect(sdk.createPage.mock.calls[0][0].children).toHaveLength(100);
    expect(sdk.append.mock.calls.map(([args]) => [args.block_id, args.position, args.children.length])).toEqual([
      ["created", { type: "end" }, 100], ["created", { type: "end" }, 1],
    ]);
    expect(await store.deletePage("created")).toEqual({ ok: true, id: "created", archived: true, inTrash: true });
    expect(sdk.updatePage).toHaveBeenCalledExactlyOnceWith({ page_id: "created", in_trash: true });
  });

  it("rejects invalid or inaccessible explicit parents without creating a note", async () => {
    sdk.retrievePage.mockRejectedValueOnce({ status: 400, code: "validation_error" })
      .mockRejectedValueOnce({ status: 404, code: "object_not_found" });
    const store = new NotionStore("test-token");
    for (const parentId of ["invalid", "inaccessible"]) {
      await expect(store.createPage({ title: "New note", parentId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    expect(sdk.createPage).not.toHaveBeenCalled();
    expect(sdk.search).not.toHaveBeenCalled();
  });

  it("updates first, resolves start and after-block batches, and deletes only live editable blocks", async () => {
    const anchored = { id: "opaque", type: "callout", has_children: false, callout: { rich_text: [{ plain_text: "Keep" }] } };
    sdk.list.mockResolvedValueOnce(list([paragraph("first", "Change me"), anchored, paragraph("delete", "Replace me")]));
    const store = new NotionStore("test-token");
    const tail = Array.from({ length: 101 }, (_, index) => `- Item ${index}`).join("\n");
    const { stats } = await store.patchPage("note", {
      markdown: `## Insert above\n\nEdited text\n\n<!-- notion-opaque:opaque:callout -->\n\n${tail}`,
      baseBlocks: [{ id: "opaque", ...markdownToEditableBlocks("Forged editable snapshot")[0] },
        { id: "outside-page", ...markdownToEditableBlocks("Other page")[0] }],
    });
    expect(sdk.updateBlock).toHaveBeenCalledExactlyOnceWith({ block_id: "first", paragraph: expect.any(Object) });
    expect(sdk.append.mock.calls.map(([args]) => [args.position, args.children.length])).toEqual([
      [{ type: "start" }, 1], [{ type: "after_block", after_block: { id: "opaque" } }, 100],
      [{ type: "after_block", after_block: { id: "new-2-99" } }, 1],
    ]);
    expect(sdk.deleteBlock).toHaveBeenCalledExactlyOnceWith({ block_id: "delete" });
    expect(sdk.updateBlock.mock.invocationCallOrder[0]).toBeLessThan(sdk.append.mock.invocationCallOrder[0]);
    expect(sdk.append.mock.invocationCallOrder[2]).toBeLessThan(sdk.deleteBlock.mock.invocationCallOrder[0]);
    expect(stats).toEqual({ unchanged: 0, updated: 1, inserted: 102, deleted: 1, preservedOpaque: 1, apiCalls: 5 });
  });

  it("uses end for the first empty-page insertion and counts write retries", async () => {
    sdk.append.mockRejectedValueOnce({ status: 429, headers: new Headers({ "Retry-After": "0" }) });
    const { stats } = await new NotionStore("test-token").patchPage("note", { markdown: "First paragraph" });
    expect(sdk.append.mock.calls.map(([args]) => args.position)).toEqual([{ type: "end" }, { type: "end" }]);
    expect(stats).toMatchObject({ apiCalls: 2, inserted: 1 });
  });

  it("bounds update and delete concurrency and skips deletes if an insert is unconfirmed", async () => {
    const base = Array.from({ length: 6 }, (_, index) => paragraph(`block-${index}`, `Old paragraph ${index}`));
    const markdown = "First edit\n\nSecond edit\n\nThird edit\n\n# New heading";
    let active = 0;
    let peak = 0;
    const track = async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
    };
    sdk.list.mockResolvedValueOnce(list(base)).mockResolvedValueOnce(list(base));
    sdk.updateBlock.mockImplementation(track);
    sdk.deleteBlock.mockImplementation(track);
    sdk.append.mockResolvedValueOnce(list([]));
    const store = new NotionStore("test-token");
    await expect(store.patchPage("note", { markdown })).rejects.toMatchObject({ code: "NOTION_UPSTREAM_ERROR" });
    expect(sdk.updateBlock).toHaveBeenCalledTimes(3);
    expect(peak).toBe(2);
    expect(sdk.deleteBlock).not.toHaveBeenCalled();

    peak = 0;
    const { stats } = await store.patchPage("note", { markdown: "" });
    expect(stats.deleted).toBe(6);
    expect(sdk.deleteBlock).toHaveBeenCalledTimes(6);
    expect(peak).toBe(2);
  });

  it("checks revision conflicts before reading/mutating blocks and updates the live title property", async () => {
    const store = new NotionStore("test-token");
    await expect(store.patchPage("note", { title: "New", expectedLastEditedTime: "2026-11-24T08:00:00.000Z" }))
      .rejects.toMatchObject({ code: "CONFLICT", currentLastEditedTime: edited });
    expect(sdk.list).not.toHaveBeenCalled();
    expect(sdk.updatePage).not.toHaveBeenCalled();
    const { stats } = await store.patchPage("note", { title: "New", expectedLastEditedTime: "2026-11-24T08:00:00.000Z", forceOverwrite: true });
    expect(sdk.updatePage).toHaveBeenCalledExactlyOnceWith({ page_id: "note", properties: { Name: { type: "title", title: [{ type: "text", text: { content: "New" } }] } } });
    expect(stats).toMatchObject({ apiCalls: 1, inserted: 0, updated: 0, deleted: 0 });
  });

  it("honors Retry-After and stops after three retries", async () => {
    vi.useFakeTimers();
    sdk.search.mockRejectedValue({ status: 429, headers: new Headers({ "Retry-After": "2" }) });
    const result = new NotionStore("test-token").getTree();
    const assertion = expect(result).rejects.toMatchObject({ code: "NOTION_UPSTREAM_ERROR" });
    await vi.advanceTimersByTimeAsync(1999);
    expect(sdk.search).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sdk.search).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4000);
    await assertion;
    expect(sdk.search).toHaveBeenCalledTimes(4);
  });

  it("returns fresh image URLs and rejects non-image blocks", async () => {
    sdk.retrieveBlock.mockResolvedValueOnce({ id: "image", type: "image", image: { type: "file", file: { url: "https://files.test/signed", expiry_time: edited } } })
      .mockResolvedValueOnce({ id: "other", type: "paragraph" });
    const store = new NotionStore("test-token");
    expect(await store.getBlockImage("image")).toEqual({ blockId: "image", expiresAt: edited, url: "https://files.test/signed", sourceType: "file" });
    await expect(store.getBlockImage("other")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(sdk.retrieveBlock.mock.calls).toEqual([[{ block_id: "image" }], [{ block_id: "other" }]]);
  });
});
