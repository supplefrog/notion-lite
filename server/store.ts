import { planBlockPatch } from "../shared/block-diff";
import {
  canonicalBlocksToMarkdown, canonicalBlocksToSegments, markdownToCanonicalBlocks, segmentsToCanonicalBlocks,
} from "../shared/notion-markdown";
import type {
  ApiErrorResponse, BlockImageResponse, BlockInsertPosition, BlockPatchOp, CanonicalBlock, CreatePageRequest,
  DeletePageResponse, PageDetailResponse, PatchPageRequest, PatchPageResponse, SearchResponse, SearchResult,
  TreeFlatEntry, TreeNode, TreeResponse,
} from "../shared/types";

export interface WorkspaceStore {
  getTree(): Promise<TreeResponse>;
  search(query: string, limit?: number): Promise<SearchResponse>;
  getPage(pageId: string): Promise<PageDetailResponse>;
  createPage(input: CreatePageRequest): Promise<PageDetailResponse>;
  patchPage(pageId: string, input: PatchPageRequest, includeDiff?: boolean): Promise<PatchPageResponse>;
  deletePage(pageId: string): Promise<DeletePageResponse>;
  getBlockImage(blockId: string): Promise<BlockImageResponse>;
  renderMockImageAsset?(blockId: string, expired: boolean): Response | null;
}

export class StoreError extends Error {
  constructor(
    readonly code: NonNullable<ApiErrorResponse["code"]>,
    message: string,
    readonly currentLastEditedTime?: string,
  ) {
    super(message);
  }
}

export interface PageMetadata {
  id: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  url: string | null;
  createdTime: string;
  lastEditedTime: string;
}

export function buildTree(pages: PageMetadata[], inboxOverride?: string): TreeResponse {
  const sorted = [...new Map(pages.map((page) => [page.id, page])).values()].sort((a, b) =>
    a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id),
  );
  const ids = new Set(sorted.map(({ id }) => id));
  const children = new Map<string | null, PageMetadata[]>();
  for (const page of sorted) {
    const parentId = page.parentId && ids.has(page.parentId) ? page.parentId : null;
    const siblings = children.get(parentId) ?? [];
    siblings.push(page);
    children.set(parentId, siblings);
  }

  const index = new Map<string, TreeFlatEntry>();
  function visit(page: PageMetadata, parent?: TreeFlatEntry): TreeNode {
    const entry: TreeFlatEntry = {
      id: page.id, title: page.title, icon: page.icon, lastEditedTime: page.lastEditedTime,
      parentId: parent?.id ?? null,
      sectionId: parent?.sectionId ?? page.id,
      sectionTitle: parent?.sectionTitle ?? page.title,
      pathTitles: [...(parent?.pathTitles ?? []), page.title],
    };
    index.set(page.id, entry);
    return {
      id: entry.id, title: entry.title, icon: entry.icon, lastEditedTime: entry.lastEditedTime,
      parentId: entry.parentId, sectionId: entry.sectionId, isSection: !parent,
      children: (children.get(page.id) ?? []).filter(({ id }) => !index.has(id)).map((child) => visit(child, entry)),
    };
  }

  const sections = (children.get(null) ?? []).map((page) => visit(page));
  // A malformed parent cycle has no root. Keep its reachable pages visible.
  for (const page of sorted) if (!index.has(page.id)) sections.push(visit(page));
  const inboxPageId = (inboxOverride && index.has(inboxOverride) ? inboxOverride : undefined)
    ?? sections.find(({ title }) => /^(1\.\s*)?inbox$/i.test(title.trim()))?.id
    ?? sorted.find(({ title }) => /inbox/i.test(title))?.id
    ?? sections[0]?.id ?? "";

  return { sections, flatIndex: Object.fromEntries(index), inboxPageId, pageCount: index.size, syncedAt: new Date().toISOString() };
}

export function searchResult(entry: TreeFlatEntry): SearchResult {
  return {
    id: entry.id, title: entry.title, icon: entry.icon, parentId: entry.parentId,
    sectionTitle: entry.sectionTitle, pathTitles: entry.pathTitles, lastEditedTime: entry.lastEditedTime,
  };
}

export function newestFirst(a: { lastEditedTime: string }, b: { lastEditedTime: string }): number {
  return Date.parse(b.lastEditedTime) - Date.parse(a.lastEditedTime);
}

export function pageDetail(
  metadata: PageMetadata,
  blocks: CanonicalBlock[],
  location: Pick<TreeFlatEntry, "parentId" | "sectionId" | "pathTitles">,
): PageDetailResponse {
  return {
    ...metadata, ...location, blocks, segments: canonicalBlocksToSegments(blocks),
    markdown: canonicalBlocksToMarkdown(blocks), opaqueBlocks: blocks.filter((block) => block.kind === "opaque"),
    syncedAt: new Date().toISOString(),
  };
}

export function normalizedTitle(title: string): string {
  return title.trim() || "Untitled";
}

export function checkConflict(lastEditedTime: string, input: PatchPageRequest): void {
  if (input.expectedLastEditedTime && input.forceOverwrite !== true
    && Date.parse(lastEditedTime) > Date.parse(input.expectedLastEditedTime)) {
    throw new StoreError("CONFLICT", "This note changed elsewhere since your last sync.", lastEditedTime);
  }
}

export function planPagePatch(liveBlocks: CanonicalBlock[], input: PatchPageRequest) {
  // Only the live page can identify which blocks are editable and belong to it.
  const target = input.blocks ?? (input.segments ? segmentsToCanonicalBlocks(input.segments, liveBlocks)
    : input.markdown === undefined ? undefined : markdownToCanonicalBlocks(input.markdown, liveBlocks));
  if (target) return planBlockPatch(liveBlocks, target);

  const unchanged = liveBlocks.filter((block) => block.kind === "editable").length;
  return {
    ops: [],
    stats: { unchanged, updated: 0, inserted: 0, deleted: 0, preservedOpaque: liveBlocks.length - unchanged },
  };
}

export function insertPosition(
  op: Extract<BlockPatchOp, { op: "insert" }>,
  insertedByOp: ReadonlyMap<number, string>,
  hasBlocks: boolean,
): BlockInsertPosition {
  const id = op.afterOpIndex === undefined ? op.afterBlockId : insertedByOp.get(op.afterOpIndex);
  if (id === undefined) throw new StoreError("NOTION_UPSTREAM_ERROR", "The preceding insert did not return a block ID.");
  if (id !== null) return { type: "after_block", after_block: { id } };
  return op.useEndIfEmpty && !hasBlocks ? { type: "end" } : { type: "start" };
}
