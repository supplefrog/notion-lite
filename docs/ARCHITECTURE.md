# Notion Lite — System & Frontend Architecture Specification

> **Status:** Locked Architectural Contract (v1.0)
> **Target Product:** Fast, minimal, standalone installable PWA optimized for **90 Hz smoothness on Google Pixel 7 (Android Chrome)** syncing directly with a user's **Notion Free tier** workspace via `@notionhq/client`, hosted for **$0/mo** on **Cloudflare Pages + Pages Functions**.
> **Workspace Profile:** ~84 plain-Markdown notes + ~5 embedded images organized under 3 top-level sections (`1. Inbox`, `2. Private`, `3. Public (CMS)`).

---

## 1. Architecture & Deployment

### 1.1 High-Level Topology

Notion Lite runs as a **single-origin full-stack application** (zero CORS configuration, zero separate API subdomain, zero paid infrastructure):

```mermaid
flowchart LR
  subgraph Client["Browser / Pixel 7 PWA (React 19 + Vite)"]
    UI["90 Hz Mobile-First UI"]
    IDB["IndexedDB (tree, pages, queue, meta)"]
    SW["App-Shell Service Worker (bypasses /api/*)"]
    UI <--> IDB
  end

  subgraph Edge["Same-Origin /api/* Runtime"]
    CF["Cloudflare Pages Functions\nfunctions/api/[[route]].ts"]
    ViteDev["Local Vite Dev/Preview Plugin\nserver/vite-dev-plugin.ts"]
    Hono["Pure Web-Standards Hono App\nserver/app.ts"]
    CF --> Hono
    ViteDev --> Hono
  end

  subgraph Shared["Shared Pure Kernel (shared/)"]
    Types["types.ts"]
    MD["notion-markdown.ts"]
    Diff["block-diff.ts"]
  end

  subgraph Stores["WorkspaceStore Adapters"]
    Notion["NotionStore (@notionhq/client >= 5.27.1)"]
    Mock["MockStore (In-Memory Realistic Workspace)"]
  end

  UI <-->|"fetch /api/* (SameSite=Lax cookie)"| Edge
  Hono --> Shared
  UI --> Shared
  Hono --> Notion
  Hono --> Mock
  Notion <-->|"HTTPS Notion API 2026-03-11"| NotionAPI["api.notion.com"]
```

### 1.2 Runtime & Hosting Model ($0/mo Cloudflare Free Tier)

1. **Pure Web-Standards Backend (`server/app.ts`):**
   - Built with **Hono v4** using strictly Web-Standard APIs (`Request`, `Response`, `Headers`, `URL`, `crypto.subtle`, `globalThis.fetch`).
   - Exports `createApp(options?: CreateAppOptions)` and a default singleton `app` mounted at `.basePath("/api")`.
   - Zero Node-only imports (`fs`, `path`, `http`, `crypto`) inside `server/app.ts`, `server/auth.ts`, `server/notion-store.ts`, `server/mock-store.ts`, or `shared/*`.
2. **Production Cloudflare Pages Functions (`functions/api/[[route]].ts`):**
   - Uses `handle(app)` from `hono/cloudflare-pages`.
   - Because `functions/` contains **only** `functions/api/[[route]].ts`, Cloudflare Pages automatically scopes Pages Function execution exclusively to `/api/*`. Static assets (`dist/**`) serve directly from Cloudflare's edge CDN with zero Function invocations (preserving the 100,000 req/day Free-tier quota for actual API traffic).
   - Non-`/api/*` SPA routes (e.g., `/p/<pageId>`) automatically fall back to `dist/index.html` via Cloudflare Pages SPA routing (no `404.html` in `dist/`).
3. **Local Dev & Preview Middleware (`server/vite-dev-plugin.ts`):**
   - Custom Vite plugin implementing **both** `configureServer(server)` (`npm run dev`) and `configurePreviewServer(server)` (`npm run preview`, used for Playwright E2E against production builds without requiring a Cloudflare login or Wrangler daemon).
   - Loads `.dev.vars` from the repository root (if present) using a lightweight line parser (`KEY=value`, supports single/double quotes and `#` comments). `process.env` overrides `.dev.vars` so CI and test runners can inject `NOTION_MODE=mock` or custom credentials deterministically.
   - When `.dev.vars` is absent and `NOTION_TOKEN` is unset, automatically injects local-only defaults:
     - `DEV_ALLOW_MOCK="true"`
     - `NOTION_MODE="mock"`
     - `APP_PASSPHRASE="demo"`
     - `SESSION_SECRET="local-dev-session-secret-change-in-production-32b"`
   - Intercepts requests matching `pathname === "/api" || pathname.startsWith("/api/")`, converts Node `IncomingMessage` into a Web `Request` (forwarding method, headers, full URL, and raw body buffer), invokes `await app.fetch(webReq, localEnv)`, and writes status, headers (preserving multiple `Set-Cookie` headers via `response.headers.getSetCookie()`), and body stream back to Node `ServerResponse`.
4. **Cloudflare Configuration (`wrangler.toml`):**
   ```toml
   name = "notion-lite"
   compatibility_date = "2026-03-11"
   compatibility_flags = ["nodejs_compat"]
   pages_build_output_dir = "dist"
   ```
5. **Environment Bindings (`AppBindings`):**
   | Variable | Required in Prod | Description |
   | --- | --- | --- |
   | `NOTION_TOKEN` | Yes (unless `NOTION_MODE=mock`) | Notion Internal Integration secret (`ntn_...` / `secret_...`) |
   | `APP_PASSPHRASE` | Yes | Single-user unlock passphrase |
   | `SESSION_SECRET` | Yes | Random 32+ byte secret for HMAC-SHA256 `nl_session` cookie signing |
   | `NOTION_MODE` | No | `"notion"` (default) or `"mock"` (explicit demo deployment) |
   | `NOTION_INBOX_PAGE_ID` | No | Optional explicit Notion page ID for Quick Capture default parent (auto-discovers `1. Inbox` if omitted) |
   | `DEV_ALLOW_MOCK` | Never in Prod | `"true"` set **only** by `server/vite-dev-plugin.ts` during local dev/preview |
   | `APP_VERSION` | No | Optional build/release version exposed by `GET /api/health` |

---

## 2. Exact Repository File Layout & Disjoint Worker Ownership Map

Parallel implementation workers own strictly disjoint directories. No two workers edit the same file.

### 2.1 Lane A — Project Config, Tooling & PWA Assets (Scaffold)

| Path | Responsibility |
| --- | --- |
| `package.json` | Dependencies (`react`, `react-dom`, `hono`, `@notionhq/client >= 5.27.1`), devDependencies (`vite`, `@vitejs/plugin-react`, `typescript`, `vitest`, `@testing-library/react`, `jsdom`, `fake-indexeddb`, `playwright`), scripts (`dev`, `build`, `preview`, `typecheck`, `test`, `test:e2e`) |
| `tsconfig.json` | Strict TypeScript config covering `src/`, `shared/`, `server/`, `functions/`, `tests/` |
| `vite.config.ts` | React plugin + `notionLiteApiPlugin()` from `server/vite-dev-plugin.ts`, build output `dist/` |
| `vitest.config.ts` | Multi-environment Vitest config (`node` for `tests/shared` & `tests/server`, `jsdom` for `tests/client`) |
| `playwright.config.ts` | E2E config launching `vite preview` in mock mode with Pixel 7 (`412x915`) and Desktop (`1280x800`) projects |
| `wrangler.toml` | Cloudflare Pages config (`pages_build_output_dir = "dist"`, `compatibility_flags = ["nodejs_compat"]`) |
| `.dev.vars.example` | Documented template for local Notion credentials (`.dev.vars` is gitignored) |
| `index.html` | Viewport (`viewport-fit=cover`), live `<meta name="theme-color">`, manifest link, `apple-touch-icon`, inline no-flash theme bootstrap script |
| `public/manifest.webmanifest` | Standalone PWA manifest (see Section 8.6) |
| `public/icons/icon.svg` | Crisp vector app icon |
| `public/icons/icon-192.png` | 192×192 standard PNG icon |
| `public/icons/icon-512.png` | 512×512 standard PNG icon |
| `public/icons/icon-maskable-512.png` | 512×512 Android adaptive maskable PNG icon (safe-zone padded) |
| `public/icons/apple-touch-icon.png` | 180×180 touch icon |
| `docs/ARCHITECTURE.md` | This architectural specification |

### 2.2 Lane B — Shared Contract & Pure Notion Logic (`shared/**`, `tests/shared/**`)

Zero browser DOM, Node, or Cloudflare runtime globals. Runs identically in browser, Vitest, and `workerd`.

| Path | Responsibility |
| --- | --- |
| `shared/types.ts` | All canonical block types, segmented document types, diff-patch operation types, and REST API request/response DTOs |
| `shared/notion-markdown.ts` | Bidirectional `CanonicalBlock[] <-> DocumentSegment[] <-> Markdown`, inline rich-text parser/serializer, UTF-16 surrogate-pair-safe 2,000-char chunker, Notion SDK block payload converters |
| `shared/block-diff.ts` | Anchor-partitioned LCS diff-patch planner (`planBlockPatch`) and patch statistics calculation |
| `tests/shared/notion-markdown.test.ts` | Round-trip tests for all 11 editable block types, nested inline annotations, 2,000-char surrogate-pair chunking, opaque preservation |
| `tests/shared/block-diff.test.ts` | Diff-patch planner tests: no-op, update, type conversion, insert `start`/`after_block`/`end`, >100 batching, reorder, opaque block immutability |

### 2.3 Lane C — Backend Worker Ownership (`server/**`, `functions/**`, `tests/server/**`)

| Path | Responsibility |
| --- | --- |
| `server/env.ts` | `AppBindings`, `RuntimeConfig`, `resolveRuntimeConfig(env)` fail-closed mode resolution |
| `server/auth.ts` | Web Crypto HMAC-SHA256 `nl_session` cookie signing/verification, SHA-256 constant-time passphrase check, per-isolate login rate limiter/backoff, CSRF `Origin`/`Sec-Fetch-Site` middleware |
| `server/store.ts` | `WorkspaceStore` interface implemented identically by `NotionStore` and `MockStore` |
| `server/notion-store.ts` | Real `@notionhq/client` (`>= 5.27.1`, `notionVersion: "2026-03-11"`) adapter with explicit `fetch` binding, paginated tree/blocks, diff-patch execution, `in_trash: true` archival, rate-limit retry, fresh image retrieval |
| `server/mock-store.ts` | Realistic seeded 20-page workspace matching the user's 3 sections & 13 folders, executing `planBlockPatch` end-to-end, plus simulated expired-image URL recovery |
| `server/app.ts` | Pure Web-Standards Hono router implementing all `/api/*` routes and unified error handling |
| `server/vite-dev-plugin.ts` | Vite dev + preview middleware bridging Node HTTP to `app.fetch` + `.dev.vars` loader |
| `functions/api/[[route]].ts` | Cloudflare Pages Functions catch-all handler (`export const onRequest = handle(app)`) |
| `tests/server/auth.test.ts` | Cookie signing/tamper/mode-binding, constant-time passphrase check, 429 rate-limit backoff, CSRF checks, prod fail-closed |
| `tests/server/api.test.ts` | End-to-end HTTP route contract tests against `createApp()` in mock mode (auth, tree, search, pages CRUD, diff-patch stats, 409 conflict, image recovery) |
| `tests/server/notion-store.test.ts` | Unit tests with mocked `@notionhq/client` verifying `position: start/after_block/end`, <=100 batching, `in_trash: true`, pagination, and `fetch` binding |

### 2.4 Lane D — Frontend Worker Ownership (`src/**`, `public/sw.js`, `tests/client/**`)

| Path | Responsibility |
| --- | --- |
| `public/sw.js` | App-shell-only Service Worker strictly bypassing `/api/*` |
| `src/main.tsx` | App mount, SW registration, theme & input-modality bootstrap |
| `src/App.tsx` | Auth state gate, URL route sync (`/`, `/p/:id`), global shortcuts (`Ctrl/Cmd+K`, `Ctrl/Cmd+N`, `Ctrl/Cmd+S`, `Ctrl/Cmd+\`), shell coordination |
| `src/styles/tokens.css` | Light/Dark palette tokens, typography scale, spacing, radii, 90 Hz motion tokens, safe-area vars |
| `src/styles/app.css` | Layout, GPU-composited drawer & overlays, editor/reader typography, preserved cards, mobile formatting toolbar, pointer/keyboard focus modality rules, `prefers-reduced-motion` |
| `src/lib/api.ts` | Typed `/api/*` fetch client, `ApiError` class, automatic 401 session-expired callback |
| `src/lib/db.ts` | IndexedDB wrapper (`notion-lite` v1: `tree`, `pages`, `queue`, `meta`, full wipe on sign-out) |
| `src/lib/sync.ts` | Cold-boot hydration, background refresh, debounced edit coalescing, offline Quick Capture (`local-<uuid>`) & flush reconciliation (`online`, `visibilitychange`, manual retry) |
| `src/lib/theme.ts` | Theme preference (`system` \| `light` \| `dark`), DOM `data-theme`, live `<meta name="theme-color">` sync |
| `src/lib/input-modality.ts` | Pointer vs keyboard focus modality manager (eliminates incidental mouse focus halos across buttons, selectors, and text inputs while preserving crisp keyboard focus rings) |
| `src/components/Icons.tsx` | Lightweight inline SVG primitives + shared-geometry morphing state symbols |
| `src/components/LockScreen.tsx` | Calm single-user passphrase unlock view (shows `demoHint` only when returned by backend in mock mode) |
| `src/components/Sidebar.tsx` | Persistent slim desktop sidebar (`>= 900px`) & GPU-composited slide-over mobile drawer (`< 900px`) with collapsible tree, search, Quick Capture, theme toggle, sign-out |
| `src/components/TopBar.tsx` | Minimal note header: mobile drawer button, parent context, live sync, desktop Read/Edit toggle and page options |
| `src/components/NoteEditor.tsx` | Segmented note reader/editor: Markdown segments interleaved with preserved opaque block cards, interactive Read-mode checkboxes, conflict resolution bar |
| `src/components/FormattingBar.tsx` | Virtual-keyboard-aware (`visualViewport`) mobile formatting bar with `>= 44px` touch targets and selection-preserving pointer handling |
| `src/components/NotionImage.tsx` | Image renderer with proactive expiry check + `onError` one-shot refresh via `/api/blocks/:blockId/image`, caption, lightbox zoom, and graceful fallback |
| `src/components/PreservedBlockCard.tsx` | Calm, non-editable card for opaque Notion blocks (`callout`, `child_database`, `child_page`, `bookmark`, etc.), with in-app navigation for `child_page` |
| `src/components/QuickCaptureModal.tsx` | Fast new-note capture modal defaulting to `1. Inbox`, optional parent selector, works online and offline (`local-<uuid>`) |
| `src/components/SearchPalette.tsx` | Local-first (IndexedDB) + debounced `/api/search` command palette (`Ctrl/Cmd+K`), shows recent notes when query is empty |
| `src/components/Toast.tsx` | Accessible (`aria-live="polite"`) GPU-composited transient status feedback |
| `tests/client/db.test.ts` | IndexedDB store CRUD and full sign-out wipe tests (`fake-indexeddb`) |
| `tests/client/sync.test.ts` | Edit coalescing, offline Quick Capture `local-<uuid>` creation, flush reconciliation (`localId -> remoteId`), 409 conflict preservation |
| `tests/client/editor.test.tsx` | Segmented editor rendering, opaque card preservation across edits, Read-mode checkbox toggle, expired image auto-recovery |

---

## 3. Exact REST API Contract (`/api/*`) & Shared TypeScript Contracts

All shared DTOs live in `shared/types.ts` and are imported by both `server/` and `src/`.

### 3.1 Core Shared Types (`shared/types.ts`)

```ts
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
```

### 3.2 Endpoint Specification Table

All endpoints return `Content-Type: application/json; charset=utf-8` (except `GET /api/blocks/:blockId/image?redirect=1` which returns `302 Found`, and mock image asset responses). All authenticated routes set `Cache-Control: private, no-store`.

| Method & Path | Auth | CSRF | Request | Success Response | Error Codes |
| --- | --- | --- | --- | --- | --- |
| `GET /api/health` | No | No | — | `200` `HealthResponse` | — |
| `GET /api/auth/status` | No | No | — | `200` `AuthStatusResponse` | — |
| `POST /api/auth/login` | No | Yes | `LoginRequest` | `200` `LoginResponse` + `Set-Cookie: nl_session` | `400 INVALID_REQUEST`, `401 UNAUTHORIZED`, `403 FORBIDDEN_ORIGIN`, `429 RATE_LIMITED`, `503 MISCONFIGURED` |
| `POST /api/auth/logout` | No | Yes | — | `200` `LogoutResponse` + clears `nl_session` | `403 FORBIDDEN_ORIGIN` |
| `GET /api/tree` | Yes | No | — | `200` `TreeResponse` | `401`, `502 NOTION_UPSTREAM_ERROR`, `503` |
| `GET /api/search?q=...&limit=...` | Yes | No | Query `q` (optional, trimmed), `limit` (`1..50`, default `20`) | `200` `SearchResponse` | `401`, `502`, `503` |
| `GET /api/pages/:id` | Yes | No | Path param `id` | `200` `PageDetailResponse` | `401`, `404 NOT_FOUND`, `502`, `503` |
| `POST /api/pages` | Yes | Yes | `CreatePageRequest` | `201` `PageDetailResponse` | `400`, `401`, `403`, `404` (invalid parent), `502`, `503` |
| `PATCH /api/pages/:id` | Yes | Yes | `PatchPageRequest` | `200` `PatchPageResponse` | `400`, `401`, `403`, `404`, `409 CONFLICT`, `502`, `503` |
| `DELETE /api/pages/:id` | Yes | Yes | Path param `id` | `200` `DeletePageResponse` | `401`, `403`, `404`, `502`, `503` |
| `GET /api/blocks/:blockId/image` | Yes | No | Optional `?redirect=1` | `200` `BlockImageResponse` or `302 Found` (`Location: <url>`) | `401`, `404 NOT_FOUND`, `502`, `503` |

### 3.3 Endpoint Behavioral Details

1. **`GET /api/tree`:**
   - Queries all non-trashed pages, builds parent-child hierarchy, and sorts siblings deterministically using natural collation (`localeCompare(b, undefined, { numeric: true, sensitivity: "base" })`) so `1. Inbox`, `2. Private`, `3. Public (CMS)` and their subpages stay stably ordered regardless of edit recency.
   - `inboxPageId` resolution order: (1) `env.NOTION_INBOX_PAGE_ID` if present in the tree; (2) root section whose trimmed title matches `/^(1\.\s*)?inbox$/i`; (3) any page whose title contains `inbox` (case-insensitive); (4) first top-level section ID.
   - Handles Notion API `2026-03-11` parent types (`workspace`, `page_id`, `block_id`, `data_source_id`, `database_id`): pages whose parent is not in the accessible page map attach cleanly at root (or under a synthetic fallback only if unreachable) so no synced note is ever silently dropped.
2. **`GET /api/search?q=...`:**
   - When `q` is empty, returns up to `limit` most recently edited pages sorted by `lastEditedTime` descending.
   - When `q` is non-empty, returns matching pages enriched with `sectionTitle` and `pathTitles`.
3. **`POST /api/pages`:**
   - Validates `typeof title === "string"`; trims title (normalizes whitespace-only string to `"Untitled"`).
   - Defaults `parentId` to `inboxPageId` when omitted or empty.
   - Parses optional `markdown` via `markdownToEditableBlocks(markdown)`, chunks `rich_text` at 2,000 chars, creates the Notion page with the first `<= 100` children, and appends any remaining batches via `blocks.children.append({ block_id: createdId, position: { type: "end" }, children: batch })`.
4. **`PATCH /api/pages/:id`:**
   - Body resolution precedence: `blocks` > `segments` (converted via `segmentsToCanonicalBlocks`) > `markdown` (converted via `markdownToCanonicalBlocks(markdown, liveBaseBlocks)` preserving existing opaque blocks). If none of those three keys is supplied, skips block diffing completely (`0` block calls) and updates only `title` if supplied.
   - **Optimistic Concurrency Guard:** If `expectedLastEditedTime` is supplied and `forceOverwrite !== true`, compares `Date.parse(remoteLastEditedTime) > Date.parse(expectedLastEditedTime)`. If the remote page is strictly newer, returns `409 CONFLICT` with `{ error: "This note changed elsewhere since your last sync.", code: "CONFLICT", currentLastEditedTime: remoteLastEditedTime }`.
   - **Base Snapshot Safety:** Always checks live page metadata; if `baseBlocks` is omitted or `forceOverwrite === true`, fetches current live blocks as `baseBlocks` so opaque blocks added externally are never lost.
   - Returns `{ page, stats }` with freshly computed `blocks`, `segments`, `markdown`, `opaqueBlocks`, updated `lastEditedTime`, and exact `PatchStats`.
5. **`DELETE /api/pages/:id`:**
   - In Notion API `2026-03-11` (`@notionhq/client >= 5.27.1`), legacy `archived: true` was replaced by `in_trash: true`. `NotionStore` calls `notion.pages.update({ page_id: id, in_trash: true })` (checking `page.in_trash` when filtering active pages). Returns `{ ok: true, id, archived: true, inTrash: true }`.
6. **`GET /api/blocks/:blockId/image`:**
   - Re-fetches the block from Notion (`notion.blocks.retrieve({ block_id: blockId })`) or `MockStore`.
   - Verifies `block.type === "image"`, returning `404 NOT_FOUND` otherwise.
   - With `?redirect=1`, responds with `302 Found`, `Location: <freshUrl>`, and `Cache-Control: private, no-store` so same-origin `<img>` elements recover transparently using the `nl_session` cookie.

---

## 4. Single-User Auth Security Model (`server/auth.ts`, `server/env.ts`)

### 4.1 Stateless Signed Session Cookie (`nl_session`)

- **Token format:** `<base64url(JSON.stringify(payload))>.<base64url(hmacSha256)>`
- **Payload schema:**
  ```ts
  interface SessionPayload {
    v: 1;
    iat: number; // Unix seconds
    exp: number; // iat + 2_592_000 (30 days)
    mode: AppMode; // binds session to "notion" vs "mock"
  }
  ```
- **Crypto primitives:** Web Crypto API (`crypto.subtle.importKey` + `crypto.subtle.sign` / `crypto.subtle.verify` with `{ name: "HMAC", hash: "SHA-256" }`).
- **Verification rules:** Reject immediately if cookie is missing, malformed, signature fails `crypto.subtle.verify`, `v !== 1`, `exp <= nowSeconds`, or `mode !== runtimeConfig.mode`.
- **Cookie attributes:**
  - `nl_session=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`
  - Append `; Secure` whenever `url.protocol === "https:"` OR `X-Forwarded-Proto === "https"` OR hostname is not `localhost` / `127.0.0.1` / `[::1]`.
  - On logout: `Max-Age=0` with matching attributes (`HttpOnly; SameSite=Lax; Path=/[; Secure]`).

### 4.2 Constant-Time Passphrase Verification

To avoid length-oracle and character-by-character timing side channels:

```ts
async function verifyPassphraseConstantTime(provided: string, expected: string): Promise<boolean> {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const bytesA = new Uint8Array(a);
  const bytesB = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < 32; i++) {
    diff |= bytesA[i] ^ bytesB[i];
  }
  return diff === 0;
}
```

### 4.3 Per-Isolate Login Rate Limiting & Exponential Backoff

- Maintained in a bounded in-memory `Map<string, LoginAttemptState>` (max 500 keys, LRU/FIFO eviction) keyed by client IP (`CF-Connecting-IP` -> first IP of `X-Forwarded-For` -> `"local"`).
- Window: 15 minutes (`900_000 ms`). First 5 failed attempts incur no lockout; failure `n >= 5` locks the key for `Math.min(300, 5 * 2 ** (n - 5))` seconds (`5s, 10s, 20s, 40s, 80s, 160s, 300s`).
- Blocked attempts return `429 Too Many Requests` with `Retry-After: <seconds>` and `{ error, code: "RATE_LIMITED", retryAfterSeconds }`.
- Successful login clears the key's attempt record.

### 4.4 CSRF Protection on Mutating Routes (`POST`, `PATCH`, `DELETE`)

Enforced on all `/api/*` state-changing requests (including `/api/auth/login` and `/api/auth/logout`):
1. Determine expected origin from the incoming request URL (honoring `X-Forwarded-Proto` + `Host` if present).
2. If `Sec-Fetch-Site` header is present: allow **only** `"same-origin"` or `"none"`; reject `"cross-site"` / `"same-site"` with `403 FORBIDDEN_ORIGIN`.
3. If `Origin` header is present: require strict equality `Origin === expectedOrigin`; otherwise reject `403 FORBIDDEN_ORIGIN`.
4. If `Origin` is absent and `Referer` is present: require `new URL(Referer).origin === expectedOrigin`; otherwise reject `403 FORBIDDEN_ORIGIN`.

### 4.5 Production Fail-Closed Mode Resolution (`server/env.ts`)

Production **never** silently falls back to mock data. Mode resolution follows this strict priority:

1. **`env.NOTION_MODE === "mock"`:**
   - Runs in `"mock"` mode.
   - When `env.DEV_ALLOW_MOCK === "true"`, defaults `APP_PASSPHRASE` to `"demo"`, uses a local dev `SESSION_SECRET`, and includes `demoHint = "Local demo workspace — passphrase: demo"` (only when using the default `"demo"` passphrase).
   - When `env.DEV_ALLOW_MOCK !== "true"` (e.g., an explicitly deployed demo), requires non-empty `APP_PASSPHRASE` and `SESSION_SECRET` and **always omits `demoHint`** (never advertises passphrases outside local dev).
2. **`env.DEV_ALLOW_MOCK === "true"` AND `!env.NOTION_TOKEN`:**
   - Runs in local `"mock"` mode with `APP_PASSPHRASE = env.APP_PASSPHRASE || "demo"`, showing `demoHint` only when using the default `"demo"` passphrase.
3. **All other cases (`"notion"` mode):**
   - Requires non-empty `NOTION_TOKEN`, `APP_PASSPHRASE`, and `SESSION_SECRET`.
   - If any is missing: `configured = false`. `GET /api/auth/status` returns `{ authenticated: false, mode: "notion", configured: false }` (no `demoHint`), and `POST /api/auth/login` plus all protected routes fail closed with `503 MISCONFIGURED`.

---

## 5. Notion API Block <-> Markdown & Safe Diff-Patch Strategy

### 5.1 `@notionhq/client` v5 (`workerd`) Compatibility

- Pin `@notionhq/client` to `>= 5.27.1` with explicit initialization:
  ```ts
  const notion = new Client({
    auth: token,
    notionVersion: "2026-03-11",
    fetch: (url, init) => globalThis.fetch(url, init),
  });
  ```
- **API `2026-03-11` Verified Semantics:**
  - `blocks.children.append`: uses `position: { type: "start" } | { type: "after_block", after_block: { id } } | { type: "end" }` (never mixes legacy `after` with `position`).
  - `pages.update` / trash filtering: uses `in_trash: true` and inspects `page.in_trash` (replaces removed `archived` field).
  - Paginated reads: always loop `start_cursor` until `has_more === false` on both `notion.search` and `notion.blocks.children.list({ block_id, page_size: 100 })`.
  - Append batch limit: maximum **100 children** per `blocks.children.append` call.
  - Rate-limit resilience: serialize dependent insert batches, cap independent `update`/`delete` concurrency to `2`, and retry HTTP `429` honoring `Retry-After` (up to 3 retries).

### 5.2 Supported Editable Blocks & Markdown Syntax (`shared/notion-markdown.ts`)

| Notion Block Type | Markdown Representation | Notes |
| --- | --- | --- |
| `heading_1` | `# Heading` | Single line |
| `heading_2` | `## Heading` | Single line |
| `heading_3` | `### Heading` | Single line |
| `paragraph` | `Plain text with **inline** styles` | Blank lines separate paragraphs; empty paragraph skipped unless needed |
| `bulleted_list_item` | `- Item text` (also accepts `* `) | Each line is one block |
| `numbered_list_item` | `1. Item text` (accepts `\d+\. `) | Each line is one block |
| `to_do` | `- [ ] Unchecked` / `- [x] Checked` | Interactive checkbox in Read mode toggles `checked` directly |
| `quote` | `> Quoted text` | Multi-line `>` lines merge with `\n` or stay consecutive |
| `divider` | `---` | Canonical horizontal rule |
| `code` | ```` ```ts\nconst x = 1;\n``` ```` | Language normalized to valid Notion code language enum (`ts` -> `typescript`, `js` -> `javascript`, `sh` -> `bash`, unknown -> `plain text`) |
| `image` (external) | `![caption](https://example.com/pic.png)` | Creates/updates `{ type: "external", external: { url }, caption }` |
| `image` (Notion `file`) | `![caption](notion-block-image://<blockId>)` | Short, stable token that avoids exposing 400-char expiring S3 URLs in the editor; preserves existing Notion-hosted image with 0 calls when unchanged and caption-only `blocks.update` when caption changes |

**Inline Rich Text & 2,000-Char Surrogate-Safe Chunking:**
- Supports `**bold**`, `*italic*`, `~~strikethrough~~`, `` `code` ``, `[text](url)`, and nested combinations (e.g., `***bold italic***`, `**bold [link](https://...)**`, ``[`code`](https://...)``).
- Escaped characters (`\*`, `\_`, `` \` ``, `\[`, `\\`) parse cleanly without breaking annotations.
- `chunkRichTextSpans(spans, maxLen = 2000)` guarantees every emitted Notion `rich_text` element has `text.content.length <= 2000` UTF-16 code units, **never splitting a UTF-16 surrogate pair** (`0xD800–0xDBFF` followed by `0xDC00–0xDFFF` steps cut back by 1).
- If a single paragraph's `rich_text` array would exceed Notion's 100-element cap, splits cleanly into consecutive `paragraph` blocks rather than failing with HTTP 400.

### 5.3 Unsupported & Structural Block Preservation

Any Notion block that is NOT one of the 11 editable types (`callout`, `child_database`, `child_page`, `embed`, `bookmark`, `table`, `toggle`, `column_list`, `synced_block`, `equation`, `file`, `pdf`, `video`, `audio`, `table_of_contents`, `breadcrumb`, `link_preview`, `unsupported`, etc.) **OR** any editable block with `has_children === true` (to guarantee nested sub-blocks are never silently destroyed) is mapped to `OpaqueBlock` (`kind: "opaque"`).

- **Canonical Document Segments (`canonicalBlocksToSegments`):**
  - Contiguous runs of `EditableBlock` become `{ kind: "markdown", segmentId: "md-k", markdown, sourceBlockIds }`.
  - Each `OpaqueBlock` becomes `{ kind: "opaque", segmentId: block.id, block }`.
  - When a page contains opaque blocks, the editor always provides editable Markdown insertion slots before the first opaque block, between adjacent opaque blocks, and after the last opaque block (empty slots produce 0 blocks if left blank).
  - Pure Markdown notes (0 opaque blocks) produce a single `{ kind: "markdown", segmentId: "md-0", ... }` segment — zero visual seam.
- **Full-Markdown Fallback Anchor Format (for raw Markdown API callers & "Copy Markdown"):**
  - When serializing a page containing opaque blocks to a single `markdown` string, each opaque block emits a single stable marker line `<!-- notion-opaque:<blockId>:<notionType> -->`.
  - `markdownToCanonicalBlocks(markdown, existingBlocks)` recognizes those markers and re-attaches the exact `OpaqueBlock` from `existingBlocks`. Any existing `OpaqueBlock` whose marker is missing is still appended at the end rather than deleted — guaranteeing **zero accidental opaque-block loss across all code paths**.

### 5.4 Safe Diff-Patch Algorithm (`shared/block-diff.ts`)

`planBlockPatch(baseBlocks: CanonicalBlock[], targetBlocks: CanonicalBlock[]): BlockPatchPlan` computes the minimal, non-destructive Notion API operation sequence:

1. **Step 1 — Immovable Opaque Anchor Partitioning:**
   - Extract all `OpaqueBlock` items from `baseBlocks`. If any base `OpaqueBlock` is missing from `targetBlocks`, defensively retain it in its original relative partition (incrementing `preservedOpaque`).
   - Match opaque blocks by `id` (preserving exact order) to partition `baseBlocks` and `targetBlocks` into `K + 1` editable slices `(baseSlice_i, targetSlice_i)` bounded on the left by `leftAnchorId_i` (`null` for slice 0, `opaqueBlock_{i-1}.id` for slice `i > 0`).
2. **Step 2 — Exact-Match LCS Within Each Editable Slice (0 API calls):**
   - Compute Longest Common Subsequence (LCS) between `baseSlice_i` and `targetSlice_i` using canonical equality `areEditableBlocksEqual(a, b)` (compares `type`, normalized `richText`, `checked`, normalized `language`, and for `image`: `sourceType`, stable identity/URL, and `caption`).
   - Matched pairs are marked `unchanged` (**0 API calls**) and act as fixed surviving anchors inside the slice.
3. **Step 3 — Gap Pairing (Between Consecutive Unchanged Anchors):**
   - For each unmatched gap `(gapBase, gapTarget)`:
     - Pair elements where `canUpdateInPlace(base, target)` holds:
       - `base.type === target.type`
       - `base.type !== "divider"` (identical dividers already matched in LCS)
       - For `image`: allowed ONLY when `(base.image.sourceType === "file" && target.image.sourceType === "file" && base.id === target.id)` (caption-only update!) OR `(base.image.sourceType === "external" && target.image.sourceType === "external")`.
     - Use simple greedy/DP same-type pairing in order so type-preserving edits emit **`update`** (`blocks.update`) instead of delete+insert.
     - Unmatched `gapBase` blocks emit **`delete`** (`blocks.delete` — strictly `EditableBlock` IDs only).
     - Unmatched `gapTarget` blocks emit **`insert`** (`blocks.children.append`).
4. **Step 4 — Safe Execution Order & Exact `position` Resolution:**
   - Operations are emitted and executed in strict order: **`update` -> `insert` (left-to-right) -> `delete`**.
   - **Why Insert-Before-Delete:**
     1. Every `afterBlockId` points to an already-existing surviving block (or previously inserted block via `afterOpIndex` indexing into `plan.ops`).
     2. If a transient network error interrupts a save mid-way, newly typed text is never lost (worst case is a recoverable duplicate before retry, never data loss).
   - **Exact `position` mapping during `insert` execution:**
     - Maintain `cursorAnchorId`: starts at `leftAnchorId_i`; advances to `base.id` on every surviving (`unchanged` or `updated`) block, and to `createdBlocks[createdBlocks.length - 1].id` after each `insert` batch.
     - For each contiguous run of inserted blocks, split into batches of **<= 100 blocks**:
       - If `afterOpIndex !== undefined`: resolve `id = lastCreatedIdByOpIndex.get(afterOpIndex)!` -> `position = { type: "after_block", after_block: { id } }`.
       - Else if `afterBlockId !== null`: `position = { type: "after_block", after_block: { id: afterBlockId } }`.
       - Else if `useEndIfEmpty && pageCurrentlyHasZeroBlocks`: `position = { type: "end" }`.
       - Else: `position = { type: "start" }`.
     - Batch `k + 1` of a `> 100` run automatically sets `afterOpIndex` to batch `k`'s index in `plan.ops`, resolving `position: { type: "after_block", after_block: { id: lastCreatedIdOfBatchK } }`!
5. **Verified Edge Cases:**
   - **No-op edit:** `ops = []`, `apiCalls = 0`.
   - **Single typo edit in a 50-block note:** `49 unchanged`, `1 update`, `apiCalls = 1`.
   - **Type change (`paragraph` -> `heading_2`):** `insert` new `heading_2` at exact `position`, then `delete` old `paragraph` (`apiCalls = 2`).
   - **Block reorder (`[A, B, C]` -> `[C, A, B]`):** LCS retains `[A, B]`; `insert` `C` at `{ type: "start" }`, `delete` old `C` (`apiCalls = 2`).
   - **Empty page:** Clears all editable blocks while leaving any opaque blocks intact.
   - **Editing above/below `callout` or `child_database`:** Opaque block is an immovable anchor (`0` update/delete calls on it).

---

## 6. IndexedDB Offline Cache & Mutation Queue (`src/lib/db.ts`, `src/lib/sync.ts`)

### 6.1 IndexedDB Schema (`notion-lite`, version `1`)

| Object Store | Key Path | Stored Record Shape | Purpose |
| --- | --- | --- | --- |
| `tree` | `key` | `{ key: "current", data: TreeResponse, cachedAt: string }` | Instant cold-boot sidebar & `inboxPageId` |
| `pages` | `id` | `PageDetailResponse & { isLocalOnly: boolean; dirty: boolean; cachedAt: string }` | Instant note opening, offline reading/editing |
| `queue` | `queueId` | `OfflineMutation` (see below) | Durable pending creates, coalesced edits, and deletes |
| `meta` | `key` | `{ key: string, value: unknown }` | `activePageId`, `expandedSectionIds`, `lastTreeSyncAt`, `lastMode` |

```ts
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
      updatedAt: string;
      attempts: number;
      lastError?: string;
    };
```

### 6.2 Hydration, Coalescing & Flush Lifecycle

1. **Instant Cold-Boot Hydration (`< 50ms` to interactive UI):**
   - On launch, `hydrateFromCache()` reads `tree`, `meta`, and the last/route-selected `pages[id]` from IndexedDB immediately — rendering the workspace before any network fetch resolves.
   - In parallel, calls `GET /api/auth/status`:
     - If `authenticated: false` -> wipes IndexedDB immediately and presents `LockScreen`.
     - If network fails (offline) and cached `tree` exists -> stays in offline-ready state with subtle `"Offline"` sync badge so user can read, edit, and Quick Capture without interruption.
     - If `authenticated: true` -> flushes any queued mutations first, then background-refreshes `GET /api/tree` and active page (skipping overwrite of any page marked `dirty: true` in `pages`).
2. **Coalescing Edits:**
   - Autosave debounces user keystrokes (`700ms` idle or immediate on `Ctrl/Cmd+S`, `Done`, or page switch).
   - Writing an edit to a synced page updates `pages[pageId]` immediately (`dirty: true`) and upserts `queue["patch:<pageId>"]`, **always keeping the original `baseBlocks` and `expectedLastEditedTime`** from the last clean sync so the eventual server diff-patch stays minimal and conflict-safe.
   - A title-only rename updates the tree and queues a PATCH without block data, including when the body is uncached. A pending body edit keeps its original base.
   - Editing an offline-created `local-<uuid>` page updates `pages[localId]`, updates the `tree` title, and merges directly into `queue["create:<localId>"]` (still 1 `POST /api/pages` on flush).
   - Deleting an unsynced `local-<uuid>` page removes `queue["create:<localId>"]`, `pages[localId]`, and its `tree` node with 0 network calls.
   - Deleting a synced page removes any pending `queue["patch:<pageId>"]` and writes `queue["delete:<pageId>"]`.
3. **Offline Quick Capture (`local-<uuid>`) & Flush Reconciliation:**
   - User creates a note via Quick Capture (`+`) while offline (or online for optimistic instant open):
     1. Generate `localId = "local-" + crypto.randomUUID()`.
     2. Build synthetic `CachedPageRecord` (`isLocalOnly: true, dirty: true`), insert into `pages`.
     3. Insert `TreeNode` + `TreeFlatEntry` under `parentId` (explicit target, active page, then Inbox or first root page) into `tree`.
     4. Enqueue `create_page` into `queue`, navigate immediately to `/p/<localId>`.
   - Flush triggers: `window` `"online"` event, `document` `"visibilitychange"` (`visibilityState === "visible"`), manual Retry button, and immediate attempt when online. Guarded by a single-flight lock (`flushInFlight`).
   - Processing order: sort `queue` by `createdAt`/`updatedAt` ascending, always processing `create_page` before any dependent mutation.
   - **Exact `local-<uuid> -> remoteId` reconciliation on `POST /api/pages` success (`201`):**
     1. Replace `pages[localId]` with `pages[remoteId] = { ...createdPage, isLocalOnly: false, dirty: false, cachedAt }`.
     2. Replace `localId` with `remoteId` in `tree.sections` and `tree.flatIndex` (and re-parent any child nodes whose `parentId === localId`).
     3. Rewrite any remaining `queue` records where `parentId === localId` or `pageId === localId` (re-keying `"patch:<localId>"` -> `"patch:<remoteId>"`).
     4. If active route is `/p/<localId>`, swap seamlessly to `/p/<remoteId>` via `window.history.replaceState` without resetting scroll or focus.
     5. Remove `queue["create:<localId>"]`.
   - **409 Conflict during flush:** Marks the `patch_page` mutation as paused with `lastError: "CONFLICT"` and surfaces an inline non-destructive Conflict Banner on that page offering **"Load Latest"** (discards local queue entry & fetches fresh remote) or **"Keep Mine"** (retries with `forceOverwrite: true`).
4. **Full Sign-Out Wipe (`clearOfflineStorage()`):**
   - Triggered on explicit Sign Out (`POST /api/auth/logout`) and whenever an authenticated session receives `401 UNAUTHORIZED`: clears all 4 object stores (`tree`, `pages`, `queue`, `meta`), closes the DB handle, deletes `notion-lite` database, and resets in-memory React state so zero private notes remain on disk.

---

## 7. Realistic Mock/Demo Workspace (`server/mock-store.ts`)

`MockStore` implements the exact `WorkspaceStore` interface and executes `planBlockPatch` from `shared/block-diff.ts` on every `patchPage` call (applying `update`, `insert` with exact `start` / `after_block` / `end` positioning, and `delete` against its in-memory `CanonicalBlock[]`), returning authentic `PatchStats`.

### 7.1 Exact Seeded Hierarchy (20 Pages)

| Section / Folder | Page ID | Representative Content & Test Coverage |
| --- | --- | --- |
| **`1. Inbox`** (`📥`) | `sec-inbox` | Section overview (`inboxPageId` default target) |
| └─ `Messages Archive` | `page-messages-archive` | Timestamped short notes, inline links, dividers |
| └─ `To Do` | `page-todo` | Interactive `to_do` checkboxes (checked & unchecked), headings (`H1`/`H2`/`H3`), inline bold/strikethrough |
| └─ `Tools` | `page-tools` | Fenced `code` blocks (`typescript`, `bash`), inline `` `code` ``, **preserved `bookmark` block** |
| └─ `Unsorted` | `page-unsorted` | Scratchpad bullets, quotes, quick links |
| └─ `Pixel 7 PWA Checklist` | `page-pixel7-pwa` | Mobile capture note verifying `90 Hz` & safe-area checklist |
| **`2. Private`** (`🔒`) | `sec-private` | Section overview |
| └─ `Career & Study` | `page-career-study` | Editable Markdown above & below a **preserved `child_database`** ("Study & Reading Tracker") |
| └─ `Creds` | `page-creds` | Safe non-secret homelab/recovery notes + **preserved `callout`** ("Use a password manager for actual secrets") |
| └─ `Diary` | `page-diary` | Sustained long-form reading note testing line measure, quotes, italics, paragraph rhythm |
| └─ `Dreams` | `page-dreams` | Dated entries separated by `divider` (`---`) |
| └─ `Reflections` | `page-reflections` | **Two image blocks:** (1) normal local SVG image `blk-img-steady`, and (2) **simulated expired-URL image `blk-img-expired-demo`** whose initial URL returns `403` until `<NotionImage>` refreshes via `GET /api/blocks/blk-img-expired-demo/image`! |
| **`3. Public (CMS)`** (`🌐`) | `sec-public-cms` | Section overview |
| └─ `Buying Guides` | `page-buying-guides` | Intro + **preserved `child_page` card** linking directly in-app to `Mechanical Keyboards 2026` |
| &nbsp;&nbsp;&nbsp;└─ `Mechanical Keyboards 2026` | `page-keyboards-2026` | 3-level nested note with comparison bullets, quotes, external links |
| └─ `Essays & Ideas` | `page-essays-ideas` | Index + **preserved `child_page` card** linking to `Why Fast Tools Change How You Think` |
| &nbsp;&nbsp;&nbsp;└─ `Why Fast Tools Change How You Think` | `page-fast-tools-essay` | Rich nested inline formatting (`***bold italic***`, `**bold [link](...)**`, ``[`code`](...)``), blockquote, long prose (>2,100 chars testing chunking) |
| └─ `Protocols` | `page-protocols` | `numbered_list_item` checklist, `code` block, **preserved `callout`** |
| └─ `Skills` | `page-skills` | Editable Markdown surrounding a **preserved `child_database`** ("Skill Progression Matrix") |
| └─ `Quick Reference` | `page-quick-ref` | Compact syntax cheat sheet covering all 11 editable block types |
| └─ `Archive Notes` | `page-archive-notes` | Disposable note convenient for testing `DELETE /api/pages/:id` |

### 7.2 Deterministic Expired-Image Recovery Simulation in Mock Mode

- Seeded block `blk-img-expired-demo` inside `Reflections` starts with:
  - `sourceType: "file"`
  - `url: "/api/blocks/blk-img-expired-demo/image?asset=1&expired=1"`
  - `expiryTime: null` (intentionally omitted on the initial mock payload so `<NotionImage>` attempts the initial URL first, hits a real `403`, and exercises the `onError` recovery path end-to-end; proactive `expiryTime < Date.now()` recovery also triggers whenever a cached IndexedDB page's signed URL expires while offline!)
- In `server/app.ts` (mock mode only):
  - `GET /api/blocks/:blockId/image?asset=1&expired=1` responds `403 Forbidden` (simulating an expired Notion AWS S3 signed URL).
  - `GET /api/blocks/:blockId/image` (JSON refresh) or `?redirect=1` returns a fresh URL `/api/blocks/:blockId/image?asset=1&token=<freshTs>` with `expiresAt` 1 hour in the future.
  - `GET /api/blocks/:blockId/image?asset=1&token=<freshTs>` responds `200 OK` with `Content-Type: image/svg+xml` containing a clean, crisp editorial diagram SVG (zero external network dependency!).
- This enables both manual verification and automated Playwright E2E tests to observe a genuine `403` -> automatic refresh -> rendered `<img>` (`naturalWidth > 0`) recovery cycle locally.

### 7.3 Shared `WorkspaceStore` Interface (`server/store.ts`)

Both `NotionStore` (`server/notion-store.ts`) and `MockStore` (`server/mock-store.ts`) implement this exact contract:

```ts
export interface WorkspaceStore {
  getTree(): Promise<TreeResponse>;
  search(query: string, limit?: number): Promise<SearchResponse>;
  getPage(pageId: string): Promise<PageDetailResponse>;
  createPage(input: CreatePageRequest): Promise<PageDetailResponse>;
  patchPage(pageId: string, input: PatchPageRequest): Promise<PatchPageResponse>;
  deletePage(pageId: string): Promise<DeletePageResponse>;
  getBlockImage(blockId: string): Promise<BlockImageResponse>;
  renderMockImageAsset?(blockId: string, expired: boolean): Response | null;
}
```

---

## 8. High-Craft 90 Hz Mobile-First UI/UX & Visual Acceptance Contract

### 8.1 Visual Direction & Design Principles

- **Direction — "Architectural Field Notebook":** Calm, typographically crisp sustained-reading and rapid-capture instrument in the craft tier of Bear, UpNote, and iA Writer. The note itself owns the viewport; chrome recedes until needed.
- **Purpose & Restraint Discipline:**
  - **No decorative `01 /`, `02 /` chrome or synthetic indices.** Preserve the user's actual workspace titles verbatim (`1. Inbox`, `2. Private`, `3. Public (CMS)`), without adding decorative prefixes anywhere else.
  - **No arrow on every card or row.** Use disclosure chevrons exclusively for collapsible tree branches, and directional icons only for real navigation/return actions.
  - **No scattered slogans or redundant captions.** Do not add marketing taglines on the Lock Screen or repetitive helper subtitles under obvious controls.
  - **No duplicate actions in one context.** Each toolbar control has one clear, truthful job.
- **Calm neutral surfaces:** Chrome uses quiet graphite and paper tones. **Twilight Facet** (dark) pairs a `#0B0B0D` charcoal canvas with `#F1F1F3` / `#B1B1B9` neutral inks. **Twilight Mist** (light) uses a `#F7F7F8` paper canvas with `#18181B` / `#47474F` inks. Indigo marks the `3px` current-note rail, focus rings, text links, the Inbox chip and solid primary actions. Frosted controls use the translucent `--hover-veil`, and the current tree row and highlighted search result use the stronger translucent `--nav-selection`. Both states keep the underlying grain visible. Solid cards, buttons and form controls use `--bg-hover`.
- **Concentric radii:** Inner controls, rows, cards and fields use `--radius: 12px`. Floating shells use `--radius-shell: 18px`, with `6px` padding in the dock, page menu and desktop formatting bar. The Read/Edit thumb, theme knob and row-button hover badge use `9px`, `8px` and `7px` radii respectively. Small marks and inline elements retain their own geometry.
- **Elevation and glass:** Matte surfaces use crisp `1px` hairlines. The desktop sidebar is flat with a single right divider. The top bar gains frost and a bottom hairline as the note scrolls beneath it. Floating layers use one ambient shadow (`0 4px 16px`). Frosted layers share `--glass-face` at `0.84` alpha, `--glass-optics: blur(20px) saturate(110%)`, and the monochrome `acid-etch.svg` speckle with a `2.5` contrast slope, `-0.75` intercept and `0.055` alpha. Where backdrop filtering is supported, theme-specific shadows etch text and SVG controls on the sidebar, top bar, dock, page menu, dialogs, formatting bar and toast. Note prose and editor text, the lightbox, solid primary actions, emoji, brand artwork and native icon images keep their own rendering. Forced colors clear the etched effects. Control labels must meet WCAG AA contrast (`>= 4.5:1`) in both themes over the worst-case backdrop beneath the glass, including hover and selection overlays.

### 8.2 Design Tokens (`src/styles/tokens.css`)

| Token | Light Mode (`data-theme="light"`) | Dark Mode (`data-theme="dark"`) | Role |
| --- | --- | --- | --- |
| `--bg-canvas` | `#F7F7F8` | `#0B0B0D` | Primary reading/writing surface |
| `--bg-sidebar` | `#F1F1F3` | `#121214` | Sidebar fallback |
| `--bg-elevated` | `#FFFFFF` | `#17171A` | Overlay fallback and solid surfaces |
| `--bg-subtle` | `#EFEFF1` | `#1D1D20` | Inline code and image loading surfaces |
| `--bg-hover` | `#E9E9EC` | `#252528` | Solid surface hover |
| `--hover-veil` | `rgba(18, 18, 22, 0.055)` | `rgba(255, 255, 255, 0.065)` | Translucent hover on frosted controls and rows |
| `--bg-backdrop` | `rgba(14, 14, 16, 0.32)` | `rgba(0, 0, 0, 0.50)` | Modal scrim |
| `--glass-optics` | `blur(20px) saturate(110%)` | `blur(20px) saturate(110%)` | Frosted surfaces in both layouts |
| `--glass-face` | `rgba(250, 250, 251, 0.84)` | `rgba(18, 18, 20, 0.84)` | Drawer, top bar, dock, sheets, menus, toast |
| `--glass-edge` | `rgba(18, 18, 22, 0.10)` | `rgba(255, 255, 255, 0.09)` | Hairline edge of frosted surfaces |
| `--glass-ink-secondary` | `var(--ink-secondary)` | `#C6C6CE` | Secondary labels and icons on frosted surfaces |
| `--glass-ink-danger` | `#901C1C` | `#FFB3B3` | Destructive labels on frosted surfaces |
| `--shadow-float` | `0 4px 16px rgba(18, 18, 22, 0.08)` | `0 4px 16px rgba(0, 0, 0, 0.32)` | Only floating layers; never the desktop sidebar |
| `--drawer-scrim` | `rgba(14, 14, 16, 0.14)` | `rgba(0, 0, 0, 0.30)` | Recessed canvas scrim |
| `--nav-selection` | `rgba(18, 18, 22, 0.075)` | `rgba(255, 255, 255, 0.095)` | Translucent current-row and search selection wash |
| `--ink-primary` | `#18181B` | `#F1F1F3` | Titles, body prose, primary icons |
| `--ink-secondary` | `#47474F` | `#B1B1B9` | Breadcrumbs, secondary controls, sidebar icons, quotes |
| `--ink-muted` | `#6B6B73` | `#7A7A82` | Decorative strokes |
| `--border-subtle` | `#E3E3E7` | `rgba(255, 255, 255, 0.09)` | Hairline dividers, card edges |
| `--well-edge` | `#C9C9CF` | `rgba(255, 255, 255, 0.12)` | Buttons, inputs and segmented controls |
| `--accent` | `#5B5FE0` | `#8B90F8` | Current-note rail and focus rings |
| `--action-fill` | `#4346C8` | `#4A4FD0` | Flat solid primary actions |
| `--accent-text` | `#2F33A0` | `#B4B8FF` | Text links |
| `--chip-ink` | `#2F33A0` | `#CFD2FF` | Inbox shortcut label |
| `--accent-soft` | `rgba(91, 95, 224, 0.12)` | `rgba(139, 144, 248, 0.12)` | Text selection and Inbox chip wash |
| `--accent-ink` | `#FFFFFF` | `#FFFFFF` | Text on solid primary buttons |
| `--scroll-thumb` | `rgba(24, 24, 27, 0.20)` | `rgba(255, 255, 255, 0.16)` | Neutral scrollbar thumb (`0.34`/`0.48` and `0.28`/`0.40` on hover/drag) |
| `--radius` | `12px` | `12px` | Inner controls, rows, cards and fields |
| `--radius-shell` | `18px` | `18px` | Floating shells |
| `--status-ok` | `#23744B` | `#5CC98D` | Synced indicator |
| `--status-warn` | `#9E5D12` | `#E7A54B` | Offline / queued changes indicator |
| `--status-danger` | `#9B2020` | `#FF9D9D` | Destructive and error labels on solid surfaces |
| `<meta name="theme-color">` | `#F7F7F8` | `#0B0B0D` | Synchronized live on boot & theme toggle |

**Typography & Spacing Tokens:**
- `--font-sans`: `ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif` (zero-latency offline rendering, zero FOIT on Pixel 7 Android Chrome)
- `--font-mono`: `ui-monospace, "JetBrains Mono", "SFMono-Regular", Menlo, Consolas, monospace`
- Type scale: Note Title `2rem / 1.18` (`-0.025em`, `700`), `H1` `1.5rem / 1.28`, `H2` `1.25rem / 1.32`, `H3` `1.08rem / 1.38`, Body/Editor `1.0625rem (17px) / 1.72` (prevents mobile input zoom), Code `0.875rem / 1.55`, Sidebar items `0.975rem / 1.4` on 46px rows.
- Measure & gutters: Desktop reading column `max-width: 68ch` (`720px` outer with `48px` side padding); Mobile (`< 900px`) full width with `20px` horizontal gutters and `env(safe-area-inset-*)` padding on top bar, drawer, and bottom formatting bar.
- Touch targets: Every interactive mobile control (`button`, tree row, checkbox, formatting button) enforces `min-height: 44px` and `min-width: 44px` (with visual icon sized `18–20px` centered inside the hit box).

### 8.3 Responsive Shell (`412×915` Pixel 7 vs `>= 900px` Desktop)

- **Viewport Foundation:** Root `.app-shell` uses `height: 100dvh` (`height: 100vh` fallback), `overflow: hidden`, and a definite `grid-template-rows: minmax(0, 1fr)` so an expanded sidebar can never stretch the shell past the viewport. The desktop sidebar is `height: 100%; min-height: 0`, `.workspace-main` uses `overflow: clip` so positioned chrome never creates phantom overflow, and scroll is confined cleanly to `.sidebar-scroll` and `.note-scroll` (`overscroll-behavior: contain` so Android pull-to-refresh does not accidentally reload while scrolling notes). E2E verifies real wheel scrolling of both scrollers on a `1440×700` desktop with every branch expanded, and real touch-drag scrolling of the note and the expanded drawer on `412×915`.
- **Mobile (`< 900px`, primary target `412×915`):**
  - **Top Bar (`52px` + `env(safe-area-inset-top)`):** The frosted glass and a `1px` bottom hairline appear once the note scrolls beneath it, with no drop shadow over the prose. The drawer button, breadcrumb, sync indicator and page options remain visible.
  - **Slide-Over Navigation Drawer (`min(84vw, 312px)`):** Swipe right from `clientX >= 24px` on the Read canvas and swipe left on the drawer or backdrop to close. Vertical scrolling and horizontally scrollable code blocks keep their native gestures. `--drawer-progress` drives the drawer, scrim, and canvas push together at 1:1. Velocity-aware settling supports quick flicks, in-flight reversal, and cancellation on multi-touch or `pointercancel`. Backdrop tap and `Escape` also close the drawer. Drawer and mode changes preserve note scroll. Switching notes resets it.
  - **Floating Thumb Dock:** Search notes, Edit note, and accented Quick Capture in the bottom thumb zone in Read mode. The dock hides on downward scroll through a long note and returns on upward scroll or near either end.
  - **Virtual-Keyboard Formatting Bar (`FormattingBar.tsx`):** The dock hands off to a formatting bar pinned above the Android Chrome keyboard using `window.visualViewport`. The horizontal tools use `44×44` targets and edge fades while more actions are outside the viewport. Format actions preserve the textarea selection and focus. The accented Done button finishes editing from the bar.
- **Desktop (`>= 900px`):**
  - Persistent slim left sidebar (`268px`, collapsible via `Ctrl/Cmd+\` or top-bar sidebar button) + fluid main reading/writing canvas (`max-width: 720px` centered).
  - Sliding Read/Edit pill with a compact formatting strip at the bottom of the editing canvas.
- **Sidebar:** Each row reserves the same leading disclosure slot, and each level indents by `16px`. Rows use the `12px` radius. The current row's `3px` indigo rail is inset `12px` from the top and bottom and `3px` from the left, clear of the corner arcs and the chevron hover badge. Mobile disclosures keep a `44×44` hit box. Folders animate between `0fr` and `1fr` and make collapsed descendants inert immediately. Keep the Twilight Notes brand compact at 1rem semibold alongside the small icon. The footer switch cycles through System, Dark, and Light.
- **Notion page icons:** The sidebar and search display native emoji as text and file, external, custom emoji and built-in icons as `19px` images. Built-in icons resolve to Notion's SVG URL using the encoded name and color, with gray as the default. Images load lazily without sending a referrer. Missing or failed images, including expired Notion file URLs, use the monochrome duotone fallback. A refreshed URL gets a new load attempt.
- **Editor:** Borderless title and Markdown fields share the reading canvas, measure, and padding. Double-tap prose to edit and focus Markdown immediately. Links, controls, images, preserved cards, and code blocks keep their usual behavior. Smart Enter continues bullets, tasks, numbered lists, and quotes, and clears an empty bullet or task prefix.
- **Overlays:** Page options animate in and out. Quick Capture, Search, Page Actions, Rename, Archive, and Sign out use bottom sheets with `18px` upper corners and a draggable grabber on mobile. Desktop dialogs use the `18px` radius on all four corners. The mobile drawer rounds its two right corners, and the desktop sidebar stays square.
- **Brand mark:** The lock screen and sidebar use the same Twilight Facet icon as the PWA launcher. Its near-black tile frames the violet glass sheets.

### 8.4 90 Hz Motion, Icon Morphing & Pointer Focus Hygiene

1. **GPU-Composited Animation Discipline:**
   - Use transform and opacity for entrances and exits. Folder disclosures also animate grid rows. Note and mode changes use a `150ms` opacity transition with immediate focus and input. Checkmarks draw their stroke and fade in muted strikethrough text.
   - Motion tokens:
     - `--dur-micro: 120ms`
     - `--dur-ui: 180ms`
     - `--dur-theme: 180ms`
     - `--ease-out: cubic-bezier(0.2, 0.8, 0.2, 1)`
   - Use `touch-action: manipulation` on tappable controls and directional touch handling on drag surfaces. Controls have `120ms` micro-interactions and hover styling only on hover-capable devices.
   - Rapid toggles and drawer swipe reversals retarget seamlessly from current CSS/transform state without jumping to an initial keyframe.
2. **Continuous Morphing State Symbols (`src/components/Icons.tsx`):**
   - **Drawer Menu <-> Close:** Shared 3-stroke SVG. The top and bottom bars each rotate `±45°` around their own centre (`transform-origin: 12px 7px` / `12px 17px`, `transform-box: view-box`) while translating `±5px` to the middle line (`translateY(...) rotate(...)`), so the X always crosses at the icon centre; the middle stroke scales to `0`. A single `--menu-morph` value drives all three bars: on desktop it follows the sidebar state with a `220ms` `--ease-settle` transition. On mobile it is derived from `--drawer-progress` and remapped to the part of the travel where each icon is on screen: the top-bar icon morphs over the first `30%` (before the drawer covers it) and the drawer-header icon over the last `30%` (as the header slides into view). Finger drags track it 1:1, and taps delay the `220ms` morph by `0.38 × --dur-drawer` so it plays once the icon is visible. Reduced motion switches the icon instantly.
   - **Theme Sun <-> Moon:** Shared SVG transforming core circle/crescent mask and radiating rays smoothly around a fixed visual center.
   - **Tree Disclosure Chevron:** Smooth `transform: rotate(90deg)` on expand/collapse.
   - **Read / Edit Mode Switch:** Continuous sliding thumb (`transform: translateX(...)`) rather than an abrupt snap.
3. **Mouse-Activation Focus Hygiene (`src/lib/input-modality.ts`):**
   - Mouse/touch activation must **never** leave an incidental focus ring/halo on buttons, links, selectors, search inputs, title inputs, or Markdown textareas.
   - `input-modality.ts` sets `document.documentElement.dataset.inputModality = "pointer"` on `pointerdown` and `"keyboard"` on `keydown` (`Tab`, `Arrow*`, `Enter`, `Space`, `Escape`, `Meta+K`).
   - CSS shows the crisp `2px solid var(--accent)` focus ring (`outline-offset: 2px`) **only** when `[data-input-modality="keyboard"] :focus-visible` (and on keyboard-focused text inputs), while strictly suppressing outlines under `[data-input-modality="pointer"]` — preserving the text caret, text selection, editing, meaningful active/selected states, and `forced-colors: active` high-contrast indicators.
4. **Reduced Motion (`@media (prefers-reduced-motion: reduce)`):**
   - Disables nonessential animation and press scaling. Direct manipulation still tracks the finger and settles immediately, with focus and final states intact.

### 8.5 Preserved Block Cards & Auto-Recovering Images

- **`PreservedBlockCard.tsx`:**
  - Uses the same matte surface and `1px` hairline as code blocks, with the shared `12px` radius, a type label such as `Callout`, `Database`, `Subpage`, or `Bookmark`, and a human-readable title and summary. Never displays raw JSON.
  - For `child_page` (`targetPageId` present): interactive row button opening `/p/<targetPageId>` inside Notion Lite.
  - For `callout`, `child_database`, `bookmark`, etc.: displays calm `"Preserved from Notion"` metadata (and subtle `"Open in Notion"` link if page `url` is available, or bookmark `url`).
- **`NotionImage.tsx`:**
  - Resolves `notion-block-image://<blockId>` from the current page's `blocks` metadata.
  - If `expiryTime` is in the past (e.g., opened from stale IndexedDB cache) or the `<img>` fires `onError`, performs a single automatic recovery request to `GET /api/blocks/:blockId/image` (updating the `src` to the fresh URL, with `retryCount <= 1` guard to prevent loops).
  - Shows a calm aspect-reserved loading frame before decode and an unobtrusive caption + retry button if genuinely offline/unavailable.

### 8.6 PWA Manifest & App-Shell-Only Service Worker

- **`public/manifest.webmanifest`:**
  ```json
  {
    "name": "Notion Lite",
    "short_name": "Notion Lite",
    "description": "Fast, minimal mobile-first Notion workspace.",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "orientation": "any",
    "background_color": "#F7F7F8",
    "theme_color": "#F7F7F8",
    "icons": [
      { "src": "/icons/icon.svg", "sizes": "any", "type": "image/svg+xml", "purpose": "any" },
      { "src": "/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
      { "src": "/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
      { "src": "/icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
    ]
  }
  ```
- **`public/sw.js` Strategy:**
  - Cache name: `notion-lite-shell-v3`.
  - **Hard Bypass Rule:** `if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;` — API traffic is **never** intercepted or stored in Cache Storage.
  - `install`: pre-caches `/`, `/index.html`, `/manifest.webmanifest`, `/icons/icon.svg`, `/icons/icon-192.png`, `/icons/icon-512.png`.
  - `activate`: deletes outdated `notion-lite-shell-*` caches and calls `self.clients.claim()`.
  - `fetch`:
    - Hashed `/assets/*`: cache-first, storing fresh network responses into the active app-shell cache.
    - Navigation (`request.mode === "navigate"`): network-first, falling back to cached `/index.html` when offline so deep routes (`/p/:id`) boot cleanly offline.

### 8.7 Visual & Functional Acceptance Contract

Downstream builders and E2E verification MUST satisfy every independent commitment below (passing one dimension never waives another):

| ID | User Job / Commitment | Mobile (`412×915`) & Desktop (`1280×800`) Observable Expectation |
| --- | --- | --- |
| **AC-1** | **Auth & Fail-Closed Security** | Unauthenticated boot lands on `LockScreen`. Mock mode displays subtle `demoHint`; live Notion mode never leaks secrets/hints. Wrong passphrase returns `401`; repeated failures trigger `429` backoff. Cross-origin mutating requests return `403`. Sign Out clears cookie **and** wipes IndexedDB completely. |
| **AC-2** | **Tree & Navigation Continuity** | Sidebar renders exact 3 sections (`1. Inbox`, `2. Private`, `3. Public (CMS)`) in natural order with collapsible subpages. On `412×915`, drawer opens smoothly (`transform`/`opacity`), closes on selection/backdrop/`Escape`/reversal, moves focus cleanly on exit, and preserves underlying note `scrollTop`. |
| **AC-3** | **Sustained Reading & Editing** | Opening a note renders crisp typography with zero horizontal overflow (`scrollWidth <= clientWidth`), including long code blocks and URLs. Read-mode `to_do` checkboxes toggle and persist. Edit mode supports full Markdown + mobile `FormattingBar` (`>= 44px` targets) positioned cleanly above virtual keyboard without losing textarea selection. |
| **AC-4** | **Safe Diff-Patch & Opaque Preservation** | Editing Markdown above/below a `callout`, `child_database`, or `child_page` card updates only the changed editable blocks (`stats.updated`/`inserted`/`deleted` minimal, `stats.preservedOpaque >= 1`, 0 calls on unchanged blocks). Reloading confirms opaque blocks remain intact in exact order; tapping a `child_page` card navigates in-app. |
| **AC-5** | **Expired Image Auto-Recovery** | Opening `Reflections` triggers simulated `403` on `blk-img-expired-demo`, automatically fetches fresh URL from `/api/blocks/blk-img-expired-demo/image`, and renders the recovered image (`naturalWidth > 0`) without manual reload. |
| **AC-6** | **Offline Quick Capture & Reconciliation** | Quick Capture starts at the active page. An explicit New subpage here target takes priority. With no active page, capture starts at Inbox or the first root page. The Inbox chip switches the destination in one tap. Creating and editing offline immediately opens `/p/local-<uuid>` and shows it in the sidebar. Returning online flushes the queue, reconciles `local-<uuid>` -> real ID in IndexedDB, tree, and URL bar with zero duplicate notes. |
| **AC-7** | **Search & Quick Switch** | `Ctrl/Cmd+K` or Search trigger opens `SearchPalette`, shows recent notes on empty query, filters locally from IndexedDB immediately + merges server `/api/search` results, and navigates cleanly on Enter/tap. |
| **AC-8** | **Theme, Focus Modality & Visual Craft** | Twilight Mist (`#F7F7F8`) and Twilight Facet (`#0B0B0D`) switch smoothly and update `<meta name="theme-color">`. Mouse/touch clicks leave zero focus halo on buttons or inputs; `Tab` shows crisp unclipped focus rings. `prefers-reduced-motion: reduce` disables non-essential motion cleanly. |
| **AC-9** | **PWA Installability & App-Shell SW** | Valid `manifest.webmanifest` with SVG + PNG `192`, `512`, `maskable-512`, `apple-touch-icon`. Service Worker installs cleanly, serves offline app shell for `/p/:id`, and strictly bypasses `/api/*`. |
| **AC-10** | **Page Actions** | A 450ms row hold opens the sheet and release keeps the current page selected. Moving more than 8px cancels the hold and preserves scroll and swipe. Mouse context menu, Shift+F10, and the focused or hovered row action button also open it. The sheet creates a subpage, renames immediately and replays queued offline changes, copies Markdown with feedback, opens a synced Notion page, or confirms archive and local discard. If the active page is removed, select its parent or Inbox when available. |
