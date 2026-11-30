import type { ComponentProps } from "react";
import type { OpaqueBlock } from "../../shared/types";
import { Icon } from "./Icons";

type PreservedType = {
  label: string;
  icon: ComponentProps<typeof Icon>["name"];
  hue?: "amber" | "blue" | "rose";
};

const knownTypes = {
  callout: { label: "Callout", icon: "callout", hue: "amber" },
  child_database: { label: "Database", icon: "database", hue: "blue" },
  child_page: { label: "Subpage", icon: "note" },
  bookmark: { label: "Bookmark", icon: "bookmark", hue: "rose" },
} as const satisfies Record<string, PreservedType>;

export function webLink(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const { protocol } = new URL(value);
    if (protocol === "https:" || protocol === "http:" || protocol === "mailto:" || protocol === "tel:") return value;
  } catch {
    // Invalid URLs remain plain text.
  }
}

export function PreservedBlockCard({ block, pageUrl, onOpenPage }: {
  block: OpaqueBlock; pageUrl: string | null; onOpenPage: (id: string) => void;
}) {
  const type: PreservedType = Object.hasOwn(knownTypes, block.notionType) ? knownTypes[block.notionType as keyof typeof knownTypes] : {
    label: block.notionType.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()),
    icon: "note",
  };
  const target = block.notionType === "child_page" ? block.targetPageId : null;
  const url = webLink(block.url || pageUrl);
  const details = <>
    <div className="preserved-label" data-hue={type.hue}><Icon name={type.icon} /> {type.label}</div>
    {block.title && <strong>{block.title}</strong>}
    {block.summary && block.summary !== block.title && <span>{block.summary}</span>}
  </>;

  if (target) return <a className="preserved-card" href={"/p/" + encodeURIComponent(target)}
    onClick={(event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onOpenPage(target);
    }}>{details}</a>;

  return <aside className="preserved-card">
    {details}
    <div className="preserved-footer">
      <span>Preserved from Notion</span>
      {url && <a href={url} target="_blank" rel="noreferrer">{block.notionType === "bookmark" && block.url ? "Open bookmark" : "Open in Notion"}</a>}
    </div>
  </aside>;
}
