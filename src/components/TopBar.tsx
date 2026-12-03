import { useEffect, useRef, useState, type RefObject } from "react";
import { Icon, MenuIcon } from "./Icons";

export type SyncLabel = "Saved" | "Syncing" | "Retry" | "Offline" | `Offline · ${number} queued` | "Changes queued";

export function SyncIndicator({ label, onRetry }: { label: SyncLabel; onRetry: () => void }) {
  const tone = label === "Saved" ? "ok" : label === "Retry" ? "error" : "pending";
  const text = <><span className="sync-dot" data-tone={tone} data-syncing={label === "Syncing"} />{label}</>;
  return label === "Retry" ?
    <button className="sync-indicator" type="button" title="Retry sync" onClick={onRetry}>{text}</button> :
    <span className="sync-indicator" role="status">{text}</span>;
}

export function TopBar({ toggleRef, mobile, sidebarOpen, onSidebar, breadcrumb, syncLabel, onRetry, hasPage,
  editable, editing, onToggleEdit, onRefresh, onCopy, onArchive, onInspector, scrolled }: {
  toggleRef: RefObject<HTMLButtonElement | null>; mobile: boolean; sidebarOpen: boolean; onSidebar: () => void;
  breadcrumb: string; syncLabel: SyncLabel; onRetry: () => void; hasPage: boolean; editable: boolean;
  editing: boolean; scrolled: boolean; onToggleEdit: () => void; onRefresh: () => void; onCopy: () => void; onArchive: () => void;
  onInspector?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setMenuOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menuOpen]);

  function action(callback: () => void) {
    setMenuOpen(false);
    trigger.current?.focus({ preventScroll: true });
    callback();
  }

  return <header className="topbar" data-scrolled={scrolled}>
    <button className="icon-button sidebar-toggle" type="button" ref={toggleRef}
      aria-label={sidebarOpen ? (mobile ? "Close navigation" : "Hide sidebar") : (mobile ? "Open navigation" : "Show sidebar")}
      aria-expanded={sidebarOpen} aria-controls="workspace-navigation" onClick={onSidebar}>
      <MenuIcon open={sidebarOpen} />
    </button>
    <div className="breadcrumb" title={breadcrumb}>{breadcrumb}</div>
    <SyncIndicator label={syncLabel} onRetry={onRetry} />
    {onInspector && <button className="inspector-trigger" type="button" aria-haspopup="dialog" onClick={onInspector}>Inspector</button>}
    {hasPage && <>
      {!mobile && <button type="button" className="mode-switch" data-editing={editing} disabled={!editable}
        aria-label={editing ? "Done editing" : "Edit note"} aria-pressed={editing} onClick={onToggleEdit}>
        <span className="mode-track" aria-hidden="true">
          <span className="mode-thumb" />
          <span>Read</span><span>{editing ? "Done" : "Edit"}</span>
        </span>
      </button>}
      <div className="page-menu" ref={menu}>
        <button type="button" className="icon-button" aria-label="Page options" aria-expanded={menuOpen}
          ref={trigger} onClick={() => setMenuOpen(!menuOpen)}><Icon name="dots" /></button>
        <div className="page-menu-items" role="group" aria-label="Page actions" data-open={menuOpen} inert={!menuOpen} aria-hidden={!menuOpen || undefined}
          onBlur={(event) => {
            if (!event.currentTarget.parentElement?.contains(event.relatedTarget)) setMenuOpen(false);
          }}>
          <button type="button" onClick={() => action(onRefresh)}><Icon name="refresh" /> Refresh page</button>
          <button type="button" disabled={!editable} onClick={() => action(onCopy)}><Icon name="copy" /> Copy Markdown</button>
          <button type="button" disabled={!editable} className="danger" onClick={() => action(onArchive)}><Icon name="archive" /> Archive page</button>
        </div>
      </div>
    </>}
  </header>;
}
