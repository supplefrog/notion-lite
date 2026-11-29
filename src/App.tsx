import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AppMode, AuthStatusResponse, CreatePageRequest } from "../shared/types";
import { Icon } from "./components/Icons";
import { LockScreen } from "./components/LockScreen";
import { Modal } from "./components/Modal";
import { NoteEditor } from "./components/NoteEditor";
import { QuickCaptureModal } from "./components/QuickCaptureModal";
import { SearchPalette } from "./components/SearchPalette";
import { Sidebar } from "./components/Sidebar";
import { Toast } from "./components/Toast";
import { TopBar, type SyncLabel } from "./components/TopBar";
import { advanceApiSession, api, setUnauthorizedHandler } from "./lib/api";
import { routePageId, WorkspaceSync } from "./lib/sync";

type Overlay = "search" | "capture" | "archive" | "signout";

function useMobileLayout() {
  const [mobile, setMobile] = useState(() => window.matchMedia("(max-width: 899.98px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 899.98px)");
    const update = () => setMobile(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return mobile;
}

export default function App() {
  const [workspace] = useState(() => new WorkspaceSync());
  const state = useSyncExternalStore(workspace.subscribe, workspace.getSnapshot);
  const [session, setSession] = useState<"checking" | "open" | "locked">("checking");
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse>();
  const [notice, setNotice] = useState("");
  const [editing, setEditing] = useState(false);
  const [desktopSidebar, setDesktopSidebar] = useState(true);
  const [mobileDrawer, setMobileDrawer] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>();
  const [toast, setToast] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const mobile = useMobileLayout();
  const sidebarOpen = mobile ? mobileDrawer : desktopSidebar;
  const modalDrawer = mobile && mobileDrawer;
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const noteScroll = useRef<HTMLDivElement>(null);
  const scrollPositions = useRef(new Map<string, number>());
  const previousPage = useRef<string | null>(null);
  const restoringDrawerFocus = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wipePending = useRef<Promise<void>>(Promise.resolve());
  const sessionChannel = useRef<BroadcastChannel | null>(null);

  const showToast = useCallback((message: string) => {
    clearTimeout(toastTimer.current);
    setToast(message);
    toastTimer.current = setTimeout(() => setToast(""), 2800);
  }, []);

  const lock = useCallback((message = "", broadcast = false) => {
    advanceApiSession();
    if (broadcast) sessionChannel.current?.postMessage("locked");
    setSession("locked");
    setEditing(false);
    setOverlay(undefined);
    setMobileDrawer(false);
    setToast("");
    setNotice(message);
    scrollPositions.current.clear();
    previousPage.current = null;
    wipePending.current = workspace.reset().catch(() => {
      setNotice("Couldn’t fully clear offline storage. Close other Notion Lite tabs and try again.");
    });
    return wipePending.current;
  }, [workspace]);

  useEffect(() => {
    let alive = true;
    let expired = false;
    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel === "function") channel = new BroadcastChannel("notion-lite-session");
    } catch {
      // Per-tab session checks still apply in restricted browser contexts.
    }
    sessionChannel.current = channel;
    if (channel) channel.onmessage = ({ data }) => {
      if (data === "locked") {
        expired = true;
        void lock("This workspace was locked in another tab.");
      }
    };
    setUnauthorizedHandler(() => {
      expired = true;
      void lock("Your session expired. Unlock to continue.", true);
    });
    const stop = workspace.listen();
    const hydration = workspace.hydrateFromCache().then((cached) => {
      if (alive && !expired && cached) setSession((value) => value === "checking" ? "open" : value);
      return cached;
    }).catch(() => false);
    void api.authStatus().then(async (status) => {
      if (!alive || expired) return;
      setAuthStatus(status);
      if (!status.authenticated) {
        expired = true;
        await lock();
        return;
      }
      await hydration;
      if (alive && !expired) {
        setSession("open");
        await workspace.connect(navigator.onLine, status.mode);
      }
    }).catch(async () => {
      const cached = await hydration;
      if (!alive || expired) return;
      if (cached) await workspace.connect(false);
      else {
        setNotice("The workspace is offline. Connect to unlock.");
        setSession("locked");
      }
    });
    return () => {
      alive = false;
      stop();
      channel?.close();
      sessionChannel.current = null;
      clearTimeout(toastTimer.current);
      setUnauthorizedHandler();
    };
  }, [workspace, lock]);

  const closeDrawer = useCallback(() => {
    restoringDrawerFocus.current = true;
    setMobileDrawer(false);
  }, []);

  useLayoutEffect(() => {
    if (!modalDrawer && restoringDrawerFocus.current) {
      restoringDrawerFocus.current = false;
      sidebarToggle.current?.focus({ preventScroll: true });
    }
  }, [modalDrawer]);

  useEffect(() => {
    if (!mobile) setMobileDrawer(false);
  }, [mobile]);

  const toggleSidebar = useCallback(() => {
    if (!mobile) setDesktopSidebar((value) => !value);
    else if (mobileDrawer) closeDrawer();
    else setMobileDrawer(true);
  }, [mobile, mobileDrawer, closeDrawer]);

  const openOverlay = useCallback((value: Overlay) => {
    setSignOutError("");
    setOverlay(value);
  }, []);

  useEffect(() => {
    if (session !== "open") return;
    function shortcut(event: KeyboardEvent) {
      if (event.key === "Escape" && modalDrawer && !overlay) {
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey)) return;
      switch (event.key.toLowerCase()) {
        case "k": event.preventDefault(); openOverlay("search"); break;
        case "n":
          event.preventDefault();
          if (state.tree?.inboxPageId) openOverlay("capture");
          break;
        case "s": event.preventDefault(); void workspace.saveNow(); break;
        case "\\": event.preventDefault(); if (!overlay) toggleSidebar(); break;
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [session, modalDrawer, overlay, closeDrawer, openOverlay, state.tree?.inboxPageId, workspace, toggleSidebar]);

  useLayoutEffect(() => {
    const id = state.activePageId;
    if (previousPage.current === id) return;
    const before = previousPage.current;
    previousPage.current = id;
    if (before && id && workspace.isResolvedPage(before, id)) {
      scrollPositions.current.set(id, scrollPositions.current.get(before) ?? 0);
      scrollPositions.current.delete(before);
      return;
    }
    if (noteScroll.current) noteScroll.current.scrollTop = id ? scrollPositions.current.get(id) ?? 0 : 0;
  }, [state.activePageId, workspace]);

  const navigate = useCallback((id: string | null, fromHistory = false) => {
    if (id !== workspace.getSnapshot().activePageId) setEditing(false);
    void workspace.openPage(id, fromHistory ? "none" : "push");
    if (modalDrawer) closeDrawer();
    setOverlay(undefined);
  }, [workspace, modalDrawer, closeDrawer]);

  useEffect(() => {
    if (session !== "open") return;
    const pop = () => navigate(routePageId(), true);
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, [session, navigate]);

  async function unlock(mode: AppMode) {
    await wipePending.current;
    advanceApiSession();
    setNotice("");
    setSession("open");
    void workspace.openPage(routePageId(), "none", false);
    await workspace.connect(navigator.onLine, mode);
  }

  async function signOut() {
    setSigningOut(true);
    setSignOutError("");
    try {
      await api.logout();
      window.history.replaceState(null, "", "/");
      await lock("", true);
    } catch {
      setSignOutError("Couldn’t sign out. Check your connection and try again.");
    } finally {
      setSigningOut(false);
    }
  }

  function capture(input: CreatePageRequest) {
    workspace.createPage(input);
    setEditing(false);
    if (modalDrawer) closeDrawer();
    setOverlay(undefined);
  }

  const { page, activePageId, online, syncing, queued, tree, queueError, pageError, treeError, pageLoading } = state;
  const syncLabel: SyncLabel = !online ? (queued ? `Offline · ${queued} queued` : "Offline")
    : syncing ? "Syncing" : queueError || treeError || pageError ? "Retry"
      : !tree ? "Syncing" : queued ? "Changes queued" : "Saved";
  const retry = () => { void workspace.retry(); };
  const breadcrumb = (activePageId ? tree?.flatIndex[activePageId]?.pathTitles ?? page?.pathTitles : undefined)
    ?.slice(0, -1).join(" / ") || "Workspace";
  const closeOverlay = () => { if (!signingOut) setOverlay(undefined); };

  async function copy() {
    if (!page) return;
    try {
      await navigator.clipboard.writeText(page.markdown);
      showToast("Markdown copied");
    } catch {
      showToast("Couldn’t copy Markdown");
    }
  }

  if (session === "checking") return <main className="startup" aria-busy="true" aria-label="Opening Notion Lite">
    <img src="/icons/icon.svg" alt="" width="48" height="48" />
  </main>;
  if (session === "locked") return <LockScreen status={authStatus} notice={notice} onUnlock={(mode) => { void unlock(mode); }} />;

  return <div className="app-shell" data-mobile={mobile} data-sidebar={sidebarOpen}>
    <Sidebar tree={tree} treeError={treeError} mobile={mobile} open={sidebarOpen} close={closeDrawer}
      activeId={activePageId} expanded={state.expanded} openPage={navigate}
      toggle={(id) => workspace.setExpanded(state.expanded.includes(id) ? state.expanded.filter((item) => item !== id) : [...state.expanded, id])}
      search={() => openOverlay("search")} capture={() => openOverlay("capture")} signOut={() => openOverlay("signout")}
      syncLabel={syncLabel} onRetry={retry} />
    <div className="workspace-main" inert={modalDrawer}>
      <TopBar toggleRef={sidebarToggle} mobile={mobile} sidebarOpen={sidebarOpen} onSidebar={toggleSidebar} breadcrumb={breadcrumb}
        syncLabel={syncLabel} onRetry={retry} hasPage={!!activePageId} editable={!!page} editing={editing}
        onToggleEdit={() => { if (editing) void workspace.saveNow(); setEditing(!editing); }}
        onRefresh={retry} onCopy={() => { void copy(); }} onArchive={() => openOverlay("archive")} />
      <main className="note-scroll" ref={noteScroll} data-editing={editing}
        onScroll={(event) => {
          if (activePageId) scrollPositions.current.set(activePageId, event.currentTarget.scrollTop);
        }}>
        {state.storageLimited && <p className="storage-warning" role="status">Offline storage is unavailable. Keep this tab open until your changes sync.</p>}
        {page ? <>
          {pageError && <p className="note-message error" role="status">{pageError}</p>}
          <NoteEditor page={page} editing={editing} conflict={state.conflict} onOpenPage={navigate}
            onEdit={(edit) => workspace.editPage(page.id, edit)}
            onLoadLatest={() => workspace.loadLatest(page.id)} onKeepMine={() => workspace.keepMine(page.id)} />
        </> : <section className="empty-note">
          <Icon name="note" />
          <h1>{pageLoading ? "Opening note…" : activePageId ? "Note unavailable" : treeError ? "Workspace unavailable" : "Open a note"}</h1>
          {pageError || treeError ? <><p>{pageError || treeError}</p><button className="button" type="button" onClick={retry}>Retry</button></>
            : activePageId && !online ? <p>This note hasn’t been saved on this device.</p>
              : !activePageId && <button className="button" type="button" onClick={() => openOverlay("search")}><Icon name="search" /> Search notes</button>}
        </section>}
      </main>
      {!editing && !!tree?.inboxPageId && <button className="capture-fab" type="button" aria-label="Quick Capture"
        title="Quick Capture" onClick={() => openOverlay("capture")}><Icon name="plus" /></button>}
    </div>
    {overlay === "capture" && tree && <QuickCaptureModal tree={tree} close={closeOverlay} onCreate={capture} />}
    {overlay === "search" && <SearchPalette tree={tree} online={online} close={closeOverlay} onOpen={navigate} />}
    {overlay === "archive" && page && <Modal title={page.id.startsWith("local-") ? "Discard this note?" : "Archive this note?"} close={closeOverlay}>
      <p>{page.id.startsWith("local-") ? "The local draft and its edits will be removed." : "The note and its subpages will move to Notion’s trash when synced."}</p>
      <div className="dialog-actions">
        <button className="button" data-initial-focus type="button" onClick={closeOverlay}>Cancel</button>
        <button className="button danger-button" type="button" onClick={() => {
          setOverlay(undefined);
          setEditing(false);
          void workspace.deletePage(page.id);
        }}>{page.id.startsWith("local-") ? "Discard note" : "Archive note"}</button>
      </div>
    </Modal>}
    {overlay === "signout" && <Modal title="Sign out?" close={closeOverlay}>
      <p>{queued ? "This will clear offline notes and any changes waiting to sync on this device." : "This will clear the notes stored on this device."}</p>
      {signOutError && <p role="alert" className="error">{signOutError}</p>}
      <div className="dialog-actions">
        <button className="button" type="button" data-initial-focus disabled={signingOut} onClick={closeOverlay}>Cancel</button>
        <button className="button primary" type="button" disabled={signingOut} onClick={() => { void signOut(); }}>
          {signingOut ? "Signing out…" : "Sign out"}
        </button>
      </div>
    </Modal>}
    <Toast message={toast} />
  </div>;
}
