import { useEffect, useRef, useSyncExternalStore, type PointerEvent } from "react";
import type { TreeNode, TreeResponse } from "../../shared/types";
import { getResolvedTheme, getThemePreference, setThemePreference, subscribeToTheme } from "../lib/theme";
import { Icon, MenuIcon, ThemeIcon } from "./Icons";
import { SyncIndicator, type SyncLabel } from "./TopBar";

interface TreeProps {
  activeId: string | null; expanded: readonly string[];
  openPage: (id: string) => void; toggle: (id: string) => void;
}

function TreeBranch({ node, activeId, expanded, openPage, toggle }: TreeProps & { node: TreeNode }) {
  const open = expanded.includes(node.id);
  return <li className="tree-branch" data-section={node.isSection}>
    <div className="tree-row" data-current={activeId === node.id}>
      {node.children.length > 0 && <button className="icon-button disclosure" type="button" title={open ? "Collapse" : "Expand"}
        aria-expanded={open} aria-label={(open ? "Collapse " : "Expand ") + node.title}
        onClick={() => toggle(node.id)}><Icon name="chevron" /></button>}
      <a className="tree-link" href={"/p/" + encodeURIComponent(node.id)} aria-current={activeId === node.id ? "page" : undefined}
        title={node.title} onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openPage(node.id);
        }}>
        {node.icon && !/^(?:https?:\/\/)/i.test(node.icon) ? <span className="tree-emoji" aria-hidden="true">{node.icon}</span> : <Icon name="note" />}
        <span className="tree-title">{node.title}</span>
      </a>
    </div>
    {open && node.children.length > 0 && <ul className="tree-children">
      {node.children.map((child) => <TreeBranch key={child.id} node={child} activeId={activeId}
        expanded={expanded} openPage={openPage} toggle={toggle} />)}
    </ul>}
  </li>;
}

export function Sidebar({ tree, treeError, mobile, open, close, search, capture, signOut, syncLabel, onRetry, ...treeProps }:
  TreeProps & { tree: TreeResponse | null; treeError: string | null; mobile: boolean; open: boolean; close: () => void;
    search: () => void; capture: () => void; signOut: () => void; syncLabel: SyncLabel; onRetry: () => void }) {
  const sidebar = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const gesture = useRef<{ pointer: number; x: number; y: number; swiping: boolean } | undefined>(undefined);
  const dark = useSyncExternalStore(subscribeToTheme, getResolvedTheme) === "dark";
  const preference = useSyncExternalStore(subscribeToTheme, getThemePreference);

  useEffect(() => {
    if (mobile && open) closeButton.current?.focus({ preventScroll: true });
    if (!open) resetSwipe();
  }, [mobile, open]);

  function resetSwipe() {
    gesture.current = undefined;
    const element = sidebar.current;
    if (element) {
      element.removeAttribute("data-swiping");
      element.style.removeProperty("--swipe-offset");
    }
  }

  function start(event: PointerEvent<HTMLElement>) {
    if (!mobile || !open || event.pointerType === "mouse" || !event.isPrimary) return;
    gesture.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, swiping: false };
  }

  function move(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.pointer) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (!drag.swiping) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) {
        resetSwipe();
        return;
      }
      if (dx >= -12 || Math.abs(dy) >= Math.abs(dx)) return;
      drag.swiping = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      event.currentTarget.dataset.swiping = "true";
    }
    event.currentTarget.style.setProperty("--swipe-offset", `${Math.min(0, dx)}px`);
  }

  function end(event: PointerEvent<HTMLElement>) {
    const drag = gesture.current;
    if (!drag || drag.pointer !== event.pointerId) return;
    if (drag.swiping && drag.x - event.clientX > 64) close();
    resetSwipe();
  }

  function cancel(event: PointerEvent<HTMLElement>) {
    if (gesture.current?.pointer === event.pointerId) resetSwipe();
  }

  return <>
    {mobile && <div className="drawer-scrim" data-open={open} aria-hidden="true" onClick={close} />}
    <aside id="workspace-navigation" ref={sidebar} className="sidebar" data-open={open} inert={!open}
      role={mobile ? "dialog" : undefined} aria-modal={mobile && open ? true : undefined} aria-label="Workspace navigation"
      onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={cancel}
      onLostPointerCapture={(event) => {
        if (event.target === event.currentTarget) cancel(event);
      }}>
      <header className="sidebar-header">
        {mobile && <button className="icon-button" type="button" aria-label="Close navigation" ref={closeButton}
          onClick={close}><MenuIcon open={open} /></button>}
        <div className="workspace-name"><img src="/icons/icon.svg" width="24" height="24" alt="" /><strong>Notion Lite</strong></div>
        <button className="icon-button capture-trigger" type="button" aria-label="Quick Capture" title="Quick Capture"
          disabled={!tree?.inboxPageId} onClick={capture}><Icon name="plus" /></button>
      </header>
      <div className="sidebar-search">
        <button type="button" onClick={search}>
          <Icon name="search" /><span>Search notes</span>{!mobile && <kbd>{/Mac/.test(navigator.platform) ? "⌘" : "Ctrl+"}K</kbd>}
        </button>
      </div>
      <nav className="sidebar-scroll" aria-label="Notes">
        {tree ? <ul className="workspace-tree">
          {tree.sections.map((node) => <TreeBranch key={node.id} node={node} {...treeProps} />)}
        </ul> : <p className="sidebar-empty muted">{treeError ? "Workspace unavailable." : "Loading notes…"}</p>}
      </nav>
      <footer className="sidebar-footer">
        <SyncIndicator label={syncLabel} onRetry={onRetry} />
        <div className="sidebar-settings">
          <button className="icon-button" type="button" aria-label={dark ? "Use light theme" : "Use dark theme"}
            title={dark ? "Use light theme" : "Use dark theme"} onClick={() => setThemePreference(dark ? "light" : "dark")}>
            <ThemeIcon dark={dark} />
          </button>
          {preference !== "system" && <button className="system-theme" type="button" onClick={() => setThemePreference("system")}>System</button>}
          <button className="icon-button" type="button" aria-label="Sign out" title="Sign out" onClick={signOut}><Icon name="logout" /></button>
        </div>
      </footer>
    </aside>
  </>;
}
