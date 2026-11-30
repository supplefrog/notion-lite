import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import type { SearchResult, TreeResponse } from "../../shared/types";
import { api } from "../lib/api";
import { Icon, PageIcon } from "./Icons";
import { Modal, type ModalPresence } from "./Modal";

const limit = 20;

export function SearchPalette({ tree, online, close, onOpen, ...presence }: ModalPresence & {
  tree: TreeResponse | null; online: boolean; close: () => void; onOpen: (id: string) => void;
}) {
  const id = useId();
  const [input, setInput] = useState("");
  const query = input.trim();
  const [remote, setRemote] = useState<{ query: string; items: SearchResult[]; error: boolean }>();
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    if (!online || !presence.open) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      void api.search(query, limit, controller.signal).then(({ results }) => {
        if (!controller.signal.aborted) setRemote({ query, items: results, error: false });
      }).catch(() => {
        if (!controller.signal.aborted) setRemote({ query, items: [], error: true });
      });
    }, query ? 220 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [online, query, presence.open]);

  const items = useMemo(() => {
    const normalized = query.toLocaleLowerCase();
    const entries = Object.values(tree?.flatIndex ?? {});
    const matches = entries.filter(({ title, pathTitles }) => !query ||
      title.toLocaleLowerCase().includes(normalized) || pathTitles.join(" ").toLocaleLowerCase().includes(normalized));
    matches.sort((a, b) => b.lastEditedTime.localeCompare(a.lastEditedTime));
    const merged = new Map<string, SearchResult>();
    for (const match of matches) merged.set(match.id, match);
    if (online && remote?.query === query) {
      for (const result of remote.items) {
        const local = merged.get(result.id);
        const indexed = tree?.flatIndex[result.id];
        if (local) merged.set(result.id, { ...local, snippet: result.snippet });
        else if (!indexed?.title || indexed.title === result.title) merged.set(result.id, result);
      }
    }
    const results = [...merged.values()];
    if (!query) results.sort((a, b) => b.lastEditedTime.localeCompare(a.lastEditedTime));
    return results.slice(0, limit);
  }, [query, remote, online, tree]);

  const folders = useMemo(() => {
    const ids = new Set(tree?.sections.map(({ id }) => id));
    for (const { parentId } of Object.values(tree?.flatIndex ?? {})) {
      if (parentId) ids.add(parentId);
    }
    return ids;
  }, [tree]);
  const highlighted = Math.min(selected, items.length - 1);
  useEffect(() => {
    if (highlighted >= 0) document.getElementById(`${id}-${highlighted}`)?.scrollIntoView?.({ block: "nearest" });
  }, [highlighted, id]);

  function activate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || !items.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setSelected((highlighted + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      onOpen(items[highlighted].id);
    }
  }

  return <Modal title="Search notes" close={close} className="search-dialog" {...presence}>
    <div className="search-field">
      <Icon name="search" />
      <input type="search" data-initial-focus role="combobox" aria-expanded="true" aria-controls={id}
        aria-activedescendant={highlighted >= 0 ? `${id}-${highlighted}` : undefined}
        aria-autocomplete="list" aria-label="Search notes" placeholder="Search by title or folder"
        value={input} onKeyDown={activate} onChange={(event) => { setSelected(0); setInput(event.target.value); }} />
    </div>
    {!query && !!items.length && <p className="search-heading">Recent notes</p>}
    <ul className="search-results" id={id} role="listbox" aria-label={query ? "Matching notes" : "Recent notes"}>
      {items.map((item, index) => <li key={item.id} id={`${id}-${index}`} role="option"
        aria-selected={index === highlighted} onPointerDown={(event) => event.preventDefault()}
        onClick={() => onOpen(item.id)}>
        <PageIcon title={item.title} icon={item.icon} inbox={item.id === tree?.inboxPageId}
          folder={folders.has(item.id)} expanded={false} />
        <span><strong>{item.title}</strong>
          {(item.pathTitles.length > 1 || item.snippet) && <small>{item.snippet || item.pathTitles.slice(0, -1).join(" / ")}</small>}
        </span>
      </li>)}
    </ul>
    {online && remote?.query === query && remote.error
      ? <p role="status" className="muted">Server search unavailable. Showing cached results.</p>
      : !items.length && <p role="status" className="muted">
        {online && remote?.query !== query ? "Searching…" : query ? "No matching notes." : "No recent notes."}
      </p>}
  </Modal>;
}
