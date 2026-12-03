# Notion Lite

A fast, minimal, standalone PWA for reading, capturing, and editing your **Notion** notes on mobile (tuned for **Google Pixel 7 / 90 Hz Android Chrome**) and desktop, syncing directly with your real Notion workspace via Cloudflare Pages Functions (`$0/mo` Free tier).

**[Try the Live Interactive Demo](https://supplefrog.github.io/notion-lite/)**

Open a sample note, then use **Inspector** to simulate going offline. Edit the note or use **Quick Capture**, reopen the inspector to see the IndexedDB queue, and switch back online to watch the writes flush and explore their block diffs. **Reset Demo Workspace** restores the sample notes.

The demo runs in browser memory. Reloading restores the sample workspace, and IndexedDB holds any writes still waiting to sync.

## What It Does

- **Read, browse, search, capture, and edit.** Browse the page tree, search locally with `Ctrl/Cmd+K`, or use **Quick Capture (`+`)** to create a subpage of the active page. The **Inbox** chip switches the destination in one tap. Read mode supports interactive checkboxes, and the mobile Markdown toolbar stays above the keyboard.
- **Page Actions.** Hold or right-click a sidebar row, or press `Shift+F10` while it has focus, to create a subpage, rename, copy Markdown, open the synced page in Notion, or archive or discard it.
- **Safe Diff-Patch Notion Sync (`@notionhq/client`, Notion API `2026-03-11`):** Updates, inserts (at exact `start`, `after_block`, or `end` positions), or deletes only changed blocks. Preserves unsupported or structural Notion blocks (`callout`, `child_database`, `child_page`, `bookmark`, etc.) as calm non-destructive cards and splits rich text safely at 2,000 UTF-16 code units.
- **Automatic Image URL Recovery:** Re-fetches expired Notion-hosted signed image URLs transparently via `/api/blocks/:blockId/image`.
- **Instant Open + Offline Queue (IndexedDB):** Hydrates from IndexedDB immediately on launch, works offline (including offline Quick Capture and edits), and flushes queued changes automatically upon reconnect.
- **Fail-Closed Single-User Security:** Your `NOTION_TOKEN` stays strictly server-side inside Cloudflare Pages Functions secrets. Browser access is gated by a Web Crypto HMAC-SHA256 signed `HttpOnly; SameSite=Lax` cookie (`Secure` on HTTPS), constant-time passphrase verification, CSRF origin checks, and login rate-limiting.

---

## 2-Minute Setup & `$0/mo` Cloudflare Pages Deploy

### 1. Create & Connect Your Notion Integration

1. Open [Notion Integrations](https://www.notion.so/profile/integrations) and click **New integration** (Internal).
2. Name it `Notion Lite`, choose your workspace, and copy the **Internal Integration Secret** (`ntn_...`).
3. In Notion, open each top-level section you want accessible (`1. Inbox`, `2. Private`, `3. Public (CMS)`), click **`•••` → Connections → Connect to → Notion Lite**.

### 2. Local Development

Clone/open the project and install dependencies:

```bash
npm install
```

- **Instant Demo / Mock Mode (zero Notion setup needed):**
  ```bash
  npm run dev
  ```
  When `.dev.vars` is absent, local dev/preview starts in mock workspace mode with passphrase `demo`. Open `http://localhost:5173/?demo=1` to try the passphrase-free browser demo while the server is in mock mode.

- **Local Mode with Your Real Notion Workspace:**
  Copy [`.dev.vars.example`](./.dev.vars.example) to `.dev.vars` (gitignored) and fill in your credentials:
  ```env
  NOTION_TOKEN="ntn_your_real_notion_integration_token"
  APP_PASSPHRASE="your-strong-unlock-passphrase"
  SESSION_SECRET="replace-with-at-least-32-random-bytes-of-hex"
  # Optional: choose the page used by the Inbox shortcut and capture fallback
  # NOTION_INBOX_PAGE_ID=""
  ```
  Generate a 32-byte `SESSION_SECRET` with Node:
  ```bash
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  ```
  Then run `npm run dev` and open `http://localhost:5173`.

### 3. Deploy to Cloudflare Pages (`$0/mo` HTTPS)

**Option A — Wrangler CLI:**

1. Create your Cloudflare Pages project and set your production secrets (encrypted server-side by Cloudflare; never committed or bundled into client JS):
   ```bash
   npx wrangler login
   npx wrangler pages project create <your-project> --production-branch main
   npx wrangler pages secret put NOTION_TOKEN --project-name <your-project>
   npx wrangler pages secret put APP_PASSPHRASE --project-name <your-project>
   npx wrangler pages secret put SESSION_SECRET --project-name <your-project>
   ```
   *(Optional)* Set `NOTION_INBOX_PAGE_ID` to choose the **Inbox** shortcut destination. Quick Capture uses that page by default when no page is active.
2. Create a gitignored `.deploy.local` file at the repo root so deploys target a brand-neutral Cloudflare Pages subdomain instead of committing your personal URL:
   ```env
   PAGES_PROJECT=<your-project>
   ```
   *(Or pass `PAGES_PROJECT=<your-project>` in your environment; otherwise `deploy:pages` falls back to `name` in `wrangler.toml`.)*
3. Build and deploy to Cloudflare Pages:
   ```bash
   npm run deploy:pages
   ```
   Re-run `npm run deploy:pages` once if deploying for the first time so the production bindings attach cleanly.

`npm run deploy:pages` deploys the `main` branch and automatically prunes older Cloudflare Pages deployment snapshots once the new production deployment is confirmed. Always open and install the app from your canonical production URL (`https://<your-project>.pages.dev`).

**Option B — Cloudflare Dashboard (GitHub):**

1. Connect this repository in **Workers & Pages → Create → Pages → Connect to Git**.
2. Configure:
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Under **Settings → Environment variables (Production)**, add encrypted secrets:
   - `NOTION_TOKEN`
   - `APP_PASSPHRASE`
   - `SESSION_SECRET`
4. Trigger a deploy so Cloudflare builds `dist/` and deploys `functions/api/[[route]].ts`.

> **Production fail-closed behavior:** Production deployments never fall back to mock data. If `NOTION_TOKEN`, `APP_PASSPHRASE`, or `SESSION_SECRET` is missing, `/api/*` returns `503 MISCONFIGURED` unless `NOTION_MODE="mock"` is explicitly configured alongside `APP_PASSPHRASE` and `SESSION_SECRET`.

### 4. Install on Google Pixel 7 (Android Chrome)

1. Open `https://<your-project>.pages.dev` in **Chrome on Android**.
2. Unlock with your `APP_PASSPHRASE`.
3. Tap Chrome's **`⋮` menu → Install app** (or the install prompt).
4. Launch the app from your Pixel home screen—it opens borderless (`display: "standalone"`) in its own Android task card.

---

## Architecture & Commands

Full technical details live in [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md).

```bash
npm run typecheck    # Strict TypeScript check across client, shared, server, and functions
npm test             # Vitest unit & integration suites (shared, server, client)
npm run build        # Production Vite bundle -> dist/
npm run build:demo   # Static GitHub Pages demo bundle -> dist/
npm run test:e2e     # Playwright E2E acceptance check (requires local Chrome)
```
