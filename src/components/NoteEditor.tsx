import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CanonicalBlock, DocumentSegment, EditableBlock, PageDetailResponse, RichTextSpan } from "../../shared/types";
import { canonicalBlocksToSegments } from "../../shared/notion-markdown";
import { applyMarkdownFormat, FormattingBar, type FormatAction } from "./FormattingBar";
import { NotionImage } from "./NotionImage";
import { PreservedBlockCard, webLink } from "./PreservedBlockCard";

function Inline({ spans }: { spans: RichTextSpan[] }) {
  return spans.map(({ text, annotations, href }, index) => {
    let content: ReactNode = text;
    if (annotations.code) content = <code>{content}</code>;
    if (annotations.bold) content = <strong>{content}</strong>;
    if (annotations.italic) content = <em>{content}</em>;
    if (annotations.strikethrough) content = <s>{content}</s>;
    if (annotations.underline) content = <u>{content}</u>;
    const url = webLink(href);
    return url ? <a key={index} href={url} target="_blank" rel="noreferrer">{content}</a> : <span key={index}>{content}</span>;
  });
}

function Block({ block, allBlocks, onToggle }: { block: EditableBlock; allBlocks: CanonicalBlock[]; onToggle: () => void }) {
  const inline = <Inline spans={block.richText} />;
  const text = block.richText.map((span) => span.text).join("");
  switch (block.type) {
    case "heading_1": return <h2 className="note-h1">{inline}</h2>;
    case "heading_2": return <h3 className="note-h2">{inline}</h3>;
    case "heading_3": return <h4 className="note-h3">{inline}</h4>;
    case "quote": return <blockquote>{inline}</blockquote>;
    case "divider": return <hr />;
    case "code": return <pre tabIndex={0} aria-label={`${block.language || "Plain text"} code block`}><code>{text}</code></pre>;
    case "image":
      if (!block.image) return null;
      return <NotionImage source={block.image.sourceType === "file" && block.id
        ? `notion-block-image://${block.id}` : block.image.url} blocks={allBlocks} image={block.image} />;
    case "to_do":
      return <div className="todo">
        <input type="checkbox" aria-label={text || "Checklist item"} checked={!!block.checked} onChange={onToggle} />
        <div className="todo-text">{inline}</div>
      </div>;
    default: return <p>{inline}</p>;
  }
}

function ReadBlocks({ page, onToggle, onOpenPage }: {
  page: PageDetailResponse; onToggle: (index: number) => void; onOpenPage: (id: string) => void;
}) {
  const children: ReactNode[] = [];
  for (let index = 0; index < page.blocks.length; index++) {
    const block = page.blocks[index];
    const key = block.id ?? index;
    if (block.kind === "opaque") {
      children.push(<PreservedBlockCard key={key} block={block} pageUrl={page.url} onOpenPage={onOpenPage} />);
    } else if (block.type === "bulleted_list_item" || block.type === "numbered_list_item") {
      const Tag = block.type === "bulleted_list_item" ? "ul" : "ol";
      const items = [<li key={key}><Inline spans={block.richText} /></li>];
      while (index + 1 < page.blocks.length) {
        const next = page.blocks[index + 1];
        if (next.kind !== "editable" || next.type !== block.type) break;
        index++;
        items.push(<li key={next.id ?? index}><Inline spans={next.richText} /></li>);
      }
      children.push(<Tag key={key}>{items}</Tag>);
    } else {
      const blockIndex = index;
      children.push(<Block key={key} block={block} allBlocks={page.blocks} onToggle={() => onToggle(blockIndex)} />);
    }
  }
  return children;
}

type MarkdownSegment = Extract<DocumentSegment, { kind: "markdown" }>;

function SegmentInput({ segment, number, onChange, onActivate }: {
  segment: MarkdownSegment; number: number; onChange: (markdown: string) => void;
  onActivate: (element: HTMLTextAreaElement, id: string) => void;
}) {
  const textarea = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    if (globalThis.CSS?.supports("field-sizing", "content")) return;
    const element = textarea.current!;
    const resize = () => {
      element.style.height = "auto";
      const border = element.offsetHeight - element.clientHeight;
      element.style.height = element.scrollHeight + border + "px";
    };
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [segment.markdown]);

  return <textarea ref={textarea} rows={1} className="segment-input" value={segment.markdown}
    data-markdown-segment={segment.segmentId} aria-label={number ? `Markdown segment ${number}` : "Markdown"}
    placeholder="Write in Markdown…" spellCheck onFocus={(event) => onActivate(event.currentTarget, segment.segmentId)}
    onChange={(event) => onChange(event.target.value)} />;
}

export function NoteEditor({ page, editing, conflict, onEdit, onOpenPage, onLoadLatest, onKeepMine }: {
  page: PageDetailResponse; editing: boolean; conflict: boolean;
  onEdit: (edit: Partial<Pick<PageDetailResponse, "title" | "segments" | "blocks">>) => void;
  onOpenPage: (id: string) => void; onLoadLatest: () => Promise<void>; onKeepMine: () => Promise<void>;
}) {
  const editor = useRef<HTMLElement>(null);
  const activeSegment = useRef<{ element: HTMLTextAreaElement; id: string } | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState("");
  const segments = page.segments.length ? page.segments : canonicalBlocksToSegments(page.blocks);
  const count = segments.filter((segment) => segment.kind === "markdown").length;

  useEffect(() => {
    if (!conflict) setResolutionError("");
  }, [conflict]);

  function setMarkdown(id: string, markdown: string) {
    onEdit({ segments: segments.map((segment) => segment.kind === "markdown" && segment.segmentId === id
      ? { ...segment, markdown } : segment) });
  }

  function format(action: FormatAction) {
    const active = activeSegment.current;
    const input = active && editor.current?.contains(active.element)
      ? active.element : editor.current?.querySelector<HTMLTextAreaElement>("[data-markdown-segment]");
    const id = input?.dataset.markdownSegment;
    if (!input || !id) return;
    const { value, start, end } = applyMarkdownFormat(input.value, input.selectionStart, input.selectionEnd, action);
    setMarkdown(id, value);
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    requestAnimationFrame(() => { if (input.isConnected) input.setSelectionRange(start, end); });
  }

  function toggle(index: number) {
    onEdit({ blocks: page.blocks.map((block, item) => index === item && block.kind === "editable"
      ? { ...block, checked: !block.checked } : block) });
  }

  async function resolve(action: () => Promise<void>) {
    setResolutionError("");
    setResolving(true);
    try {
      await action();
    } catch (error) {
      setResolutionError(error instanceof Error ? error.message : "Could not resolve this conflict. Try again.");
    } finally {
      setResolving(false);
    }
  }

  let segmentNumber = 0;
  return <article className={`note ${editing ? "note-editing" : ""}`} ref={editor} aria-label="Note">
    {conflict && <div className="conflict-banner">
      <div role="alert"><strong>This note changed elsewhere.</strong><p>Your local edits are still here.</p></div>
      <div className="conflict-actions">
        <button className="button" type="button" disabled={resolving} onClick={() => { void resolve(onLoadLatest); }}>Load Latest</button>
        <button className="button primary" type="button" disabled={resolving} onClick={() => { void resolve(onKeepMine); }}>Keep Mine</button>
      </div>
      {resolutionError && <p role="alert">{resolutionError}</p>}
    </div>}
    {editing ? <>
      <input className="note-title title-input" aria-label="Note title" value={page.title}
        placeholder="Untitled" onChange={(event) => onEdit({ title: event.target.value })} />
      <FormattingBar onFormat={format} />
      <div className="segments">
        {segments.map((segment) => segment.kind === "opaque"
          ? <PreservedBlockCard key={segment.segmentId} block={segment.block} pageUrl={page.url} onOpenPage={onOpenPage} />
          : <SegmentInput key={segment.segmentId} segment={segment} number={count > 1 ? ++segmentNumber : 0}
            onChange={(markdown) => setMarkdown(segment.segmentId, markdown)}
            onActivate={(element, id) => { activeSegment.current = { element, id }; }} />)}
      </div>
    </> : <>
      <h1 className="note-title">{page.title.trim() || "Untitled"}</h1>
      <div className="prose"><ReadBlocks page={page} onToggle={toggle} onOpenPage={onOpenPage} /></div>
    </>}
  </article>;
}
