import { canonicalBlocksToMarkdown, canonicalBlocksToSegments, markdownToCanonicalBlocks, segmentsToCanonicalBlocks } from "../../shared/notion-markdown";
import type { AppMode, CachedPageRecord, CreatePageRequest, DocumentSegment, OfflineMutation, PageDetailResponse, TreeResponse } from "../../shared/types";
import { api, ApiError, hasInspectorFlag, isDemoMode, isStaticDemo } from "./api";
import { demoOfflineStorage, privateOfflineStorage, type OfflineChange } from "./db";
import { descendants, removeTreePages, renameTreePage, updateTreePage } from "./tree";

type PatchMutation = Extract<OfflineMutation, { kind: "patch_page" }>;
type CreateMutation = Extract<OfflineMutation, { kind: "create_page" }>;
type PageEdit = Partial<Pick<CachedPageRecord, "title" | "segments" | "blocks">>;

interface QueueEntry {
  queueId: string;
  kind: OfflineMutation["kind"];
  pageId: string;
  title?: string;
  status: "Pending" | "Sending" | "Failed";
  error?: string;
}

export interface WorkspaceSnapshot {
  tree: TreeResponse | null;
  activePageId: string | null;
  page: CachedPageRecord | null;
  conflict: boolean;
  online: boolean;
  simulatedOffline: boolean;
  syncing: boolean;
  queued: number;
  queue: readonly QueueEntry[];
  cachedPageCount: number;
  queueError: boolean;
  storageLimited: boolean;
  treeError: string | null;
  pageError: string | null;
  pageLoading: boolean;
  expanded: readonly string[];
}

const editDelay = 700;
const now = () => new Date().toISOString();
export function workspaceRoute(id: string | null) {
  const path = id ? "/p/" + encodeURIComponent(id) : "/";
  if (isStaticDemo()) return "#" + path;
  return path + (isDemoMode() || hasInspectorFlag() ? window.location.search : "");
}

export function routePageId(): string | null {
  const path = isStaticDemo() ? window.location.hash.slice(1) : window.location.pathname;
  const match = path.match(/^\/p\/([^/]+)\/?$/);
  try {
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function cachePage(page: PageDetailResponse, dirty = false, isLocalOnly = false): CachedPageRecord {
  return { ...page, isLocalOnly, dirty, cachedAt: now() };
}

function revision(page: PageDetailResponse, title: string, segments: DocumentSegment[]): CachedPageRecord {
  const blocks = segmentsToCanonicalBlocks(segments, page.blocks);
  return cachePage({ ...page, title, segments, blocks, markdown: canonicalBlocksToMarkdown(blocks) }, true);
}

function renamedPage(page: PageDetailResponse, title: string, isLocalOnly = false): CachedPageRecord {
  return cachePage({ ...page, title, pathTitles: [...page.pathTitles.slice(0, -1), title] }, true, isLocalOnly);
}

function patchMutation(page: CachedPageRecord, base: PageDetailResponse): PatchMutation {
  return {
    kind: "patch_page", queueId: "patch:" + page.id, pageId: page.id,
    title: page.title, segments: page.segments, baseBlocks: base.blocks,
    expectedLastEditedTime: base.lastEditedTime, updatedAt: now(), attempts: 0,
  };
}

export class WorkspaceSync {
  private tree: TreeResponse | null = null;
  private pages = new Map<string, CachedPageRecord>();
  private cachedPageIds = new Set<string>();
  private queue = new Map<string, OfflineMutation>();
  private aliases = new Map<string, string>();
  private subscribers = new Set<() => void>();
  private activePageId: string | null = null;
  private expanded: string[] = [];
  private expandedInitialized = false;
  private connected = false;
  private networkOnline = navigator.onLine;
  private simulatedOffline = false;
  private storageLimited = false;
  private treeError: string | null = null;
  private pageError: string | null = null;
  private pageLoading = false;
  private epoch = 0;
  private selection = 0;
  private treeRequest = 0;
  private editTimer?: ReturnType<typeof setTimeout>;
  private flushInFlight?: Promise<void>;
  private sending?: OfflineMutation;
  private snapshot = this.readSnapshot();

  private get online() { return this.networkOnline && !this.simulatedOffline; }
  private get storage() { return isDemoMode() ? demoOfflineStorage : privateOfflineStorage; }

  private readSnapshot(): WorkspaceSnapshot {
    const id = this.activePageId;
    const queue = [...this.queue.values()].map((entry): QueueEntry => {
      const pageId = entry.kind === "create_page" ? entry.localId : entry.pageId;
      return {
        queueId: entry.queueId, kind: entry.kind, pageId, title: entry.title ?? this.tree?.flatIndex[pageId]?.title,
        status: this.sending?.queueId === entry.queueId ? "Sending" : entry.lastError ? "Failed" : "Pending",
        error: entry.lastError,
      };
    });
    return {
      tree: this.tree, activePageId: id, page: id ? this.pages.get(id) ?? null : null,
      conflict: !!id && this.queue.get("patch:" + id)?.lastError === "CONFLICT",
      online: this.online, simulatedOffline: this.simulatedOffline, syncing: !!this.flushInFlight, queued: queue.length,
      queue, cachedPageCount: this.cachedPageIds.size, queueError: queue.some(({ error }) => !!error),
      storageLimited: this.storageLimited, treeError: this.treeError, pageError: this.pageError,
      pageLoading: this.pageLoading, expanded: this.expanded,
    };
  }

  private publish() {
    this.snapshot = this.readSnapshot();
    for (const callback of this.subscribers) callback();
  }

  subscribe = (callback: () => void) => {
    this.subscribers.add(callback);
    return () => { this.subscribers.delete(callback); };
  };

  getSnapshot = () => this.snapshot;

  isResolvedPage(localId: string, remoteId: string) {
    return this.aliases.get(localId) === remoteId;
  }

  resolvePageId = (id: string) => this.aliases.get(id) ?? id;

  private persist(changes: OfflineChange[]) {
    const epoch = this.epoch;
    for (const change of changes) {
      if (change.store !== "pages") continue;
      if ("remove" in change) this.cachedPageIds.delete(change.remove);
      else this.cachedPageIds.add(change.value.id);
    }
    return this.storage.writeOffline(changes).then((stored) => {
      if (epoch === this.epoch && !stored && !this.storageLimited) {
        this.storageLimited = true;
        this.publish();
      }
    });
  }

  private putPage(page: CachedPageRecord): OfflineChange {
    this.pages.set(page.id, page);
    return { store: "pages", value: page };
  }

  private putMutation(mutation: OfflineMutation): OfflineChange {
    this.queue.set(mutation.queueId, mutation);
    return { store: "queue", value: mutation };
  }

  private removeMutation(queueId: string): OfflineChange {
    this.queue.delete(queueId);
    return { store: "queue", remove: queueId };
  }

  private treeChange(): OfflineChange[] {
    return this.tree ? [{ store: "tree", value: { key: "current", data: this.tree, cachedAt: now() } }] : [];
  }

  async hydrateFromCache(id = routePageId()): Promise<boolean> {
    const epoch = this.epoch;
    const { getOffline, getAllOffline, getOfflinePageIds } = this.storage;
    const pageId = id ? Promise.resolve(id) : getOffline("meta", "activePageId").then((record) =>
      typeof record?.value === "string" ? record.value : null,
    );
    const [tree, queue, expanded, activeId, page, cachedPageIds] = await Promise.all([
      getOffline("tree", "current"), getAllOffline("queue"), getOffline("meta", "expandedSectionIds"), pageId,
      pageId.then((cachedId) => cachedId ? getOffline("pages", cachedId) : undefined),
      getOfflinePageIds(),
    ]);
    if (epoch !== this.epoch) return false;
    this.tree = tree?.data ?? null;
    this.queue = new Map(queue.map((entry) => [entry.queueId, entry]));
    this.cachedPageIds = new Set(cachedPageIds);
    this.activePageId = activeId;
    if (!id && activeId) window.history.replaceState(window.history.state, "", workspaceRoute(activeId));
    if (page) this.pages.set(page.id, this.withPendingRename(page));
    if (Array.isArray(expanded?.value)) {
      this.expanded = expanded.value.filter((value): value is string => typeof value === "string");
      this.expandedInitialized = true;
    } else {
      this.expandInbox();
    }
    this.revealActivePage();
    this.publish();
    return !!tree;
  }

  private expandInbox() {
    if (!this.expandedInitialized && this.tree) {
      this.expanded = this.tree.inboxPageId ? [this.tree.inboxPageId] : [];
      this.expandedInitialized = true;
    }
  }

  private revealActivePage() {
    let id = this.activePageId;
    const expanded = new Set(this.expanded);
    const visited = new Set<string>();
    while (id && !visited.has(id)) {
      visited.add(id);
      const parent: string | null | undefined = this.tree?.flatIndex[id]?.parentId;
      if (!parent) break;
      expanded.add(parent);
      id = parent;
    }
    if (expanded.size !== this.expanded.length) this.expanded = [...expanded];
  }

  setExpanded(ids: string[]) {
    this.expanded = ids;
    this.publish();
    void this.persist([{ store: "meta", value: { key: "expandedSectionIds", value: ids } }]);
  }

  async connect(online = navigator.onLine, mode?: AppMode) {
    this.connected = true;
    this.networkOnline = online;
    this.publish();
    if (mode) void this.persist([{ store: "meta", value: { key: "lastMode", value: mode } }]);
    if (this.online) await this.retry();
  }

  async setSimulatedOffline(offline: boolean) {
    if (offline === this.simulatedOffline) return;
    this.simulatedOffline = offline;
    if (offline) this.publish();
    else {
      this.networkOnline = navigator.onLine;
      this.publish();
      await this.retry();
    }
  }

  listen() {
    const offline = () => {
      this.networkOnline = false;
      this.publish();
    };
    const online = () => {
      this.networkOnline = true;
      if (!this.simulatedOffline) {
        this.publish();
        void this.retry();
      }
    };
    const visible = () => {
      if (document.visibilityState === "visible" && navigator.onLine && this.connected) online();
      else if (document.visibilityState === "hidden") void this.saveNow();
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visible);
    };
  }

  async reset() {
    this.epoch++;
    clearTimeout(this.editTimer);
    this.connected = false;
    this.activePageId = null;
    this.tree = null;
    this.pages.clear();
    this.cachedPageIds.clear();
    this.queue.clear();
    this.aliases.clear();
    this.expanded = [];
    this.expandedInitialized = false;
    this.storageLimited = false;
    this.simulatedOffline = false;
    this.treeError = this.pageError = null;
    this.pageLoading = false;
    this.flushInFlight = undefined;
    this.sending = undefined;
    this.publish();
    await this.storage.clearOfflineStorage();
  }

  async resetDemoWorkspace() {
    if (!isDemoMode()) return;
    const { resetDemoStore } = await import("./demo-api");
    const cleared = this.reset();
    resetDemoStore();
    await cleared;
    await this.openPage(null, "replace", false);
    await this.connect(navigator.onLine, "mock");
  }

  async refreshTree() {
    if (!this.connected || !this.online) return;
    const epoch = this.epoch;
    const request = ++this.treeRequest;
    try {
      let tree = await api.tree();
      if (epoch !== this.epoch || request !== this.treeRequest) return;
      for (const mutation of this.queue.values()) {
        if (mutation.kind === "delete_page") {
          tree = removeTreePages(tree, descendants(tree, mutation.pageId));
        } else if (mutation.kind === "patch_page" && !mutation.segments) {
          tree = renameTreePage(tree, mutation.pageId, mutation.title, mutation.updatedAt);
        } else {
          const id = mutation.kind === "create_page" ? mutation.localId : mutation.pageId;
          const page = this.pages.get(id) ?? await this.storage.getOffline("pages", id);
          if (epoch !== this.epoch || request !== this.treeRequest) return;
          if (page && this.queue.get(mutation.queueId) === mutation && (mutation.kind === "create_page" || tree.flatIndex[id])) {
            tree = updateTreePage(tree, { ...page, title: mutation.title });
          }
        }
      }
      this.tree = tree;
      this.expandInbox();
      this.revealActivePage();
      this.treeError = null;
      this.publish();
      await this.persist([
        ...this.treeChange(), { store: "meta", value: { key: "lastTreeSyncAt", value: tree.syncedAt } },
      ]);
    } catch (error) {
      if (epoch !== this.epoch || request !== this.treeRequest) return;
      this.treeError = error instanceof Error ? error.message : "Could not load the workspace.";
      this.publish();
    }
  }

  async openPage(id: string | null, history: "push" | "replace" | "none" = "push", flushPrevious = true) {
    const pageId = id ? this.aliases.get(id) ?? id : null;
    if (flushPrevious && pageId !== this.activePageId) void this.saveNow();
    const selection = ++this.selection;
    const epoch = this.epoch;
    const desiredRoute = workspaceRoute(pageId);
    const currentRoute = isStaticDemo() ? window.location.hash : window.location.pathname + window.location.search;
    if (desiredRoute !== currentRoute) {
      if (history === "push") window.history.pushState(null, "", desiredRoute);
      else if (history === "replace" || (pageId && pageId !== id)) {
        window.history.replaceState(window.history.state, "", desiredRoute);
      }
    }
    this.activePageId = pageId;
    this.pageError = null;
    this.pageLoading = !!pageId && !this.pages.has(pageId);
    this.revealActivePage();
    void this.persist([{ store: "meta", value: { key: "activePageId", value: pageId } }]);
    this.publish();
    if (!pageId) return;

    if (!this.pages.has(pageId)) {
      const cached = await this.storage.getOffline("pages", pageId);
      if (epoch !== this.epoch || selection !== this.selection) return;
      if (cached && !this.pages.has(pageId)) this.pages.set(pageId, this.withPendingRename(cached));
      this.pageLoading = !this.pages.has(pageId);
      this.publish();
    }
    if (this.connected && this.online && !pageId.startsWith("local-")) {
      await this.refreshPage();
    } else if (selection === this.selection) {
      this.pageLoading = false;
      this.publish();
    }
  }

  async refreshPage() {
    const id = this.activePageId;
    if (!id || !this.connected || !this.online || id.startsWith("local-")) return;
    const before = this.pages.get(id);
    if (before?.dirty || this.queue.has("delete:" + id)) return;
    const epoch = this.epoch;
    const selection = this.selection;
    this.pageError = null;

    try {
      const page = await api.page(id);
      if (epoch !== this.epoch || this.pages.get(id) !== before || this.queue.has("delete:" + id)) return;
      await this.persist([this.putPage(this.withPendingRename(cachePage(page)))]);
    } catch (error) {
      if (epoch === this.epoch && selection === this.selection) {
        this.pageError = error instanceof Error ? error.message : "Could not load this note.";
      }
    } finally {
      if (epoch === this.epoch) {
        if (selection === this.selection) this.pageLoading = false;
        this.publish();
      }
    }
  }

  editPage(id: string, edit: PageEdit) {
    id = this.aliases.get(id) ?? id;
    const page = this.pages.get(id);
    if (!page || this.queue.has("delete:" + id)) return;
    const blocks = edit.blocks ?? (edit.segments ? segmentsToCanonicalBlocks(edit.segments, page.blocks) : page.blocks);
    const segments = edit.segments ?? (edit.blocks ? canonicalBlocksToSegments(blocks) : page.segments);
    const title = edit.title ?? page.title;
    const updated = cachePage({
      ...page, title, segments, blocks,
      markdown: edit.blocks || edit.segments ? canonicalBlocksToMarkdown(blocks) : page.markdown,
    }, true, page.isLocalOnly);
    const changes = [this.putPage(updated)];
    const pendingCreate = this.queue.get("create:" + id);
    if (pendingCreate?.kind === "create_page") {
      changes.push(this.putMutation({ ...pendingCreate, title, markdown: updated.markdown, updatedAt: now() }));
    } else {
      const pendingPatch = this.queue.get("patch:" + id);
      const patch = pendingPatch?.kind === "patch_page" && pendingPatch.segments ? pendingPatch : patchMutation(updated, page);
      changes.push(this.putMutation({ ...patch, title, segments, updatedAt: now() }));
    }
    if (this.tree && (title !== page.title || !page.dirty)) {
      this.tree = updateTreePage(this.tree, updated);
      changes.push(...this.treeChange());
    }
    void this.persist(changes);
    this.publish();
    this.scheduleFlush();
  }

  private withPendingRename(page: CachedPageRecord): CachedPageRecord {
    const pending = this.queue.get("patch:" + page.id);
    return pending?.kind === "patch_page" && pending.title !== page.title ? renamedPage(page, pending.title) : page;
  }

  renamePage(id: string, title: string) {
    id = this.aliases.get(id) ?? id;
    const tree = this.tree;
    const entry = tree?.flatIndex[id];
    title = title.trim();
    if (!title) throw new Error("Enter a page title.");
    if (!tree || !entry) throw new Error("This page is no longer available.");
    if (entry.title === title) return;

    const updatedAt = now();
    const queueId = "patch:" + id;
    const create = this.queue.get("create:" + id);
    const patch = this.queue.get(queueId);
    const page = this.pages.get(id);
    const changes = [this.putMutation(create?.kind === "create_page"
      ? { ...create, title, updatedAt }
      : {
        kind: "patch_page", queueId, pageId: id, attempts: 0,
        expectedLastEditedTime: page?.lastEditedTime,
        ...(patch?.kind === "patch_page" ? patch : {}), title, updatedAt,
      })];
    if (page) changes.push(this.putPage(renamedPage(page, title, page.isLocalOnly)));
    ++this.treeRequest;
    this.tree = renameTreePage(tree, id, title, updatedAt);
    void this.persist([...changes, ...this.treeChange()]);
    this.publish();
    void this.saveNow();
  }

  async pageMarkdown(id: string): Promise<string> {
    id = this.aliases.get(id) ?? id;
    const epoch = this.epoch;
    const cached = this.pages.get(id) ?? await this.storage.getOffline("pages", id);
    if (epoch !== this.epoch || this.queue.has("delete:" + id)) throw new Error("This page is no longer available.");
    const current = this.pages.get(id) ?? cached;
    if (current) return current.markdown;
    if (!this.online || id.startsWith("local-")) throw new Error("Open this page online before copying it offline.");
    const remote = await api.page(id);
    if (epoch !== this.epoch || this.queue.has("delete:" + id)) throw new Error("This page is no longer available.");
    return this.pages.get(id)?.markdown ?? remote.markdown;
  }

  createPage(input: CreatePageRequest): string {
    const tree = this.tree;
    if (!tree) throw new Error("Open a workspace before capturing a note.");
    const parentId = this.aliases.get(input.parentId ?? "") ?? (input.parentId || tree.inboxPageId || tree.sections[0]?.id);
    if (!parentId) throw new Error("Choose a parent for this note.");
    const parent = tree.flatIndex[parentId];
    if (!parent) throw new Error("Choose a parent for this note.");
    const localId = "local-" + crypto.randomUUID();
    const createdAt = now();
    const title = input.title.trim() || "Untitled";
    const markdown = input.markdown ?? "";
    const blocks = markdownToCanonicalBlocks(markdown);
    const icon = input.icon ?? null;
    const page = cachePage({
      id: localId, title, icon, parentId, sectionId: parent.sectionId,
      pathTitles: [...parent.pathTitles, title], url: null, createdTime: createdAt,
      lastEditedTime: createdAt, blocks, segments: canonicalBlocksToSegments(blocks),
      markdown, opaqueBlocks: [], syncedAt: createdAt,
    }, true, true);
    this.tree = updateTreePage(tree, page);
    const mutation: CreateMutation = {
      queueId: "create:" + localId, kind: "create_page", localId, parentId,
      title, markdown, icon, createdAt, updatedAt: createdAt, attempts: 0,
    };
    void this.persist([this.putPage(page), this.putMutation(mutation), ...this.treeChange()]);
    void this.openPage(localId, "push", false);
    void this.saveNow();
    return localId;
  }

  async deletePage(id: string) {
    id = this.aliases.get(id) ?? id;
    const entry = this.tree?.flatIndex[id];
    const parentId = entry?.parentId;
    const subtree = descendants(this.tree, id);
    const changes: OfflineChange[] = [];
    for (const child of subtree) {
      this.pages.delete(child);
      changes.push({ store: "pages", remove: child }, this.removeMutation("patch:" + child));
      if (this.sending?.kind !== "create_page" || this.sending.localId !== child) {
        changes.push(this.removeMutation("create:" + child));
      }
    }
    if (!id.startsWith("local-")) {
      changes.push(this.putMutation({
        queueId: "delete:" + id, kind: "delete_page", pageId: id, title: entry?.title, updatedAt: now(), attempts: 0,
      }));
    }
    ++this.treeRequest;
    if (this.tree) this.tree = removeTreePages(this.tree, subtree);
    const saved = this.persist([...changes, ...this.treeChange()]);
    if (this.activePageId && subtree.has(this.activePageId)) {
      const fallback = parentId || this.tree?.inboxPageId || null;
      void this.openPage(fallback, "replace", false);
    }
    else this.publish();
    await saved;
    void this.saveNow();
  }

  private scheduleFlush() {
    clearTimeout(this.editTimer);
    this.editTimer = setTimeout(() => {
      this.editTimer = undefined;
      void this.flushQueue();
    }, editDelay);
  }

  saveNow() {
    clearTimeout(this.editTimer);
    this.editTimer = undefined;
    return this.flushQueue();
  }

  async retry() {
    if (!this.connected) return;
    this.networkOnline = navigator.onLine;
    this.publish();
    if (!this.online) return;
    const epoch = this.epoch;
    await this.saveNow();
    if (epoch === this.epoch) await Promise.all([this.refreshTree(), this.refreshPage()]);
  }

  flushQueue(): Promise<void> {
    if (this.flushInFlight) return this.flushInFlight;
    if (!this.connected || !this.online || !navigator.onLine || !this.queue.size) return Promise.resolve();
    const epoch = this.epoch;
    const flush = this.drain(epoch).finally(() => {
      if (epoch !== this.epoch) return;
      this.flushInFlight = undefined;
      this.publish();
    });
    this.flushInFlight = flush;
    this.publish();
    return flush;
  }

  private async drain(epoch: number) {
    // Wait for queued changes to reach IndexedDB before issuing a remote mutation.
    await this.storage.waitForOfflineWrites();
    if (epoch !== this.epoch) return;
    await Promise.all([...this.queue.values()].map(async (mutation) => {
      if (mutation.kind !== "create_page" || this.pages.has(mutation.localId)) return;
      const draft = await this.storage.getOffline("pages", mutation.localId);
      if (epoch === this.epoch && draft && this.queue.get(mutation.queueId) === mutation && !this.pages.has(draft.id)) {
        this.pages.set(draft.id, draft);
      }
    }));
    while (epoch === this.epoch && this.online && navigator.onLine) {
      const mutation = [...this.queue.values()]
        .filter((entry) => {
          if (entry.lastError === "CONFLICT") return false;
          return entry.kind === "create_page" ? !entry.parentId.startsWith("local-") : !entry.pageId.startsWith("local-");
        })
        .sort((a, b) => {
          const timeA = a.kind === "create_page" ? a.createdAt : a.updatedAt;
          const timeB = b.kind === "create_page" ? b.createdAt : b.updatedAt;
          return timeA.localeCompare(timeB);
        })[0];
      if (!mutation || this.editTimer) return;
      this.sending = mutation;
      this.publish();
      try {
        if (mutation.kind === "create_page") {
          if (!this.pages.has(mutation.localId)) throw new Error("The local draft could not be opened.");
          const { title, parentId, markdown, icon } = mutation;
          const page = await api.createPage({ title, parentId, markdown, icon });
          if (epoch !== this.epoch) return;
          await this.reconcileCreate(mutation, page);
        } else if (mutation.kind === "patch_page") {
          const { pageId, title, segments, baseBlocks, expectedLastEditedTime, forceOverwrite } = mutation;
          const { page } = await api.patchPage(pageId, { title, segments, baseBlocks, expectedLastEditedTime, forceOverwrite });
          if (epoch !== this.epoch) return;
          await this.reconcilePatch(mutation, page);
        } else {
          try {
            if (hasInspectorFlag()) await api.deletePage(mutation.pageId, mutation.title);
            else await api.deletePage(mutation.pageId);
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
          }
          if (epoch !== this.epoch) return;
          ++this.treeRequest;
          await this.persist([this.removeMutation(mutation.queueId)]);
        }
      } catch (error) {
        if (epoch !== this.epoch) return;
        const current = this.queue.get(mutation.queueId);
        if (current) {
          const conflict = error instanceof ApiError && error.status === 409 && current.kind === "patch_page";
          const lastError = conflict ? "CONFLICT" : error instanceof Error ? error.message : "Sync failed.";
          await this.persist([this.putMutation({ ...current, attempts: current.attempts + 1, lastError })]);
          if (!conflict) return;
        }
      } finally {
        if (epoch === this.epoch) {
          this.sending = undefined;
          this.publish();
        }
      }
    }
  }

  private async reconcileCreate(sent: CreateMutation, remote: PageDetailResponse) {
    const { localId } = sent;
    const epoch = this.epoch;
    const selection = this.selection;
    const local = this.pages.get(localId);
    const active = this.activePageId === localId;
    const pending = this.queue.get(sent.queueId);
    this.aliases.set(localId, remote.id);
    this.pages.delete(localId);
    ++this.treeRequest;
    const changes: OfflineChange[] = [{ store: "pages", remove: localId }, this.removeMutation(sent.queueId)];
    if (local) {
      const changed = pending?.kind === "create_page" && (pending.title !== sent.title || pending.markdown !== sent.markdown);
      const page = changed ? revision(remote, local.title, local.segments) : cachePage(remote);
      changes.push(this.putPage(page));
      if (changed) changes.push(this.putMutation(patchMutation(page, remote)));
      if (this.tree) this.tree = updateTreePage(this.tree, page, localId);
    } else {
      changes.push(this.putMutation({
        kind: "delete_page", queueId: "delete:" + remote.id, pageId: remote.id, title: remote.title, attempts: 0, updatedAt: now(),
      }));
    }
    for (const mutation of this.queue.values()) {
      if (mutation.kind === "create_page" && mutation.parentId === localId) {
        changes.push(this.putMutation({ ...mutation, parentId: remote.id }));
        const child = this.pages.get(mutation.localId);
        if (child) changes.push(this.putPage({ ...child, parentId: remote.id }));
      } else if (mutation.kind !== "create_page" && mutation.pageId === localId) {
        changes.push(this.removeMutation(mutation.queueId));
        changes.push(this.putMutation({
          ...mutation, pageId: remote.id, queueId: mutation.queueId.replace(localId, remote.id),
        }));
      }
    }
    if (this.expanded.includes(localId)) {
      this.expanded = this.expanded.map((id) => id === localId ? remote.id : id);
      changes.push({ store: "meta", value: { key: "expandedSectionIds", value: this.expanded } });
    }
    if (active) {
      this.activePageId = remote.id;
      changes.push({ store: "meta", value: { key: "activePageId", value: remote.id } });
    }
    await this.persist([...changes, ...this.treeChange()]);
    if (active && epoch === this.epoch && selection === this.selection && routePageId() === localId) {
      window.history.replaceState(window.history.state, "", workspaceRoute(remote.id));
    }
  }

  private async reconcilePatch(sent: PatchMutation, remote: PageDetailResponse) {
    const pending = this.queue.get(sent.queueId);
    if (pending?.kind !== "patch_page") return;
    ++this.treeRequest;
    const changed = sent !== pending;
    const page = !changed ? cachePage(remote)
      : pending.segments ? revision(remote, pending.title, pending.segments) : renamedPage(remote, pending.title);
    const queueChange = !changed ? this.removeMutation(sent.queueId)
      : this.putMutation(pending.segments ? patchMutation(page, remote) : { ...pending, expectedLastEditedTime: remote.lastEditedTime });
    if (this.tree) this.tree = updateTreePage(this.tree, page);
    await this.persist([queueChange, this.putPage(page), ...this.treeChange()]);
  }

  async loadLatest(id: string) {
    const epoch = this.epoch;
    const pending = this.queue.get("patch:" + id);
    if (pending?.lastError !== "CONFLICT") return;
    const remote = await api.page(id);
    if (epoch !== this.epoch) return;
    if (this.queue.get(pending.queueId) !== pending) {
      throw new Error("The draft changed while loading the latest note. Try again when you’re ready to discard it.");
    }
    const page = cachePage(remote);
    ++this.treeRequest;
    if (this.tree) this.tree = updateTreePage(this.tree, page);
    await this.persist([this.removeMutation(pending.queueId), this.putPage(page), ...this.treeChange()]);
    this.publish();
  }

  async keepMine(id: string) {
    const pending = this.queue.get("patch:" + id);
    if (pending?.kind !== "patch_page" || pending.lastError !== "CONFLICT") return;
    const saved = this.persist([this.putMutation({ ...pending, lastError: undefined, forceOverwrite: true })]);
    this.publish();
    await saved;
    await this.saveNow();
  }
}
