import { canonicalBlocksToMarkdown, canonicalBlocksToSegments, markdownToCanonicalBlocks } from "../../shared/notion-markdown";
import type { CanonicalBlock, PageDetailResponse, PatchStats, TreeNode, TreeResponse } from "../../shared/types";

export const timestamp = "2026-11-25T12:00:00.000Z";
export const newer = "2026-11-26T12:30:00.000Z";
export const stats: PatchStats = {
  unchanged: 0, updated: 1, inserted: 0, deleted: 0, preservedOpaque: 0, apiCalls: 1,
};

export function makePage(id: string, title = "Note", blocks: CanonicalBlock[] = markdownToCanonicalBlocks("Original note")): PageDetailResponse {
  return {
    id, title, blocks, icon: null, parentId: "inbox", sectionId: "inbox", pathTitles: ["1. Inbox", title], url: null,
    createdTime: timestamp, lastEditedTime: timestamp, syncedAt: timestamp,
    segments: canonicalBlocksToSegments(blocks), markdown: canonicalBlocksToMarkdown(blocks),
    opaqueBlocks: blocks.filter((block) => block.kind === "opaque"),
  };
}

export function makeTree(...pages: PageDetailResponse[]): TreeResponse {
  const title = "1. Inbox";
  const root: TreeNode = {
    id: "inbox", title, icon: null, parentId: null, sectionId: "inbox",
    lastEditedTime: timestamp, isSection: true, children: [],
  };
  const flatIndex: TreeResponse["flatIndex"] = {
    inbox: { ...root, pathTitles: [title], sectionTitle: title },
  };
  for (const page of pages) {
    flatIndex[page.id] = {
      id: page.id, title: page.title, parentId: page.parentId, pathTitles: page.pathTitles,
      icon: page.icon, sectionId: "inbox", sectionTitle: title, lastEditedTime: page.lastEditedTime,
    };
    root.children.push({ ...flatIndex[page.id], isSection: false, children: [] });
  }
  return { sections: [root], flatIndex, inboxPageId: "inbox", pageCount: pages.length + 1, syncedAt: timestamp };
}
