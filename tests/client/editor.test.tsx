import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalBlocksToSegments, markdownToCanonicalBlocks, segmentsToCanonicalBlocks } from "../../shared/notion-markdown";
import type { EditableBlock, OpaqueBlock } from "../../shared/types";
import { NoteEditor } from "../../src/components/NoteEditor";
import { NotionImage } from "../../src/components/NotionImage";
import { makePage, timestamp } from "./fixtures";

const noOp = () => {};
const asyncNoOp = async () => {};
const common = {
  conflict: false, onOpenPage: noOp, onEnterEdit: noOp, onDone: noOp,
  onLoadLatest: asyncNoOp, onKeepMine: asyncNoOp,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("note editor", () => {
  it("edits Markdown around an untouched preserved block in its original position", () => {
    const preserved: OpaqueBlock = {
      kind: "opaque", id: "opaque-a", notionType: "child_database", title: "Study & Reading Tracker",
      hasChildren: true, reason: "structural",
    };
    const page = makePage("page", "Study", [
      ...markdownToCanonicalBlocks("Before"), preserved, ...markdownToCanonicalBlocks("After"),
    ]);
    const edit = vi.fn();
    render(<NoteEditor page={page} editing onEdit={edit} {...common} />);
    expect(screen.getByText("Database")).toBeTruthy();
    expect(screen.getByText(preserved.title!)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: "Markdown segment 1" }), { target: { value: "Changed before" } });
    const [patch] = edit.mock.lastCall!;
    expect(patch.segments[1].block).toBe(preserved);
    const rebuilt = segmentsToCanonicalBlocks(patch.segments, page.blocks);
    expect(rebuilt[1]).toBe(preserved);
    expect(rebuilt[2]).toMatchObject({ kind: "editable", richText: [expect.objectContaining({ text: "After" })] });
    expect(screen.getByRole("textbox", { name: "Markdown segment 2" })).toHaveProperty("value", "After");
  });

  it("toggles a Read-mode checklist item and persists it in the updated Markdown segments", () => {
    const initial = makePage("todo", "To Do", markdownToCanonicalBlocks("- [ ] Pack charger"));
    const save = vi.fn();
    function Editor() {
      const [page, setPage] = useState(initial);
      return <NoteEditor page={page} editing={false} onEdit={({ blocks }) => {
        if (!blocks) return;
        const segments = canonicalBlocksToSegments(blocks);
        save(segments);
        setPage({ ...page, blocks, segments });
      }} {...common} />;
    }
    render(<Editor />);
    const checkbox = screen.getByRole("checkbox", { name: "Pack charger" });
    expect(checkbox).toHaveProperty("checked", false);
    fireEvent.click(checkbox);
    expect(checkbox).toHaveProperty("checked", true);
    expect(save).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ markdown: "- [x] Pack charger" })]);
  });

  it("formats the selection without taking focus from the Markdown input", async () => {
    function Editor() {
      const [page, setPage] = useState(makePage("page"));
      return <NoteEditor page={page} editing onEdit={(edit) => setPage({ ...page, ...edit })} {...common} />;
    }
    render(<Editor />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Markdown" });
    input.focus();
    input.setSelectionRange(0, 8);
    const bold = screen.getByRole("button", { name: "Bold" });
    expect(fireEvent.pointerDown(bold)).toBe(false);
    fireEvent.click(bold);
    await waitFor(() => expect(input.selectionStart).toBe(2));
    expect(input.value).toBe("**Original** note");
    expect(input.selectionEnd).toBe(10);
    expect(document.activeElement).toBe(input);
  });
});

describe("Notion images", () => {
  const block: EditableBlock = {
    id: "image-1", kind: "editable", type: "image", richText: [],
    image: { sourceType: "file", url: "/api/mock/expired.png", expiryTime: null, caption: [] },
  };

  function mockRefresh() {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      blockId: block.id, url: "/api/mock/fresh.png", expiresAt: null, sourceType: "file",
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it("recovers once from an expired URL load error using the block endpoint", async () => {
    const fetch = mockRefresh();
    render(<NotionImage source="notion-block-image://image-1" blocks={[block]} caption="Notebook photo" />);
    const initial = screen.getByAltText("Notebook photo");
    expect(initial.getAttribute("src")).toBe("/api/mock/expired.png");
    fireEvent.error(initial); // The browser exposes an HTTP 403 as an image error event.
    await waitFor(() => expect(screen.getByAltText("Notebook photo").getAttribute("src")).toBe("/api/mock/fresh.png"));
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/blocks/image-1/image", expect.objectContaining({
      credentials: "same-origin",
    }));
    fireEvent.error(screen.getByAltText("Notebook photo"));
    expect(screen.getByText("Image unavailable")).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("refreshes an expired cached image before assigning its old URL", async () => {
    const fetch = mockRefresh();
    const expired = { ...block, image: { ...block.image!, expiryTime: timestamp } };
    render(<NotionImage source="notion-block-image://image-1" blocks={[expired]} />);
    expect(screen.queryByAltText("Note image")).toBeNull();
    expect((await screen.findByAltText("Note image")).getAttribute("src")).toBe("/api/mock/fresh.png");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
