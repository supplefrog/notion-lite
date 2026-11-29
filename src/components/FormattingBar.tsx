import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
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

export function continueMarkdownLine(value: string, start: number, end: number) {
  const lineStart = start ? value.lastIndexOf("\n", start - 1) + 1 : 0;
  const nextBreak = value.indexOf("\n", start);
  const lineEnd = nextBreak === -1 ? value.length : nextBreak;
  if (end > lineEnd) return;
  const before = value.slice(0, lineStart);
  if ((before.match(/^[ \t]*```/gm)?.length ?? 0) % 2) return;

  const line = value.slice(lineStart, lineEnd);
  const match = /^([ \t]*)([-*][ \t]+\[[ xX]\]|[-*]|\d+\.|>)(?:[ \t]+|$)/.exec(line);
  if (!match || match[0].length > start - lineStart) return;
  const [, indent, marker] = match;
  if (!line.slice(match[0].length).trim()) return { start: lineStart, end: lineEnd, text: "" };
  const next = marker.includes("[") ? "- [ ]" : /^\d/.test(marker) ? `${Number.parseInt(marker, 10) + 1}.`
    : marker === ">" ? marker : "-";
  return { start, end, text: `\n${indent}${next} ` };
}

export function FormattingBar({ active, onFormat, onDone }: {
  active: boolean; onFormat: (action: FormatAction) => void; onDone: () => void;
}) {
  const toolsScroll = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });

  function measure() {
    const element = toolsScroll.current;
    if (!element) return;
    const start = element.scrollLeft > 1;
    const end = element.scrollWidth - element.clientWidth - element.scrollLeft > 1;
    setEdges((previous) => previous.start === start && previous.end === end ? previous : { start, end });
  }

  useLayoutEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (toolsScroll.current) observer.observe(toolsScroll.current);
    return () => observer.disconnect();
  }, []);

  function preserveSelection(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
  }

  return <div className="formatting-bar" role="group" aria-label="Markdown formatting" data-active={active} inert={!active} aria-hidden={!active || undefined}>
    <div className="formatting-tools" ref={toolsScroll} data-fade-start={edges.start} data-fade-end={edges.end} onScroll={measure}>
      {tools.map((tool) => <button type="button" key={tool.name} className="icon-button"
        aria-label={tool.label} title={tool.label} onPointerDown={preserveSelection}
        onMouseDown={(event) => event.preventDefault()} onClick={() => onFormat(tool.name)}>
        {"icon" in tool ? <Icon name={tool.icon} /> : tool.text}
      </button>)}
    </div>
    <button className="button format-done" type="button" aria-label="Done editing" onClick={onDone}>
      <Icon name="check" />Done
    </button>
  </div>;
}
