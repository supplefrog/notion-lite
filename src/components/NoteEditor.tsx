import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from "react";
import type { CanonicalBlock, DocumentSegment, EditableBlock, PageDetailResponse, RichTextSpan } from "../../shared/types";
import { canonicalBlocksToSegments } from "../../shared/notion-markdown";
import { applyMarkdownFormat, continueMarkdownLine, FormattingBar, type FormatAction } from "./FormattingBar";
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
        <span className="todo-control">
          <input type="checkbox" aria-label={text || "Checklist item"} checked={!!block.checked} onChange={onToggle} />
          <svg viewBox="0 0 16 16" aria-hidden="true"><path pathLength="1" d="m3 8 3 3 7-7" /></svg>
        </span>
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
  const plainEnter = useRef(false);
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

  function continueLine(input: HTMLTextAreaElement) {
    const replacement = continueMarkdownLine(input.value, input.selectionStart, input.selectionEnd);
    if (!replacement) return false;
    input.setRangeText(replacement.text, replacement.start, replacement.end, "end");
    onChange(input.value);
    return true;
  }

  useLayoutEffect(() => {
    const input = textarea.current!;
    function beforeInput(event: InputEvent) {
      const skip = plainEnter.current;
      plainEnter.current = false;
      if (!skip && event.inputType === "insertLineBreak" && !event.isComposing && event.cancelable && continueLine(input)) {
        event.preventDefault();
      }
    }
    input.addEventListener("beforeinput", beforeInput);
    return () => input.removeEventListener("beforeinput", beforeInput);
  });

  return <textarea ref={textarea} rows={1} className="segment-input" value={segment.markdown}
    data-markdown-segment={segment.segmentId} aria-label={number ? `Markdown segment ${number}` : "Markdown"}
    placeholder="Write in Markdown…" spellCheck onFocus={(event) => onActivate(event.currentTarget, segment.segmentId)}
    onKeyDown={(event) => {
      plainEnter.current = event.key === "Enter" && (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey);
      if (event.key === "Enter" && !plainEnter.current &&
        !event.nativeEvent.isComposing && continueLine(event.currentTarget)) event.preventDefault();
    }}
    onKeyUp={() => { plainEnter.current = false; }}
    onChange={(event) => onChange(event.target.value)} />;
}

export function NoteEditor({ page, editing, conflict, onEdit, onOpenPage, onLoadLatest, onKeepMine, onEnterEdit, onDone }: {
  page: PageDetailResponse; editing: boolean; conflict: boolean;
  onEnterEdit: () => void; onDone: () => void;
  onEdit: (edit: Partial<Pick<PageDetailResponse, "title" | "segments" | "blocks">>) => void;
  onOpenPage: (id: string) => void; onLoadLatest: () => Promise<void>; onKeepMine: () => Promise<void>;
}) {
  const editor = useRef<HTMLElement>(null);
  const touch = useRef<{ id: number; x: number; y: number; time: number }>(null);
  const tap = useRef<{ x: number; y: number; time: number }>(null);
  const focusMarkdown = useRef(false);
  const draft = useRef<{ pageId: string; submitted: DocumentSegment[]; canonical?: string }>(null);
  const activeSegment = useRef<{ element: HTMLTextAreaElement; id: string } | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolutionError, setResolutionError] = useState("");
  const received = page.segments.length ? page.segments : canonicalBlocksToSegments(page.blocks);
  const currentDraft = editing && draft.current?.pageId === page.id ? draft.current : null;
  let segments = received;
  if (currentDraft?.canonical === page.markdown && currentDraft.submitted !== received) {
    const raw = new Map(currentDraft.submitted.flatMap((segment) =>
      segment.kind === "markdown" ? [[segment.segmentId, segment.markdown] as const] : []));
    segments = received.map((segment) => segment.kind === "markdown"
      ? { ...segment, markdown: raw.get(segment.segmentId) ?? segment.markdown } : segment);
  }
  const count = segments.filter((segment) => segment.kind === "markdown").length;

  useLayoutEffect(() => {
    // The server can reformat equivalent Markdown on save. Keep the live textarea
    // and caret stable while the note's canonical content still matches this draft.
    if (currentDraft?.submitted === received) currentDraft.canonical = page.markdown;
    else if (currentDraft?.canonical !== page.markdown) draft.current = null;
  });

  useEffect(() => {
    if (!conflict) setResolutionError("");
  }, [conflict]);

  useLayoutEffect(() => {
    const article = editor.current!;
    if (editing && focusMarkdown.current) {
      focusMarkdown.current = false;
      const input = article.querySelector<HTMLTextAreaElement>(".segment-input") ??
        article.querySelector<HTMLInputElement>(".title-input");
      input?.focus({ preventScroll: true });
    }
    tap.current = null;
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (preference?.matches || !article.animate) return;
    const animation = article.animate([{ opacity: .76 }, { opacity: 1 }], {
      duration: 150, easing: "ease-out",
    });
    const reduce = () => { if (preference?.matches) animation.cancel(); };
    preference?.addEventListener("change", reduce);
    return () => {
      animation.cancel();
      preference?.removeEventListener("change", reduce);
    };
  }, [page.id, editing]);

  function proseTarget(event: PointerEvent) {
    const target = event.target;
    return target instanceof Element && !target.closest("a, button, input, textarea, img, figure, pre, .preserved-card") &&
      target.closest("p, li, blockquote, h2, h3, h4, .todo-text");
  }

  function beginTap(event: PointerEvent<HTMLDivElement>) {
    if ((event.pointerType !== "touch" && event.pointerType !== "pen") || !event.isPrimary || !proseTarget(event)) {
      touch.current = null;
      tap.current = null;
      return;
    }
    touch.current = { id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp };
  }

  function endTap(event: PointerEvent<HTMLDivElement>) {
    const press = touch.current;
    touch.current = null;
    if (!press || press.id !== event.pointerId || !proseTarget(event) ||
      Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10 || event.timeStamp - press.time > 275) {
      tap.current = null;
      return;
    }
    const previous = tap.current;
    const next = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    tap.current = next;
    if (previous && next.time - previous.time <= 320 && Math.hypot(next.x - previous.x, next.y - previous.y) <= 28) {
      focusMarkdown.current = true;
      onEnterEdit();
    }
  }

  function setMarkdown(id: string, markdown: string) {
    const submitted = segments.map((segment) => segment.kind === "markdown" && segment.segmentId === id
      ? { ...segment, markdown } : segment);
    draft.current = { pageId: page.id, submitted };
    onEdit({ segments: submitted });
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
  return <>
    <article className="note" ref={editor} aria-label="Note">
      {conflict && <div className="conflict-banner">
        <div role="alert"><strong>This note changed elsewhere.</strong><p>Your local edits are still here.</p></div>
        <div className="conflict-actions">
          <button className="button" type="button" disabled={resolving} onClick={() => {
              draft.current = null;
              void resolve(onLoadLatest);
            }}>Load Latest</button>
          <button className="button primary" type="button" disabled={resolving} onClick={() => { void resolve(onKeepMine); }}>Keep Mine</button>
        </div>
        {resolutionError && <p role="alert">{resolutionError}</p>}
      </div>}
      {editing ? <>
        <input className="note-title title-input" aria-label="Note title" value={page.title}
          placeholder="Untitled" onChange={(event) => onEdit({ title: event.target.value })} />
        <div className="segments">
          {segments.map((segment) => segment.kind === "opaque"
            ? <PreservedBlockCard key={segment.segmentId} block={segment.block} pageUrl={page.url} onOpenPage={onOpenPage} />
            : <SegmentInput key={segment.segmentId} segment={segment} number={count > 1 ? ++segmentNumber : 0}
              onChange={(markdown) => setMarkdown(segment.segmentId, markdown)}
              onActivate={(element, id) => { activeSegment.current = { element, id }; }} />)}
        </div>
      </> : <>
        <h1 className="note-title">{page.title.trim() || "Untitled"}</h1>
        <div className="prose" onPointerDown={beginTap} onPointerUp={endTap}
          onPointerCancel={() => { touch.current = null; tap.current = null; }}>
          <ReadBlocks page={page} onToggle={toggle} onOpenPage={onOpenPage} />
        </div>
      </>}
    </article>
    <FormattingBar active={editing} onFormat={format} onDone={onDone} />
  </>;
}
