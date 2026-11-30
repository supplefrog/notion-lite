import type {
  CanonicalBlock,
  DocumentSegment,
  EditableBlock,
  EditableBlockType,
  OpaqueBlock,
  RichTextAnnotations,
  RichTextSpan,
} from "./types";

// SDK 5.32.0 accepts ClientOptions.fetch and notionVersion. It defaults to 2025-09-03.
// Use 2026-03-11 with append position (start, after_block, end) and pages.update in_trash.
// The SDK still types legacy after and archived as deprecated; full pages expose in_trash.
// blocks.children.list accepts page_size and start_cursor, and returns has_more and next_cursor.
const MAX_RICH_TEXT_LENGTH = 2000;
const MAX_RICH_TEXT_ITEMS = 100;
const FILE_IMAGE_PREFIX = "notion-block-image://";
const PLAIN_ANNOTATIONS: RichTextAnnotations = {
  bold: false,
  italic: false,
  strikethrough: false,
  underline: false,
  code: false,
};

function appendSpan(spans: RichTextSpan[], span: RichTextSpan): void {
  if (!span.text) return;
  const href = span.href || null;
  const previous = spans.at(-1);
  if (previous && previous.href === href
    && previous.annotations.bold === span.annotations.bold
    && previous.annotations.italic === span.annotations.italic
    && previous.annotations.strikethrough === span.annotations.strikethrough
    && previous.annotations.underline === span.annotations.underline
    && previous.annotations.code === span.annotations.code) {
    previous.text += span.text;
  } else {
    spans.push({ ...span, href });
  }
}

export function mergeRichTextSpans(spans: RichTextSpan[]): RichTextSpan[] {
  const merged: RichTextSpan[] = [];
  for (const span of spans) appendSpan(merged, span);
  return merged;
}

export function chunkRichTextSpans(
  spans: RichTextSpan[],
  maxLen = MAX_RICH_TEXT_LENGTH,
): RichTextSpan[] {
  if (!Number.isInteger(maxLen) || maxLen < 1) {
    throw new RangeError("Rich text chunk length must be a positive integer.");
  }
  const chunks: RichTextSpan[] = [];
  for (const span of spans) {
    let start = 0;
    while (start < span.text.length) {
      let end = Math.min(start + maxLen, span.text.length);
      const last = span.text.charCodeAt(end - 1);
      const next = span.text.charCodeAt(end);
      if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
      if (end === start) throw new RangeError("Rich text chunk length cannot fit a surrogate pair.");
      chunks.push({ ...span, text: span.text.slice(start, end) });
      start = end;
    }
  }
  return chunks;
}

type InlineStyle = Exclude<keyof RichTextAnnotations, "code">;
type Delimiter = {
  kind: "delimiter";
  marker: "*" | "_" | "~" | "<u>";
  remaining: number;
  canOpen: boolean;
  canClose: boolean;
  opens: InlineStyle[];
  closes: InlineStyle[];
};
type InlineToken = Delimiter | { kind: "text"; spans: RichTextSpan[] };

function delimiter(
  marker: Delimiter["marker"],
  length: number,
  canOpen: boolean,
  canClose: boolean,
): Delimiter {
  return { kind: "delimiter", marker, remaining: length, canOpen, canClose, opens: [], closes: [] };
}

const ESCAPABLE = /[!-/:-@[-`{-~]/;

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

function runEnd(text: string, start: number): number {
  let end = start + 1;
  while (text[end] === text[start]) end++;
  return end;
}

function readCodeSpan(text: string, start: number, openEnd: number) {
  let next = text.indexOf("`", openEnd);
  while (next !== -1) {
    const end = runEnd(text, next);
    if (end - next === openEnd - start) {
      const content = text.slice(openEnd, next);
      const padded = content.startsWith(" ") && content.endsWith(" ") && /[^ ]/.test(content);
      return { text: padded ? content.slice(1, -1) : content, end };
    }
    next = text.indexOf("`", end);
  }
  return undefined;
}

function readLink(text: string, start: number, nestedLabel = false) {
  let depth = 1;
  let endLabel = start + 1;
  while (endLabel < text.length) {
    const char = text[endLabel];
    if (char === "\\") {
      endLabel += 2;
      continue;
    }
    if (char === "`") {
      const run = runEnd(text, endLabel);
      endLabel = readCodeSpan(text, endLabel, run)?.end ?? run;
      continue;
    }
    if (char === "[") {
      if (!nestedLabel) return undefined;
      depth++;
    }
    if (char === "]" && --depth === 0) break;
    endLabel++;
  }
  if (text[endLabel + 1] !== "(") return undefined;

  depth = 1;
  const startUrl = endLabel + 2;
  for (let i = startUrl; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === "(") depth++;
    if (char !== ")" || --depth !== 0) continue;
    const href = unescapeMarkdown(text.slice(startUrl, i));
    if (href && !/\s/.test(href)) {
      return { label: text.slice(start + 1, endLabel), href, end: i + 1 };
    }
    break;
  }
  return undefined;
}

const WHITESPACE_ENTITIES: Record<string, string> = {
  "&#9;": "\t",
  "&#10;": "\n",
  "&#13;": "\r",
  "&#32;": " ",
};

function tokenizeInline(text: string, allowLinks: boolean): InlineToken[] {
  const tokens: InlineToken[] = [];
  const lastLinkLabelEnd = allowLinks ? text.lastIndexOf("](") : -1;
  let plain = "";
  function flushPlain() {
    if (plain) tokens.push({ kind: "text", spans: [{ text: plain, annotations: PLAIN_ANNOTATIONS }] });
    plain = "";
  }

  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "\\" && text[i + 1] && ESCAPABLE.test(text[i + 1])) {
      plain += text[i + 1];
      i += 2;
      continue;
    }
    if (char === "&") {
      const entity = /^&#(?:9|10|13|32);/.exec(text.slice(i, i + 5))?.[0];
      if (entity) {
        plain += WHITESPACE_ENTITIES[entity];
        i += entity.length;
        continue;
      }
    }
    if (char === "`") {
      const end = runEnd(text, i);
      const code = readCodeSpan(text, i, end);
      if (code) {
        flushPlain();
        tokens.push({
          kind: "text",
          spans: [{ text: code.text, annotations: { ...PLAIN_ANNOTATIONS, code: true } }],
        });
      } else {
        plain += text.slice(i, end);
      }
      i = code?.end ?? end;
      continue;
    }
    if (text.startsWith("<code>", i)) {
      const code = /^<code>((?:\\[\s\S]|[^<\\])*)<\/code>/.exec(text.slice(i));
      if (code) {
        flushPlain();
        const content = code[1].replace(
          /\\[!-/:-@[-`{-~]|&#(?:9|10|13|32);/g,
          (token) => token.startsWith("\\") ? token.slice(1) : WHITESPACE_ENTITIES[token],
        );
        tokens.push({
          kind: "text",
          spans: [{ text: content, annotations: { ...PLAIN_ANNOTATIONS, code: true } }],
        });
        i += code[0].length;
        continue;
      }
    }
    if (char === "[" && i < lastLinkLabelEnd) {
      const link = readLink(text, i);
      if (link && link.label) {
        flushPlain();
        tokens.push({
          kind: "text",
          spans: parseInline(link.label, false).map((span) => ({ ...span, href: link.href })),
        });
        i = link.end;
        continue;
      }
    }
    if (text.startsWith("<u>", i) || text.startsWith("</u>", i)) {
      const opening = text[i + 1] === "u";
      flushPlain();
      tokens.push(delimiter("<u>", 1, opening, !opening));
      i += opening ? 3 : 4;
      continue;
    }
    if (char === "*" || char === "_" || char === "~") {
      const end = runEnd(text, i);
      flushPlain();
      tokens.push(delimiter(char, end - i, /\S/.test(text[end] ?? ""), /\S/.test(text[i - 1] ?? "")));
      i = end;
      continue;
    }
    plain += char;
    i++;
  }
  flushPlain();
  return tokens;
}

function matchInlineDelimiters(tokens: InlineToken[]): void {
  const openers: Delimiter[] = [];
  for (const closer of tokens) {
    if (closer.kind !== "delimiter") continue;
    const minimum = closer.marker === "~" ? 2 : 1;
    while (closer.canClose && closer.remaining >= minimum) {
      const index = openers.findLastIndex((opener) => opener.marker === closer.marker);
      if (index === -1) break;
      const opener = openers[index];
      const paired = Math.min(opener.remaining, closer.remaining);
      let style: InlineStyle;
      let used = 1;
      if (closer.marker === "<u>") {
        style = "underline";
      } else if (closer.marker === "~") {
        style = "strikethrough";
        used = 2;
      } else if (paired >= 2) {
        style = "bold";
        used = 2;
      } else {
        style = "italic";
      }
      opener.remaining -= used;
      closer.remaining -= used;
      opener.opens.push(style);
      closer.closes.push(style);
      openers.length = index + Number(opener.remaining >= minimum);
    }
    if (closer.canOpen && closer.remaining >= minimum) openers.push(closer);
  }
}

function parseInline(text: string, allowLinks: boolean): RichTextSpan[] {
  const tokens = tokenizeInline(text, allowLinks);
  matchInlineDelimiters(tokens);
  const active = { bold: 0, italic: 0, strikethrough: 0, underline: 0 };
  const spans: RichTextSpan[] = [];

  function append(span: RichTextSpan) {
    appendSpan(spans, {
      ...span,
      annotations: {
        bold: span.annotations.bold || active.bold > 0,
        italic: span.annotations.italic || active.italic > 0,
        strikethrough: span.annotations.strikethrough || active.strikethrough > 0,
        underline: span.annotations.underline || active.underline > 0,
        code: span.annotations.code,
      },
    });
  }

  for (const token of tokens) {
    if (token.kind === "text") {
      for (const span of token.spans) append(span);
      continue;
    }
    for (const style of token.closes) active[style]--;
    if (token.remaining > 0) {
      const literal = token.marker === "<u>" && token.canClose ? "</u>" : token.marker;
      append({ text: literal.repeat(token.remaining), annotations: PLAIN_ANNOTATIONS });
    }
    for (const style of token.opens) active[style]++;
  }
  return spans;
}

export function parseInlineRichText(text: string): RichTextSpan[] {
  return parseInline(text, true);
}

function escapeDestination(url: string): string {
  return url.replace(/[\\()]/g, "\\$&");
}

function escapeInline(text: string, styled: boolean, singleLine: boolean): string {
  let escaped = text.replace(/[\\`*_\[\]~<]|&(?=#(?:9|10|13|32);)/g, "\\$&");
  if (singleLine) escaped = escaped.replace(/\n/g, "&#10;").replace(/\r/g, "&#13;");
  if (styled || singleLine) {
    escaped = escaped.replace(styled ? /^[ \t]+|[ \t]+$/g : /^[ \t]+/g,
      (space) => space.replace(/ /g, "&#32;").replace(/\t/g, "&#9;"));
  }
  return escaped;
}

function serializeCodeSpan(text: string, singleLine: boolean): string {
  if ((singleLine && text.includes("\n")) || text.includes("\r")) {
    // Keep inline code on one Markdown line in headings, lists, and captions.
    return "<code>" + escapeInline(text, false, true) + "</code>";
  }
  const longestRun = (text.match(/`+/g) ?? []).reduce((length, run) => Math.max(length, run.length), 0);
  const fence = "`".repeat(longestRun + 1);
  const pad = /^`|`$/.test(text) || (text.startsWith(" ") && text.endsWith(" ") && /[^ ]/.test(text));
  return pad ? fence + " " + text + " " + fence : fence + text + fence;
}

export function serializeInlineRichText(spans: RichTextSpan[], singleLine = false): string {
  type Wrapper = [open: string, close: string];
  let previous: Wrapper[] = [];
  let markdown = "";
  for (const { text, href, annotations } of mergeRichTextSpans(spans)) {
    const current: Wrapper[] = [];
    if (href) current.push(["[", "](" + escapeDestination(href) + ")"]);
    if (annotations.bold) current.push(["**", "**"]);
    if (annotations.italic) current.push(["_", "_"]);
    if (annotations.strikethrough) current.push(["~~", "~~"]);
    if (annotations.underline) current.push(["<u>", "</u>"]);

    let common = 0;
    while (common < previous.length && common < current.length
      && previous[common][0] === current[common][0] && previous[common][1] === current[common][1]) common++;
    for (let i = previous.length - 1; i >= common; i--) markdown += previous[i][1];
    for (let i = common; i < current.length; i++) markdown += current[i][0];
    markdown += annotations.code
      ? serializeCodeSpan(text, singleLine)
      : escapeInline(text, current.length > 0, singleLine);
    previous = current;
  }
  for (let i = previous.length - 1; i >= 0; i--) markdown += previous[i][1];
  return markdown;
}

const CODE_LANGUAGES = new Set([
  "abap", "abc", "agda", "arduino", "ascii art", "assembly", "bash", "basic", "bnf",
  "c", "c#", "c++", "clojure", "coffeescript", "coq", "css", "dart", "dhall", "diff",
  "docker", "ebnf", "elixir", "elm", "erlang", "f#", "flow", "fortran", "gherkin",
  "glsl", "go", "graphql", "groovy", "haskell", "hcl", "html", "idris", "java",
  "javascript", "json", "julia", "kotlin", "latex", "less", "lisp", "livescript",
  "llvm ir", "lua", "makefile", "markdown", "markup", "matlab", "mathematica",
  "mermaid", "nix", "notion formula", "objective-c", "ocaml", "pascal", "perl",
  "php", "plain text", "powershell", "prolog", "protobuf", "purescript", "python",
  "r", "racket", "reason", "ruby", "rust", "sass", "scala", "scheme", "scss",
  "shell", "smalltalk", "solidity", "sql", "swift", "toml", "typescript", "vb.net",
  "verilog", "vhdl", "visual basic", "webassembly", "xml", "yaml", "java/c/c++/c#",
]);
const CODE_ALIASES = new Map([
  ["ts", "typescript"], ["tsx", "typescript"], ["js", "javascript"], ["jsx", "javascript"],
  ["py", "python"], ["py3", "python"], ["sh", "bash"], ["zsh", "bash"], ["fish", "shell"],
  ["yml", "yaml"], ["md", "markdown"], ["rs", "rust"], ["rb", "ruby"], ["kt", "kotlin"],
  ["cs", "c#"], ["csharp", "c#"], ["cpp", "c++"], ["cxx", "c++"], ["fs", "f#"],
  ["fsharp", "f#"], ["ps1", "powershell"], ["pwsh", "powershell"], ["tex", "latex"],
  ["asm", "assembly"], ["dockerfile", "docker"], ["tf", "hcl"], ["proto", "protobuf"],
  ["gql", "graphql"], ["golang", "go"], ["objc", "objective-c"], ["wasm", "webassembly"],
]);

export function normalizeNotionCodeLanguage(lang?: string): string {
  const normalized = lang?.trim().toLowerCase() ?? "";
  const language = CODE_ALIASES.get(normalized) ?? normalized;
  return CODE_LANGUAGES.has(language) ? language : "plain text";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

export function normalizeNotionIcon(value: unknown): string | null {
  const icon = asRecord(value);
  switch (icon?.type) {
    case "emoji":
      return asString(icon.emoji) ?? null;
    case "file":
    case "external":
    case "custom_emoji":
      return asString(asRecord(icon[icon.type])?.url) ?? null;
    case "icon": {
      const builtIn = asRecord(icon.icon);
      const name = asString(builtIn?.name);
      const color = asString(builtIn?.color) || "gray";
      return name ? `https://www.notion.so/icons/${encodeURIComponent(name)}_${encodeURIComponent(color)}.svg` : null;
    }
    default:
      return null;
  }
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function normalizeNotionRichText(value: unknown): RichTextSpan[] {
  const spans: RichTextSpan[] = [];
  if (!Array.isArray(value)) return spans;
  for (const item of value) {
    const richText = asRecord(item);
    if (!richText) continue;
    const textObject = asRecord(richText.text);
    const equation = asRecord(richText.equation);
    const text = asString(richText.plain_text) ?? asString(textObject?.content) ?? asString(equation?.expression);
    if (text === undefined) continue;

    const annotations = asRecord(richText.annotations);
    appendSpan(spans, {
      text,
      href: asString(richText.href) ?? asString(asRecord(textObject?.link)?.url) ?? null,
      annotations: {
        bold: annotations?.bold === true,
        italic: annotations?.italic === true,
        strikethrough: annotations?.strikethrough === true,
        underline: annotations?.underline === true,
        code: annotations?.code === true,
      },
    });
  }
  return spans;
}

const EDITABLE_TYPES = new Set<string>([
  "heading_1", "heading_2", "heading_3", "paragraph", "bulleted_list_item",
  "numbered_list_item", "to_do", "quote", "divider", "code", "image",
]);
const STRUCTURAL_TYPES = new Set([
  "child_database", "child_page", "column", "column_list", "link_to_page", "synced_block",
  "table", "table_row", "table_of_contents", "breadcrumb", "template", "toggle",
]);

function plainText(spans: RichTextSpan[]): string {
  return spans.map(({ text }) => text).join("");
}

function asOpaqueBlock(
  id: string,
  notionType: string,
  hasChildren: boolean,
  content?: Record<string, unknown>,
): OpaqueBlock {
  const typeTitle = notionType.replace(/_/g, " ");
  const url = asString(content?.url) ?? asString(asRecord(content?.external)?.url)
    ?? asString(asRecord(content?.file)?.url) ?? null;
  const summary = plainText(normalizeNotionRichText(content?.rich_text ?? content?.caption))
    .replace(/\s+/g, " ").trim();
  return {
    kind: "opaque",
    id,
    notionType,
    title: asString(content?.title) || asString(content?.name)
      || typeTitle.charAt(0).toUpperCase() + typeTitle.slice(1),
    summary: summary.length > 180 ? summary.slice(0, 179) + "…" : summary || undefined,
    icon: normalizeNotionIcon(content?.icon),
    url,
    targetPageId: notionType === "child_page" ? id : null,
    hasChildren,
    reason: STRUCTURAL_TYPES.has(notionType) ? "structural" : hasChildren ? "nested_children" : "unsupported_type",
  };
}

export function notionBlocksToCanonical(blocks: unknown[]): CanonicalBlock[] {
  const canonical: CanonicalBlock[] = [];
  for (const value of blocks) {
    const raw = asRecord(value);
    const id = asString(raw?.id);
    if (!raw || !id) continue;
    const type = asString(raw.type) || "unsupported";
    const content = asRecord(raw[type]);
    const hasChildren = raw.has_children === true;
    if (hasChildren || !EDITABLE_TYPES.has(type) || !content) {
      canonical.push(asOpaqueBlock(id, type, hasChildren, content));
      continue;
    }

    const block: EditableBlock = {
      kind: "editable", id, type: type as EditableBlockType, richText: normalizeNotionRichText(content.rich_text),
    };
    switch (block.type) {
      case "image": {
        const sourceType = content.type;
        const source = sourceType === "file" || sourceType === "external" ? asRecord(content[sourceType]) : undefined;
        const url = asString(source?.url);
        if (!url || (sourceType !== "file" && sourceType !== "external")) {
          canonical.push(asOpaqueBlock(id, type, hasChildren, content));
          continue;
        }
        block.richText = normalizeNotionRichText(content.caption);
        block.image = {
          sourceType, url, expiryTime: sourceType === "file" ? asString(source?.expiry_time) ?? null : null,
          caption: block.richText,
        };
        break;
      }
      case "to_do":
        block.checked = content.checked === true;
        break;
      case "code":
        block.language = normalizeNotionCodeLanguage(asString(content.language));
        block.richText = mergeRichTextSpans([{ text: plainText(block.richText), annotations: { ...PLAIN_ANNOTATIONS } }]);
        break;
      case "divider":
        block.richText = [];
        break;
    }
    canonical.push(block);
  }
  return canonical;
}

const OPAQUE_MARKER = /^\s*<!-- notion-opaque:([^:\s]+):([^:\s]+) -->\s*$/;
const CODE_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*?)\s*$/;
const HEADING = /^ {0,3}(#{1,3})(?:[ \t]+(.*)|$)$/;
const TODO = /^ {0,3}[-*+] +\[([ xX])\](?:[ \t]+(.*)|$)$/;
const BULLET = /^ {0,3}[-*+][ \t]+(.*)$/;
const NUMBERED = /^ {0,3}\d+\.[ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ \t]?(.*)$/;
const DIVIDER = /^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;
const HEADING_TYPES = ["heading_1", "heading_2", "heading_3"] as const;

function readCodeFence(line: string): RegExpExecArray | null {
  const fence = CODE_FENCE.exec(line);
  if (fence?.[1].startsWith("`") && fence[2].includes("`")) return null;
  return fence;
}

function markdownForEditableBlock(block: EditableBlock): string {
  const inline = () => serializeInlineRichText(block.richText, true);
  switch (block.type) {
    case "heading_1": return "# " + inline();
    case "heading_2": return "## " + inline();
    case "heading_3": return "### " + inline();
    case "bulleted_list_item": return "- " + inline();
    case "numbered_list_item": return "1. " + inline();
    case "to_do": return (block.checked ? "- [x] " : "- [ ] ") + inline();
    case "quote":
      return serializeInlineRichText(block.richText).split("\n").map((line) => "> " + line).join("\n");
    case "divider":
      return "---";
    case "code": {
      const text = plainText(block.richText);
      const longest = (text.match(/^ {0,3}`+/gm) ?? [])
        .reduce((length, run) => Math.max(length, run.trimStart().length), 0);
      const fence = "`".repeat(Math.max(3, longest + 1));
      const language = normalizeNotionCodeLanguage(block.language);
      return [fence + (language === "plain text" ? "" : language), text, fence].join("\n");
    }
    case "image": {
      const caption = serializeInlineRichText(block.image?.caption ?? block.richText, true);
      const url = block.image?.sourceType === "file" && block.id
        ? FILE_IMAGE_PREFIX + block.id
        : block.image?.url ?? "";
      return "![" + caption + "](" + escapeDestination(url) + ")";
    }
    case "paragraph": {
      const multiline = serializeInlineRichText(block.richText);
      const text = /(^|\n)[ \t]*(\n|$)/.test(multiline)
        ? serializeInlineRichText(block.richText, true) : multiline;
      return text.split("\n").map((line) => {
        if (NUMBERED.test(line)) return line.replace(".", "\\.");
        if (HEADING.test(line) || TODO.test(line) || BULLET.test(line) || QUOTE.test(line)
          || DIVIDER.test(line) || readCodeFence(line) || /^\s*!\[/.test(line)) {
          return line.replace(/^(\s*)(\S)/, "$1\\$2");
        }
        return line;
      }).join("\n");
    }
  }
}

export function canonicalBlocksToMarkdown(blocks: CanonicalBlock[]): string {
  return blocks.map((block) => block.kind === "editable"
    ? markdownForEditableBlock(block)
    : "<!-- notion-opaque:" + block.id + ":" + block.notionType + " -->",
  ).filter(Boolean).join("\n\n");
}

export function canonicalBlocksToSegments(blocks: CanonicalBlock[]): DocumentSegment[] {
  const segments: DocumentSegment[] = [];
  let editable: EditableBlock[] = [];
  let index = 0;

  function addMarkdownSegment() {
    segments.push({
      kind: "markdown",
      segmentId: "md-" + index++,
      markdown: canonicalBlocksToMarkdown(editable),
      sourceBlockIds: editable.flatMap((block) => block.id ? [block.id] : []),
    });
    editable = [];
  }

  for (const block of blocks) {
    if (block.kind === "opaque") {
      addMarkdownSegment();
      segments.push({ kind: "opaque", segmentId: block.id, block });
    } else {
      editable.push(block);
    }
  }
  addMarkdownSegment();
  return segments;
}

function fileImages(blocks: CanonicalBlock[]): Map<string, EditableBlock> {
  const images = new Map<string, EditableBlock>();
  for (const block of blocks) {
    if (block.kind === "editable" && block.type === "image" && block.id && block.image?.sourceType === "file") {
      images.set(block.id, block);
    }
  }
  return images;
}

function opaqueBlocks(blocks: CanonicalBlock[]): Map<string, OpaqueBlock> {
  const anchors = new Map<string, OpaqueBlock>();
  for (const block of blocks) if (block.kind === "opaque") anchors.set(block.id, block);
  return anchors;
}

function readImage(line: string, existingImages: Map<string, EditableBlock>): EditableBlock | undefined {
  const text = line.trim();
  const image = text.startsWith("![") ? readLink(text, 1, true) : undefined;
  if (!image || image.end !== text.length) return undefined;

  const caption = parseInlineRichText(image.label);
  if (image.href.startsWith(FILE_IMAGE_PREFIX)) {
    const old = existingImages.get(image.href.slice(FILE_IMAGE_PREFIX.length));
    if (old?.image) return { ...old, richText: caption, image: { ...old.image, caption } };
  } else if (/^https?:\/\/[^/?#]+/i.test(image.href)) {
    return {
      kind: "editable", type: "image", richText: caption,
      image: { sourceType: "external", url: image.href, expiryTime: null, caption },
    };
  }
  return undefined;
}

function parseMarkdown(
  markdown: string,
  existingImages: Map<string, EditableBlock>,
  remainingOpaque: Map<string, OpaqueBlock>,
): CanonicalBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: CanonicalBlock[] = [];
  let paragraph: string[] = [];
  function flushParagraph() {
    const richText = chunkRichTextSpans(parseInlineRichText(paragraph.join("\n")));
    for (let i = 0; i < richText.length; i += MAX_RICH_TEXT_ITEMS) {
      blocks.push({ kind: "editable", type: "paragraph", richText: richText.slice(i, i + MAX_RICH_TEXT_ITEMS) });
    }
    paragraph = [];
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      flushParagraph();
      continue;
    }
    const markerId = OPAQUE_MARKER.exec(line)?.[1];
    if (markerId) {
      flushParagraph();
      const block = remainingOpaque.get(markerId);
      if (block) {
        blocks.push(block);
        remainingOpaque.delete(markerId);
      }
      continue;
    }
    const fence = readCodeFence(line);
    if (fence) {
      flushParagraph();
      const code: string[] = [];
      const close = new RegExp("^ {0,3}" + fence[1][0] + "{" + fence[1].length + ",}[ \\t]*$");
      while (i + 1 < lines.length && !close.test(lines[i + 1])) code.push(lines[++i]);
      i++;
      blocks.push({
        kind: "editable", type: "code", language: normalizeNotionCodeLanguage(fence[2]),
        richText: chunkRichTextSpans([{ text: code.join("\n"), annotations: { ...PLAIN_ANNOTATIONS }, href: null }]),
      });
      continue;
    }

    const heading = HEADING.exec(line);
    const todo = TODO.exec(line);
    const bullet = BULLET.exec(line);
    const numbered = NUMBERED.exec(line);
    const quote = QUOTE.exec(line);
    const image = readImage(line, existingImages);
    let block: EditableBlock | undefined;
    const textBlock = (type: EditableBlockType, text: string): EditableBlock =>
      ({ kind: "editable", type, richText: chunkRichTextSpans(parseInlineRichText(text)) });
    if (heading) {
      block = textBlock(HEADING_TYPES[heading[1].length - 1], heading[2] ?? "");
    } else if (todo) {
      block = { ...textBlock("to_do", todo[2] ?? ""), checked: todo[1] !== " " };
    } else if (DIVIDER.test(line)) {
      block = { kind: "editable", type: "divider", richText: [] };
    } else if (bullet) {
      block = textBlock("bulleted_list_item", bullet[1]);
    } else if (numbered) {
      block = textBlock("numbered_list_item", numbered[1]);
    } else if (quote) {
      const quoted = [quote[1]];
      let next: RegExpExecArray | null;
      while ((next = QUOTE.exec(lines[i + 1] ?? ""))) {
        quoted.push(next[1]);
        i++;
      }
      block = textBlock("quote", quoted.join("\n"));
    } else {
      block = image;
    }
    if (block) {
      flushParagraph();
      blocks.push(block);
    } else {
      paragraph.push(line);
    }
  }
  flushParagraph();
  return blocks;
}

export function markdownToEditableBlocks(markdown: string, existingEditableBlocks: EditableBlock[] = []): EditableBlock[] {
  return parseMarkdown(markdown, fileImages(existingEditableBlocks), new Map())
    .filter((block) => block.kind === "editable");
}

export function markdownToCanonicalBlocks(markdown: string, existingBlocks: CanonicalBlock[] = []): CanonicalBlock[] {
  const remaining = opaqueBlocks(existingBlocks);
  const blocks = parseMarkdown(markdown, fileImages(existingBlocks), remaining);
  return [...blocks, ...remaining.values()];
}

export function segmentsToCanonicalBlocks(segments: DocumentSegment[], existingBlocks: CanonicalBlock[] = []): CanonicalBlock[] {
  const existingImages = fileImages(existingBlocks);
  const remaining = opaqueBlocks(existingBlocks);
  const seen = new Set<string>();
  const blocks: CanonicalBlock[] = [];
  for (const segment of segments) {
    if (segment.kind === "markdown") {
      blocks.push(...parseMarkdown(segment.markdown, existingImages, new Map()));
    } else if (!seen.has(segment.block.id)) {
      blocks.push(remaining.get(segment.block.id) ?? segment.block);
      remaining.delete(segment.block.id);
      seen.add(segment.block.id);
    }
  }
  return [...blocks, ...remaining.values()];
}

function toNotionRichText(spans: RichTextSpan[]) {
  const chunks = chunkRichTextSpans(mergeRichTextSpans(spans));
  if (chunks.length > MAX_RICH_TEXT_ITEMS) {
    throw new RangeError("A Notion block can contain at most 100 rich text items.");
  }
  return chunks.map(({ text, href, annotations }) => ({
    type: "text",
    text: { content: text, ...(href ? { link: { url: href } } : {}) },
    annotations: { ...annotations },
  }));
}

function notionBlockContent(block: EditableBlock, creating: boolean): Record<string, unknown> {
  switch (block.type) {
    case "image": {
      const image = block.image;
      if (!image) throw new TypeError("An image block requires image data.");
      const caption = toNotionRichText(image.caption);
      if (image.sourceType === "file") {
        // A signed Notion file URL is response metadata. The create API requires a file upload or external URL.
        if (creating) throw new TypeError("An existing Notion-hosted image cannot be created from its block reference.");
        return { caption };
      }
      const external = { url: image.url };
      return creating ? { type: "external", external, caption } : { external, caption };
    }
    case "divider":
      return {};
    case "code":
      return {
        rich_text: toNotionRichText([{ text: plainText(block.richText), annotations: PLAIN_ANNOTATIONS }]),
        language: normalizeNotionCodeLanguage(block.language),
      };
    case "to_do":
      return { rich_text: toNotionRichText(block.richText), checked: block.checked === true };
    default:
      return { rich_text: toNotionRichText(block.richText) };
  }
}

export function editableBlockToNotionCreatePayload(block: EditableBlock): Record<string, unknown> {
  return { object: "block", type: block.type, [block.type]: notionBlockContent(block, true) };
}

export function editableBlockToNotionUpdatePayload(block: EditableBlock): Record<string, unknown> {
  return { [block.type]: notionBlockContent(block, false) };
}
