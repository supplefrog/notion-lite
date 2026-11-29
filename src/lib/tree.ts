import type { CachedPageRecord, TreeFlatEntry, TreeNode, TreeResponse } from "../../shared/types";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function rebuild(tree: TreeResponse, entries: Record<string, TreeFlatEntry>): TreeResponse {
  const flatIndex: Record<string, TreeFlatEntry> = Object.create(null);
  const grouped = new Map<string | null, TreeFlatEntry[]>();
  for (const entry of Object.values(entries)) {
    const parentId = entry.parentId && Object.hasOwn(entries, entry.parentId) ? entry.parentId : null;
    const children = grouped.get(parentId) ?? [];
    children.push(entry);
    grouped.set(parentId, children);
  }

  function branch(parent: TreeFlatEntry | null): TreeNode[] {
    return (grouped.get(parent?.id ?? null) ?? [])
      .sort((a, b) => collator.compare(a.title, b.title) || collator.compare(a.id, b.id))
      .map((entry) => {
        const { id, title, icon, lastEditedTime } = entry;
        const parentId = parent?.id ?? null;
        const sectionId = parent ? parent.sectionId ?? parent.id : id;
        const sectionTitle = parent ? parent.sectionTitle ?? parent.title : title;
        const indexed = { ...entry, parentId, sectionId, sectionTitle, pathTitles: [...(parent?.pathTitles ?? []), title] };
        flatIndex[id] = indexed;
        return { id, parentId, title, icon, lastEditedTime, sectionId, isSection: !parent, children: branch(indexed) };
      });
  }

  const sections = branch(null);
  const inboxPageId = Object.hasOwn(flatIndex, tree.inboxPageId) ? tree.inboxPageId : sections[0]?.id ?? "";
  return { ...tree, sections, flatIndex, inboxPageId, pageCount: Object.keys(flatIndex).length };
}

export function updateTreePage(tree: TreeResponse, page: CachedPageRecord, previousId?: string): TreeResponse {
  const { id, title, icon, parentId, sectionId, pathTitles, lastEditedTime } = page;
  const entries = { ...tree.flatIndex, [id]: {
    id, title: title.trim() || "Untitled", icon, parentId, sectionId, pathTitles,
    sectionTitle: null, lastEditedTime: page.dirty ? page.cachedAt : lastEditedTime,
  } };
  if (previousId && previousId !== id) {
    delete entries[previousId];
    for (const entry of Object.values(entries)) {
      if (entry.parentId === previousId) entries[entry.id] = { ...entry, parentId: id };
    }
  }
  return rebuild(tree, entries);
}

export function descendants(tree: TreeResponse | null, pageId: string): Set<string> {
  const ids = new Set([pageId]);
  if (!tree) return ids;
  for (const entry of Object.values(tree.flatIndex)) {
    let parent = entry.parentId;
    const visited = new Set<string>();
    while (parent && !visited.has(parent)) {
      if (parent === pageId) {
        ids.add(entry.id);
        break;
      }
      visited.add(parent);
      parent = tree.flatIndex[parent]?.parentId ?? null;
    }
  }
  return ids;
}

export function removeTreePages(tree: TreeResponse, ids: Set<string>): TreeResponse {
  return rebuild(tree, Object.fromEntries(Object.entries(tree.flatIndex).filter(([id]) => !ids.has(id))));
}

export function renameTreePage(tree: TreeResponse, id: string, title: string, updatedAt: string): TreeResponse {
  const entry = tree.flatIndex[id];
  return entry ? rebuild(tree, { ...tree.flatIndex, [id]: { ...entry, title, lastEditedTime: updatedAt } }) : tree;
}
