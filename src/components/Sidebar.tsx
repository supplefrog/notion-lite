import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { TreeNode, TreeResponse } from "../../shared/types";
import { getResolvedTheme, getThemePreference, setThemePreference, subscribeToTheme } from "../lib/theme";
import { BrandMark, Icon, MenuIcon, PageIcon, ThemeIcon } from "./Icons";

const themeLabels = { system: "System", dark: "Dark", light: "Light" } as const;
const nextTheme = { system: "dark", dark: "light", light: "system" } as const;

interface TreeProps {
  activeId: string | null; expanded: readonly string[];
  openPage: (id: string) => void; toggle: (id: string) => void;
  pageActions: (id: string) => void;
}

function suppressReleaseClick(pointerId: number) {
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const stop = () => controller.abort();
  document.addEventListener("pointerdown", stop, options);
  for (const type of ["pointerup", "pointercancel"] as const) {
    document.addEventListener(type, (event) => {
      if (event.pointerId === pointerId) window.setTimeout(stop, 500);
    }, options);
  }
  document.addEventListener("click", (event) => {
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    stop();
  }, options);
  return stop;
}

function TreeBranch({ node, inboxId, activeId, expanded, openPage, toggle, pageActions }: TreeProps & {
  node: TreeNode; inboxId: string;
}) {
  const open = expanded.includes(node.id);
  const hasChildren = node.children.length > 0;
  const [visited, setVisited] = useState(open);
  const hold = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const releaseClick = useRef<() => void>(undefined);
  const moved = useRef(false);
  function cancelHold() {
    window.clearTimeout(hold.current?.timer);
    hold.current = null;
  }
  useEffect(() => () => { cancelHold(); releaseClick.current?.(); }, []);
  if (open && !visited) setVisited(true);
  return <li className="tree-branch" data-section={node.isSection}>
    <div className="tree-row" data-current={activeId === node.id}
      onPointerDown={(event) => {
        cancelHold();
        if (!event.isPrimary || event.button !== 0 || (event.target as Element).closest(".tree-actions")) return;
        const { clientX: x, clientY: y, pointerId: id } = event;
        moved.current = false;
        hold.current = { id, x, y, timer: window.setTimeout(() => {
          hold.current = null;
          releaseClick.current = suppressReleaseClick(id);
          navigator.vibrate?.(12);
          pageActions(node.id);
        }, 450) };
      }}
      onPointerMove={(event) => {
        const start = hold.current;
        if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
          moved.current = true;
          cancelHold();
        }
      }}
      onPointerUp={cancelHold} onPointerCancel={cancelHold} onLostPointerCapture={cancelHold} onPointerLeave={cancelHold}
      onClickCapture={(event) => {
        if (!moved.current || event.detail === 0) return;
        moved.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if ((event.nativeEvent as PointerEvent).pointerType === "touch") return;
        cancelHold();
        pageActions(node.id);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        pageActions(node.id);
      }}>
      {node.children.length > 0 ? <button className="icon-button disclosure" type="button" title={open ? "Collapse" : "Expand"}
        aria-expanded={open} aria-label={(open ? "Collapse " : "Expand ") + node.title}
        onClick={() => toggle(node.id)}><Icon name="chevron" /></button> : <span className="disclosure" aria-hidden="true" />}
      <a className="tree-link" href={"/p/" + encodeURIComponent(node.id)} aria-current={activeId === node.id ? "page" : undefined} draggable={false}
        title={node.title} onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openPage(node.id);
        }}>
        <PageIcon title={node.title} icon={node.icon} inbox={node.id === inboxId} folder={hasChildren || node.isSection} expanded={open} />
        <span className="tree-title">{node.title}</span>
      </a>
      <button className="icon-button tree-actions" type="button" aria-label={`Actions for ${node.title}`}
        aria-haspopup="dialog" onClick={() => pageActions(node.id)}><Icon name="dots" /></button>
    </div>
    {hasChildren && <div className="tree-disclosure" data-expanded={open} inert={!open} aria-hidden={!open || undefined}>
      <div className="tree-clip">
        {(open || visited) && <ul className="tree-children">
          {node.children.map((child) => <TreeBranch key={child.id} node={child} inboxId={inboxId} activeId={activeId}
            expanded={expanded} openPage={openPage} toggle={toggle} pageActions={pageActions} />)}
        </ul>}
      </div>
    </div>}
  </li>;
}

export function Sidebar({ tree, treeError, mobile, open, close, search, capture, signOut, ...treeProps }:
  TreeProps & { tree: TreeResponse | null; treeError: string | null; mobile: boolean; open: boolean; close: () => void;
    search: () => void; capture: () => void; signOut?: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const dark = useSyncExternalStore(subscribeToTheme, getResolvedTheme) === "dark";
  const preference = useSyncExternalStore(subscribeToTheme, getThemePreference);
  const nextPreference = nextTheme[preference];

  useEffect(() => {
    if (mobile && open) closeButton.current?.focus({ preventScroll: true });
  }, [mobile, open]);

  return <>
    {mobile && <div className="drawer-scrim" data-open={open} aria-hidden="true" onClick={close} />}
    <aside id="workspace-navigation" className="sidebar" data-open={open} inert={!open} aria-hidden={!open || undefined}
      role={mobile ? "dialog" : undefined} aria-modal={mobile && open ? true : undefined} aria-label="Workspace navigation">
      <header className="sidebar-header">
        {mobile && <button className="icon-button" type="button" aria-label="Close navigation" ref={closeButton}
          onClick={close}><MenuIcon open={open} /></button>}
        <div className="workspace-name"><BrandMark size={24} /><strong>Twilight Notes</strong></div>
        <button className="icon-button capture-trigger" type="button" aria-label="Quick Capture" title="Quick Capture"
          disabled={!tree?.sections.length} onClick={capture}><Icon name="plus" /></button>
      </header>
      <div className="sidebar-search">
        <button type="button" onClick={search}>
          <Icon name="search" /><span>Search notes</span>{!mobile && <kbd>{/Mac/.test(navigator.platform) ? "⌘" : "Ctrl+"}K</kbd>}
        </button>
      </div>
      <nav className="sidebar-scroll" aria-label="Notes">
        {tree ? <ul className="workspace-tree">
          {tree.sections.map((node) => <TreeBranch key={node.id} node={node} inboxId={tree.inboxPageId} {...treeProps} />)}
        </ul> : <p className="sidebar-empty muted">{treeError ? "Workspace unavailable." : "Loading notes…"}</p>}
      </nav>
      <footer className="sidebar-footer">
        <button className="icon-button theme-toggle" type="button" data-preference={preference} aria-label={`${themeLabels[preference]} theme`}
          title={`Switch to ${nextPreference} theme`} onClick={() => setThemePreference(nextPreference)}>
          <ThemeIcon dark={dark} /><span>{themeLabels[preference]}</span>
          <span className="theme-track" aria-hidden="true"><span /></span>
        </button>
        {signOut && <button className="icon-button" type="button" aria-label="Sign out" title="Sign out" onClick={signOut}><Icon name="logout" /></button>}
      </footer>
    </aside>
  </>;
}
