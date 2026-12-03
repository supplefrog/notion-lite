export type AppMode = "notion" | "mock";

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN_ORIGIN"
  | "RATE_LIMITED"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "MISCONFIGURED"
  | "NOTION_UPSTREAM_ERROR"
  | "INTERNAL_ERROR";

export interface ApiErrorResponse {
  error: string;
  code?: ApiErrorCode;
  retryAfterSeconds?: number;
  currentLastEditedTime?: string;
}

/* ---------- Inline Rich Text ---------- */

export interface RichTextAnnotations {
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  underline: boolean;
  code: boolean;
}

export interface RichTextSpan {
  text: string;
  href?: string | null;
  annotations: RichTextAnnotations;
}

/* ---------- Canonical Block Model ---------- */

export type EditableBlockType =
  | "heading_1"
  | "heading_2"
  | "heading_3"
  | "paragraph"
  | "bulleted_list_item"
  | "numbered_list_item"
  | "to_do"
  | "quote"
  | "divider"
  | "code"
  | "image";

export interface ImageBlockData {
  sourceType: "file" | "external";
  url: string;
  expiryTime: string | null;
  caption: RichTextSpan[];
}

export interface EditableBlock {
  kind: "editable";
  id?: string; // present on synced blocks; omitted on newly inserted blocks
  type: EditableBlockType;
  richText: RichTextSpan[]; // empty for divider; plain code text for code; caption mirror for image
  checked?: boolean; // only for type === "to_do"
  language?: string; // only for type === "code" (Notion code language slug, default "plain text")
  image?: ImageBlockData; // only for type === "image"
}

export type OpaqueReason = "unsupported_type" | "structural" | "nested_children";

export interface OpaqueBlock {
  kind: "opaque";
  id: string; // always a real Notion/mock block ID
  notionType: string; // e.g. "callout", "child_database", "child_page", "bookmark", "table", "toggle"
  title?: string;
  summary?: string; // plain-text preview only — never raw JSON
  icon?: string | null;
  url?: string | null;
  targetPageId?: string | null; // set to `id` for child_page so UI can open it in-app
  hasChildren: boolean;
  reason: OpaqueReason;
}

export type CanonicalBlock = EditableBlock | OpaqueBlock;

/* ---------- Segmented Document Representation ---------- */

export type DocumentSegment =
  | {
      kind: "markdown";
      segmentId: string; // deterministic: "md-0", "md-1", ...
      markdown: string;
      sourceBlockIds: string[]; // ordered IDs of editable blocks originally in this segment
    }
  | {
      kind: "opaque";
      segmentId: string; // equals block.id
      block: OpaqueBlock;
    };

/* ---------- Diff-Patch Plan ---------- */

export type BlockInsertPosition =
  | { type: "start" }
  | { type: "after_block"; after_block: { id: string } }
  | { type: "end" };

export type BlockPatchOp =
  | {
      op: "update";
      blockId: string;
      block: EditableBlock;
    }
  | {
      op: "insert";
      /**
       * Surviving block ID immediately preceding this batch, or null to insert at
       * start of page (or end when the page has no blocks and `useEndIfEmpty` is true).
       * If `afterOpIndex` is defined, it takes precedence over `afterBlockId`.
       */
      afterBlockId: string | null;
      /**
       * 0-based index into `plan.ops` referencing a preceding `"insert"` op whose
       * last created block ID must be used as `position: { type: "after_block", after_block: { id } }`.
       */
      afterOpIndex?: number;
      useEndIfEmpty?: boolean;
      blocks: EditableBlock[]; // each op strictly contains 1..100 blocks
    }
  | {
      op: "delete";
      blockId: string; // guaranteed to reference ONLY an EditableBlock
    };

export interface PatchStats {
  unchanged: number;
  updated: number;
  inserted: number;
  deleted: number;
  preservedOpaque: number;
  apiCalls: number;
}

export interface BlockPatchPlan {
  ops: BlockPatchOp[];
  stats: Omit<PatchStats, "apiCalls">;
}

export type BlockDiffOperation =
  | { op: "keep"; count: number }
  | { op: "preserve"; blockId: string; blockType: string }
  | { op: "update" | "delete"; step: number; blockId: string }
  | { op: "create"; step: number; blockTypes: EditableBlockType[]; position: string };

export interface BlockDiffSummary {
  counts: Record<BlockDiffOperation["op"], number>;
  operations: BlockDiffOperation[];
}

/* ---------- REST API DTOs ---------- */

export interface HealthResponse {
  ok: true;
  service: "notion-lite";
  version: string;
  mode: AppMode;
  timestamp: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  mode: AppMode;
  configured: boolean;
  demoHint?: string; // ONLY populated in local dev mock mode; never contains real secrets
}

export interface LoginRequest {
  passphrase: string;
}

export interface LoginResponse {
  authenticated: true;
  mode: AppMode;
  expiresAt: string;
}

export interface LogoutResponse {
  authenticated: false;
}

export interface TreeNode {
  id: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  sectionId: string | null;
  lastEditedTime: string;
  isSection: boolean;
  children: TreeNode[];
}

export interface TreeFlatEntry {
  id: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  sectionId: string | null;
  sectionTitle: string | null;
  pathTitles: string[];
  lastEditedTime: string;
}

export interface TreeResponse {
  sections: TreeNode[];
  flatIndex: Record<string, TreeFlatEntry>;
  inboxPageId: string;
  pageCount: number;
  syncedAt: string;
}

export interface SearchResult {
  id: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  sectionTitle: string | null;
  pathTitles: string[];
  snippet?: string;
  lastEditedTime: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
}

export interface PageDetailResponse {
  id: string;
  title: string;
  icon: string | null;
  parentId: string | null;
  sectionId: string | null;
  pathTitles: string[];
  url: string | null;
  createdTime: string;
  lastEditedTime: string;
  blocks: CanonicalBlock[];
  segments: DocumentSegment[];
  markdown: string;
  opaqueBlocks: OpaqueBlock[];
  syncedAt: string;
}

export interface CreatePageRequest {
  parentId?: string; // defaults to inboxPageId ("1. Inbox")
  title: string;
  markdown?: string;
  icon?: string | null;
}

export interface PatchPageRequest {
  title?: string;
  blocks?: CanonicalBlock[];
  segments?: DocumentSegment[];
  markdown?: string;
  baseBlocks?: CanonicalBlock[];
  expectedLastEditedTime?: string;
  forceOverwrite?: boolean;
}

export interface PatchPageResponse {
  page: PageDetailResponse;
  stats: PatchStats;
  diff?: BlockDiffSummary;
}

export interface DeletePageResponse {
  ok: true;
  id: string;
  archived: true;
  inTrash: true;
}

export interface BlockImageResponse {
  blockId: string;
  url: string;
  expiresAt: string | null;
  sourceType: "file" | "external";
}

export type OfflineMutation =
  | {
      queueId: string; // "create:<localId>"
      kind: "create_page";
      localId: string; // "local-<uuid>"
      parentId: string;
      title: string;
      markdown: string;
      icon: string | null;
      createdAt: string;
      updatedAt: string;
      attempts: number;
      lastError?: string;
    }
  | {
      queueId: string; // "patch:<pageId>"
      kind: "patch_page";
      pageId: string;
      title: string;
      segments?: DocumentSegment[]; // omitted for a title-only patch
      baseBlocks?: CanonicalBlock[];
      expectedLastEditedTime?: string;
      forceOverwrite?: boolean;
      updatedAt: string;
      attempts: number;
      lastError?: string;
    }
  | {
      queueId: string; // "delete:<pageId>"
      kind: "delete_page";
      pageId: string;
      title?: string;
      updatedAt: string;
      attempts: number;
      lastError?: string;
    };

export type CachedPageRecord = PageDetailResponse & {
  isLocalOnly: boolean;
  dirty: boolean;
  cachedAt: string;
};
