import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { TreeNode, TreeResponse } from "../../shared/types";
import { getResolvedTheme, getThemePreference, setThemePreference, subscribeToTheme } from "../lib/theme";
import { BrandMark, Icon, MenuIcon, ThemeIcon } from "./Icons";

const themeLabels = { system: "System", dark: "Dark", light: "Light" } as const;
const nextTheme = { system: "dark", dark: "light", light: "system" } as const;

interface TreeProps {
  activeId: string | null; expanded: readonly string[];
  openPage: (id: string) => void; toggle: (id: string) => void;
}

function TreeBranch({ node, activeId, expanded, openPage, toggle }: TreeProps & { node: TreeNode }) {
  const open = expanded.includes(node.id);
  const hasChildren = node.children.length > 0;
  const [visited, setVisited] = useState(open);
  if (open && !visited) setVisited(true);
  return <li className="tree-branch" data-section={node.isSection}>
    <div className="tree-row" data-current={activeId === node.id}>
      {node.children.length > 0 ? <button className="icon-button disclosure" type="button" title={open ? "Collapse" : "Expand"}
        aria-expanded={open} aria-label={(open ? "Collapse " : "Expand ") + node.title}
        onClick={() => toggle(node.id)}><Icon name="chevron" /></button> : <span className="disclosure" aria-hidden="true" />}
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
    {hasChildren && <div className="tree-disclosure" data-expanded={open} inert={!open} aria-hidden={!open || undefined}>
      <div className="tree-clip">
        {(open || visited) && <ul className="tree-children">
          {node.children.map((child) => <TreeBranch key={child.id} node={child} activeId={activeId}
            expanded={expanded} openPage={openPage} toggle={toggle} />)}
        </ul>}
      </div>
    </div>}
  </li>;
}

export function Sidebar({ tree, treeError, mobile, open, close, search, capture, signOut, ...treeProps }:
  TreeProps & { tree: TreeResponse | null; treeError: string | null; mobile: boolean; open: boolean; close: () => void;
    search: () => void; capture: () => void; signOut: () => void }) {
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
        <div className="workspace-name"><BrandMark size={24} /><strong>Notion Lite</strong></div>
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
        <button className="icon-button theme-toggle" type="button" aria-label={`${themeLabels[preference]} theme`}
          title={`Switch to ${nextPreference} theme`} onClick={() => setThemePreference(nextPreference)}>
          <ThemeIcon dark={dark} /><span>{themeLabels[preference]}</span>
        </button>
        <button className="icon-button" type="button" aria-label="Sign out" title="Sign out" onClick={signOut}><Icon name="logout" /></button>
      </footer>
    </aside>
  </>;
}
