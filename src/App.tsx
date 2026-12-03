import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AppMode, AuthStatusResponse, CreatePageRequest } from "../shared/types";
import { BrandMark, Icon } from "./components/Icons";
import { LockScreen } from "./components/LockScreen";
import { Modal } from "./components/Modal";
import { NoteEditor } from "./components/NoteEditor";
import { PageActions, RenamePage } from "./components/PageActions";
import { QuickCaptureModal } from "./components/QuickCaptureModal";
import { SearchPalette } from "./components/SearchPalette";
import { Sidebar } from "./components/Sidebar";
import { SyncInspector } from "./components/SyncInspector";
import { ThumbDock } from "./components/ThumbDock";
import { Toast } from "./components/Toast";
import { TopBar, type SyncLabel } from "./components/TopBar";
import { advanceApiSession, api, hasInspectorFlag, isDemoMode, setUnauthorizedHandler, wantsLocalDemo } from "./lib/api";
import { useDrawerSwipe } from "./lib/drawer-swipe";
import { routePageId, workspaceRoute, WorkspaceSync } from "./lib/sync";
import { clearSyncLog } from "./lib/sync-log";

type Overlay = "search" | "capture" | "page-actions" | "rename" | "archive" | "signout" | "inspector";
type OverlayState = { kind: Overlay; closing: boolean; pageId?: string };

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
  const [overlay, setOverlay] = useState<OverlayState>();
  const [scrolled, setScrolled] = useState(false);
  const [dockHidden, setDockHidden] = useState(false);
  const [toast, setToast] = useState("");
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const mobile = useMobileLayout();
  const sidebarOpen = mobile ? mobileDrawer : desktopSidebar;
  const modalDrawer = mobile && mobileDrawer;
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const noteScroll = useRef<HTMLElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const dockEdit = useRef<HTMLButtonElement>(null);
  const scrollAnchor = useRef(0);
  const restoreEditFocus = useRef(false);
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
    clearSyncLog();
    previousPage.current = null;
    wipePending.current = workspace.reset().catch(() => {
      setNotice("Couldn’t fully clear offline storage. Close other Twilight Notes tabs and try again.");
    });
    return wipePending.current;
  }, [workspace]);

  useEffect(() => {
    let alive = true;
    let expired = false;
    let channel: BroadcastChannel | null = null;
    function beginHydration(showCached = true) {
      if (!alive || expired) return Promise.resolve(false);
      try {
        if (!isDemoMode() && typeof BroadcastChannel === "function") channel = new BroadcastChannel("notion-lite-session");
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
      if (!showCached) return Promise.resolve(false);
      return workspace.hydrateFromCache().then((cached) => {
        if (alive && !expired && cached) setSession((value) => value === "checking" ? "open" : value);
        return cached;
      }).catch(() => false);
    }
    setUnauthorizedHandler(() => {
      expired = true;
      void lock("Your session expired. Unlock to continue.", true);
    });
    const stop = workspace.listen();
    const statusRequest = api.authStatus();
    // Resolve the mock opt-in before opening an IndexedDB namespace.
    const hydration = wantsLocalDemo()
      ? statusRequest.then((status) => beginHydration(status.authenticated), () => beginHydration())
      : beginHydration();
    void statusRequest.then(async (status) => {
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
    if (!modalDrawer && !overlay && restoringDrawerFocus.current) {
      restoringDrawerFocus.current = false;
      sidebarToggle.current?.focus({ preventScroll: true });
    }
  }, [modalDrawer, overlay]);

  useEffect(() => {
    if (!mobile) setMobileDrawer(false);
  }, [mobile]);

  const toggleSidebar = useCallback(() => {
    if (!mobile) setDesktopSidebar((value) => !value);
    else if (mobileDrawer) closeDrawer();
    else setMobileDrawer(true);
  }, [mobile, mobileDrawer, closeDrawer]);

  const drawerSwipe = useDrawerSwipe({
    enabled: mobile && !overlay, open: modalDrawer, reading: !editing,
    onOpen: () => setMobileDrawer(true), onClose: closeDrawer,
  });

  const openOverlay = useCallback((kind: Overlay, pageId?: string) => {
    setSignOutError("");
    setOverlay({ kind, closing: false, pageId });
  }, []);

  const openCapture = useCallback(() => {
    openOverlay("capture");
  }, [openOverlay]);

  const openArchive = useCallback(() => {
    openOverlay("archive", workspace.getSnapshot().page?.id);
  }, [openOverlay, workspace]);

  const openPageActions = useCallback((id: string) => {
    openOverlay("page-actions", id);
  }, [openOverlay]);

  const dismissOverlay = useCallback(() => {
    setOverlay((current) => current ? { ...current, closing: true } : current);
  }, []);

  const finishOverlay = useCallback(() => {
    setOverlay((current) => current?.closing ? undefined : current);
  }, []);

  useLayoutEffect(() => {
    const element = shell.current;
    const viewport = window.visualViewport;
    if (!element || !viewport || !mobile || session !== "open") return;
    const measure = () => {
      const offset = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
      element.style.setProperty("--keyboard-offset", `${offset}px`);
      element.dataset.keyboard = String(offset > 0);
    };
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
      element.style.removeProperty("--keyboard-offset");
      delete element.dataset.keyboard;
    };
  }, [mobile, session]);

  function handleScroll(element: HTMLElement) {
    const top = element.scrollTop;
    setScrolled(top > 1);
    if (!mobile || editing) return;
    const distance = top - scrollAnchor.current;
    const nearEdge = top <= 24 || element.scrollHeight - top - element.clientHeight <= 48;
    if (nearEdge || Math.abs(distance) >= 12) {
      setDockHidden(!nearEdge && distance > 0);
      scrollAnchor.current = top;
    }
  }

  function toggleEditing() {
    if (editing) {
      void workspace.saveNow();
      restoreEditFocus.current = mobile && document.documentElement.dataset.inputModality === "keyboard";
    }
    setDockHidden(false);
    scrollAnchor.current = noteScroll.current?.scrollTop ?? 0;
    setEditing(!editing);
  }

  useLayoutEffect(() => {
    if (!editing && restoreEditFocus.current) {
      restoreEditFocus.current = false;
      dockEdit.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  useEffect(() => {
    if (session !== "open") return;
    function shortcut(event: KeyboardEvent) {
      if (mobile && event.key === "Tab") setDockHidden(false);
      if (event.key === "Escape" && modalDrawer && !overlay) {
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (event.defaultPrevented || event.isComposing || overlay?.kind === "inspector" || !(event.ctrlKey || event.metaKey)) return;
      switch (event.key.toLowerCase()) {
        case "k": event.preventDefault(); openOverlay("search"); break;
        case "n":
          event.preventDefault();
          if (state.tree?.sections.length) openCapture();
          break;
        case "s": event.preventDefault(); void workspace.saveNow(); break;
        case "\\": event.preventDefault(); if (!overlay) toggleSidebar(); break;
      }
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [session, mobile, modalDrawer, overlay, closeDrawer, openCapture, openOverlay, state.tree?.sections.length, workspace, toggleSidebar]);

  useLayoutEffect(() => {
    const id = state.activePageId;
    const before = previousPage.current;
    if (before === id) return;
    previousPage.current = id;
    if (before && id && workspace.isResolvedPage(before, id)) return;
    if (noteScroll.current) noteScroll.current.scrollTop = 0;
    scrollAnchor.current = 0;
    setScrolled(false);
    setDockHidden(false);
  }, [state.activePageId, workspace]);

  const navigate = useCallback((id: string | null, fromHistory = false) => {
    if (id !== workspace.getSnapshot().activePageId) setEditing(false);
    void workspace.openPage(id, fromHistory ? "none" : "push");
    if (modalDrawer) closeDrawer();
    dismissOverlay();
  }, [workspace, modalDrawer, closeDrawer, dismissOverlay]);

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
      window.history.replaceState(null, "", workspaceRoute(null));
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
    dismissOverlay();
  }

  const { page, activePageId, online, syncing, queued, tree, queueError, pageError, treeError, pageLoading } = state;
  const demo = isDemoMode();
  const showInspector = demo || hasInspectorFlag();
  const syncLabel: SyncLabel = !online ? (queued ? `Offline · ${queued} queued` : "Offline")
    : syncing ? "Syncing" : queueError || treeError || pageError ? "Retry"
      : !tree ? "Syncing" : queued ? "Changes queued" : "Saved";
  const retry = () => { void workspace.retry(); };
  const breadcrumb = (activePageId ? tree?.flatIndex[activePageId]?.pathTitles ?? page?.pathTitles : undefined)
    ?.slice(0, -1).join(" / ") || "Workspace";
  const closeOverlay = () => { if (!signingOut) dismissOverlay(); };
  const presence = { open: !overlay?.closing, onExited: finishOverlay };
  const targetId = overlay?.pageId ? workspace.resolvePageId(overlay.pageId) : undefined;
  const targetPage = targetId ? tree?.flatIndex[targetId] : undefined;
  const localTarget = targetId?.startsWith("local-");

  useEffect(() => {
    if ((overlay?.kind === "page-actions" || overlay?.kind === "rename") && !targetPage) setOverlay(undefined);
  }, [overlay?.kind, targetPage]);

  async function copy(id: string) {
    try {
      const markdown = page?.id === id ? page.markdown : await workspace.pageMarkdown(id);
      await navigator.clipboard.writeText(markdown);
      showToast("Markdown copied");
    } catch (error) {
      if (!online && error instanceof Error && error.message.startsWith("Open this page online")) {
        showToast(error.message);
        return;
      }
      showToast("Couldn’t copy Markdown");
    }
  }

  if (session === "checking") return <main className="startup" aria-busy="true" aria-label="Opening Twilight Notes">
    <BrandMark size={48} />
  </main>;
  if (session === "locked") return <LockScreen status={authStatus} notice={notice} onUnlock={(mode) => { void unlock(mode); }} />;

  return <div className="app-shell" ref={shell} data-mobile={mobile} data-sidebar={sidebarOpen} {...drawerSwipe}>
    <Sidebar tree={tree} treeError={treeError} mobile={mobile} open={sidebarOpen} close={closeDrawer}
      activeId={activePageId} expanded={state.expanded} openPage={navigate}
      toggle={(id) => workspace.setExpanded(state.expanded.includes(id) ? state.expanded.filter((item) => item !== id) : [...state.expanded, id])}
      search={() => openOverlay("search")} capture={openCapture}
      signOut={demo ? undefined : () => openOverlay("signout")} pageActions={openPageActions} />
    <div className="workspace-main" inert={modalDrawer} aria-hidden={modalDrawer || undefined}>
      <TopBar toggleRef={sidebarToggle} mobile={mobile} sidebarOpen={sidebarOpen} onSidebar={toggleSidebar} breadcrumb={breadcrumb}
        syncLabel={syncLabel} onRetry={retry} hasPage={!!activePageId} editable={!!page} editing={editing} scrolled={scrolled}
        onToggleEdit={toggleEditing} onInspector={showInspector ? () => openOverlay("inspector") : undefined}
        onRefresh={retry} onCopy={() => { if (page) void copy(page.id); }} onArchive={openArchive} />
      <main className="note-scroll" ref={noteScroll} data-editing={editing}
        onScroll={(event) => handleScroll(event.currentTarget)}>
        {state.storageLimited && <p className="storage-warning" role="status">Offline storage is unavailable. Keep this tab open until your changes sync.</p>}
        {page ? <>
          {pageError && <p className="note-message error" role="status">{pageError}</p>}
          <NoteEditor page={page} editing={editing} conflict={state.conflict} onOpenPage={navigate}
            onEnterEdit={toggleEditing} onDone={toggleEditing}
            onEdit={(edit) => workspace.editPage(page.id, edit)}
            onLoadLatest={() => workspace.loadLatest(page.id)} onKeepMine={() => workspace.keepMine(page.id)} />
        </> : <section className="empty-note">
          <Icon name="note" />
          <h1>{pageLoading ? "Opening note…" : activePageId ? "Note unavailable" : treeError ? "Workspace unavailable" : "Open a note"}</h1>
          {pageError || treeError ? <><p>{pageError || treeError}</p><button className="button" type="button" onClick={retry}>Retry</button></>
            : activePageId && !online ? <p>This note hasn’t been saved on this device.</p>
              : !activePageId && !mobile && <button className="button" type="button" onClick={() => openOverlay("search")}><Icon name="search" /> Search notes</button>}
        </section>}
      </main>
      {mobile && <ThumbDock hidden={modalDrawer || dockHidden} editing={editing} canEdit={!!page}
        canCapture={!!tree?.sections.length} editRef={dockEdit} search={() => openOverlay("search")}
        edit={toggleEditing} capture={openCapture} />}
    </div>
    {overlay?.kind === "capture" && tree && <QuickCaptureModal key={overlay.pageId ?? "capture"} tree={tree}
      initialParentId={targetId} activePageId={activePageId} resolveParentId={workspace.resolvePageId}
      close={closeOverlay} onCreate={capture} {...presence} />}
    {overlay?.kind === "search" && <SearchPalette tree={tree} online={online} close={closeOverlay} onOpen={navigate} {...presence} />}
    {overlay?.kind === "inspector" && <SyncInspector workspace={workspace} state={state} demo={demo}
      close={closeOverlay} {...presence} onReset={async () => {
        setEditing(false);
        await workspace.resetDemoWorkspace();
      }} />}
    {overlay?.kind === "page-actions" && targetPage && <PageActions key={overlay.pageId} page={targetPage}
      close={closeOverlay} {...presence}
      onSubpage={() => openOverlay("capture", targetPage.id)}
      onRename={() => openOverlay("rename", targetPage.id)}
      onCopy={() => { dismissOverlay(); void copy(targetPage.id); }}
      onArchive={() => openOverlay("archive", targetPage.id)} />}
    {overlay?.kind === "rename" && targetPage && <RenamePage key={overlay.pageId} page={targetPage}
      close={closeOverlay} {...presence} onRename={(title) => {
        workspace.renamePage(targetPage.id, title);
        dismissOverlay();
        showToast(online || localTarget ? "Page renamed" : "Page renamed · queued to sync");
      }} />}
    {overlay?.kind === "archive" && targetId && <Modal key="archive" {...presence}
      title={localTarget ? "Discard this note?" : "Archive this note?"} close={closeOverlay}>
      <p>{targetPage && <strong>{targetPage.title}. </strong>}
        {localTarget ? "The local draft, its subpages, and their edits will be removed." : "The note and its subpages will move to Notion’s trash when synced."}</p>
      <div className="dialog-actions">
        <button className="button" data-initial-focus type="button" onClick={closeOverlay}>Cancel</button>
        <button className="button danger-button" type="button" onClick={() => {
          dismissOverlay();
          void workspace.deletePage(targetId);
          if (activePageId !== workspace.getSnapshot().activePageId) setEditing(false);
          showToast(localTarget ? "Draft discarded" : "Archive queued");
        }}>{localTarget ? "Discard note" : "Archive note"}</button>
      </div>
    </Modal>}
    {overlay?.kind === "signout" && <Modal key="signout" title="Sign out?" close={closeOverlay} {...presence}>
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
