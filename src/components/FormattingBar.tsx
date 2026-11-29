import { useEffect, useRef, type PointerEvent } from "react";
import { Icon } from "./Icons";

const tools = [
  { name: "heading", label: "H2", text: "H2" },
  { name: "bold", label: "Bold", icon: "bold" },
  { name: "italic", label: "Italic", icon: "italic" },
  { name: "code", label: "Code", icon: "code" },
  { name: "checklist", label: "Checklist", icon: "checklist" },
  { name: "bullet", label: "Bullet list", icon: "list" },
  { name: "quote", label: "Quote", icon: "quote" },
  { name: "divider", label: "Divider", icon: "divider" },
  { name: "link", label: "Link", icon: "link" },
] as const;

export type FormatAction = typeof tools[number]["name"];

const prefixes = { heading: "## ", checklist: "- [ ] ", bullet: "- ", quote: "> " };
const wrappers = { bold: "**", italic: "*", code: "`" };

export function applyMarkdownFormat(value: string, start: number, end: number, action: FormatAction) {
  const selection = value.slice(start, end);
  if (action === "link") {
    const label = selection || "link text";
    const url = "https://";
    const replacement = `[${label}](${url})`;
    const urlStart = start + label.length + 3;
    return { value: value.slice(0, start) + replacement + value.slice(end), start: urlStart, end: urlStart + url.length };
  }

  if (action === "divider") {
    const prefix = start === 0 || value.slice(0, start).endsWith("\n\n") ? "" : "\n\n";
    const replacement = prefix + "---\n\n";
    const cursor = start + replacement.length;
    return { value: value.slice(0, start) + replacement + value.slice(end), start: cursor, end: cursor };
  }

  if (action === "heading" || action === "checklist" || action === "bullet" || action === "quote") {
    const prefix = prefixes[action];
    const lineStart = start ? value.lastIndexOf("\n", start - 1) + 1 : 0;
    const content = value.slice(lineStart, end);
    const lines = content.split("\n");
    const formatted = lines.map((line, index) => index === lines.length - 1 && !line && index > 0
      ? line : prefix + line).join("\n");
    return {
      value: value.slice(0, lineStart) + formatted + value.slice(end),
      start: start + prefix.length, end: lineStart + formatted.length,
    };
  }

  const marker = wrappers[action];
  return {
    value: value.slice(0, start) + marker + selection + marker + value.slice(end),
    start: start + marker.length, end: end + marker.length,
  };
}

export function FormattingBar({ onFormat }: { onFormat: (action: FormatAction) => void }) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const noteScroll = bar.current?.closest<HTMLElement>(".note-scroll");
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const offset = viewport.scale === 1 ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0;
        noteScroll?.style.setProperty("--keyboard-offset", `${offset}px`);
        if (bar.current) bar.current.dataset.keyboard = String(offset > 0);
      });
    };
    measure();
    viewport.addEventListener("resize", measure);
    viewport.addEventListener("scroll", measure);
    return () => {
      viewport.removeEventListener("resize", measure);
      viewport.removeEventListener("scroll", measure);
      cancelAnimationFrame(frame);
      noteScroll?.style.removeProperty("--keyboard-offset");
    };
  }, []);

  function preserveSelection(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
  }

  return <div className="formatting-bar" ref={bar} role="group" aria-label="Markdown formatting">
    {tools.map((tool) => <button type="button" key={tool.name} className="icon-button"
      aria-label={tool.label} title={tool.label} onPointerDown={preserveSelection}
      onMouseDown={(event) => event.preventDefault()} onClick={() => onFormat(tool.name)}>
      {"icon" in tool ? <Icon name={tool.icon} /> : tool.text}
    </button>)}
  </div>;
}
