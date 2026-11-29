import { describe, expect, it } from "vitest";
import { areEditableBlocksEqual } from "../../shared/block-diff";
import {
  canonicalBlocksToMarkdown,
  canonicalBlocksToSegments,
  chunkRichTextSpans,
  editableBlockToNotionCreatePayload,
  editableBlockToNotionUpdatePayload,
  markdownToCanonicalBlocks,
  markdownToEditableBlocks,
  normalizeNotionCodeLanguage,
  normalizeNotionRichText,
  notionBlocksToCanonical,
  parseInlineRichText,
  segmentsToCanonicalBlocks,
  serializeInlineRichText,
} from "../../shared/notion-markdown";
import type { EditableBlock, RichTextAnnotations, RichTextSpan } from "../../shared/types";

function span(text: string, styles: Partial<RichTextAnnotations> = {}, href: string | null = null): RichTextSpan {
  return {
    text, href,
    annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false, ...styles },
  };
}

function rawBlock(type: string, content: object, id = type, hasChildren = false) {
  return { object: "block", id, type, has_children: hasChildren, [type]: content };
}

const richText = (text: string) => [{ type: "text", text: { content: text } }];
const fileUrl = "https://files.example.com/notebook.png?signature=first";
const opaqueFixtures = [
  rawBlock("callout", { icon: { type: "emoji", emoji: "💡" }, rich_text: richText("Preserve this  callout.") }),
  rawBlock("child_database", { title: "Reading Tracker" }, "db", true),
  rawBlock("child_page", { title: "Draft Notes" }, "child", true),
  rawBlock("paragraph", { rich_text: richText("Heading for a subtree") }, "nested", true),
];

describe("inline rich text", () => {
  it("parses nested annotations, linked code, URLs with parentheses, and literal escapes", () => {
    const url = "https://example.com/a(b)";
    const markdown = "***both*** **bold [link](" + url + ")** [`code`](" + url + ") _italic_ ~~strike~~"
      + " \\* \\_ \\` \\[ \\\\";
    const expected = [
      span("both", { bold: true, italic: true }), span(" "),
      span("bold ", { bold: true }), span("link", { bold: true }, url), span(" "),
      span("code", { code: true }, url), span(" "), span("italic", { italic: true }),
      span(" "), span("strike", { strikethrough: true }), span(" * _ ` [ \\"),
    ];
    expect(parseInlineRichText(markdown)).toEqual(expected);
    expect(parseInlineRichText(serializeInlineRichText(expected))).toEqual(expected);
  });

  it("round-trips adjacent styles, reconstructed whitespace, and literal code backticks", () => {
    const spans = [
      span("A ", { bold: true, italic: true }), span("B", { italic: true }),
      span(" C ", { underline: true, strikethrough: true }),
      span("`x`", { code: true }, "https://example.com"),
      span(" &#32;"),
    ];
    expect(parseInlineRichText(serializeInlineRichText(spans))).toEqual(spans);
  });

  it("normalizes response and request-shaped text and tolerates malformed items", () => {
    expect(normalizeNotionRichText([
      null, {}, { type: "mention", plain_text: "Ada", href: "https://example.com" },
      { type: "text", text: { content: " L", link: { url: "https://example.com" } } },
      { type: "text", plain_text: "!", annotations: { bold: true, color: "red" } },
      { type: "equation", equation: { expression: "x^2" } },
    ])).toEqual([
      span("Ada L", {}, "https://example.com"), span("!", { bold: true }), span("x^2"),
    ]);
    expect(normalizeNotionRichText({})).toEqual([]);
  });
});

describe("Notion rich text limits", () => {
  it.each([[2000, [2000]], [2001, [2000, 1]], [4500, [2000, 2000, 500]]])(
    "splits %i UTF-16 code units at the exact safe boundary",
    (length, sizes) => {
      const chunks = chunkRichTextSpans([span("a".repeat(length))]);
      expect(chunks.map((value) => value.text.length)).toEqual(sizes);
      expect(chunks.map((value) => value.text).join("")).toBe("a".repeat(length));
    },
  );

  it("keeps an emoji pair together at index 1999 and preserves annotated links", () => {
    const original = span("a".repeat(1999) + "🧪" + "b".repeat(2200),
      { bold: true, italic: true }, "https://example.com");
    const chunks = chunkRichTextSpans([original]);
    expect(chunks.map((value) => value.text.length)).toEqual([1999, 2000, 202]);
    expect(chunks[1].text.startsWith("🧪")).toBe(true);
    expect(chunks.map((value) => value.text).join("")).toBe(original.text);
    expect(chunks.every((value) => value.href === original.href && value.annotations === original.annotations)).toBe(true);
  });

  it("splits a paragraph with over 100 runs or chunks into consecutive blocks without losing content", () => {
    const markdown = "**B**p".repeat(51) + "x".repeat(4500);
    const blocks = markdownToEditableBlocks(markdown);
    expect(blocks.map((block) => [block.type, block.richText.length])).toEqual([
      ["paragraph", 100], ["paragraph", 4],
    ]);
    expect(blocks.flatMap((block) => block.richText).map((value) => value.text).join(""))
      .toBe("Bp".repeat(51) + "x".repeat(4500));
    for (const block of blocks) {
      const payload = editableBlockToNotionCreatePayload(block);
      const { rich_text: items } = payload.paragraph as { rich_text: { text: { content: string } }[] };
      expect(items.length).toBeLessThanOrEqual(100);
      expect(items.every((item) => item.text.content.length <= 2000)).toBe(true);
    }
  });

  it("rejects direct oversized payloads instead of dropping rich text", () => {
    const [block] = markdownToEditableBlocks("# " + "**B**p".repeat(51));
    expect(() => editableBlockToNotionUpdatePayload(block)).toThrow(RangeError);
  });
});

describe("block conversion", () => {
  it("round-trips all 11 editable block types through real Notion block shapes and Markdown", () => {
    const raw = [
      ...["heading_1", "heading_2", "heading_3", "paragraph", "bulleted_list_item", "numbered_list_item", "quote"]
        .map((type) => rawBlock(type, { rich_text: richText(type === "quote" ? "First\nSecond" : type) })),
      rawBlock("to_do", { rich_text: richText("Done"), checked: true }),
      rawBlock("divider", {}),
      rawBlock("code", { rich_text: richText("const n = 1;\n```\n"), language: "typescript" }),
      rawBlock("image", { type: "external", external: { url: "https://example.com/(diagram).png" }, caption: richText("Diagram") }),
    ];
    const base = notionBlocksToCanonical(raw) as EditableBlock[];
    const markdown = canonicalBlocksToMarkdown(base);
    const roundTrip = markdownToEditableBlocks(markdown);
    expect(roundTrip.map((block) => block.type)).toEqual(base.map((block) => block.type));
    expect(roundTrip.map((block, i) => areEditableBlocksEqual(base[i], block))).toEqual(Array(11).fill(true));
    expect(canonicalBlocksToMarkdown(roundTrip)).toBe(markdown);
    expect(roundTrip.map((block) => editableBlockToNotionCreatePayload(block).type)).toEqual(raw.map((block) => block.type));
  });

  it("parses bullet, numbered and task variants and normalizes fence aliases", () => {
    const markdown = "* Bullet\n23. Number\n- [ ] Open\n- [X] Complete\n\n```ts\nlet x = 1\n```";
    expect(markdownToEditableBlocks(markdown)).toMatchObject([
      { type: "bulleted_list_item" }, { type: "numbered_list_item" },
      { type: "to_do", checked: false }, { type: "to_do", checked: true },
      { type: "code", language: "typescript" },
    ]);
    expect(["TS", "js", "py", "sh", "zsh", "yml", "md", "c++", "nix", "bogus", undefined]
      .map(normalizeNotionCodeLanguage)).toEqual([
      "typescript", "javascript", "python", "bash", "bash", "yaml", "markdown", "c++", "nix", "plain text", "plain text",
    ]);
  });

  it("round-trips Notion text that resembles block syntax or contains blank lines", () => {
    const base: EditableBlock[] = [
      { kind: "editable", type: "paragraph", richText: [span("# Literal paragraph\n\nContinuation")] },
      { kind: "editable", type: "paragraph", richText: [span("a``b", { code: true })] },
      { kind: "editable", type: "heading_1", richText: [span("  Heading")] },
      { kind: "editable", type: "heading_2", richText: [span("\ncode </code> &#10;", { code: true })] },
    ];
    expect(markdownToEditableBlocks(canonicalBlocksToMarkdown(base))).toEqual(base);
  });

  it("preserves hosted image ID, metadata and styled captions through Markdown edits", () => {
    const base = notionBlocksToCanonical([
      rawBlock("image", { type: "file", file: { url: fileUrl, expiry_time: "2026-12-01T00:00:00Z" },
        caption: richText("Original") }, "image-id"),
    ]) as EditableBlock[];
    expect(canonicalBlocksToMarkdown(base)).toBe("![Original](notion-block-image://image-id)");
    const [edited] = markdownToEditableBlocks("![**Edited**](notion-block-image://image-id)", base);
    expect(edited).toMatchObject({
      id: "image-id", type: "image", richText: [span("Edited", { bold: true })],
      image: { sourceType: "file", url: fileUrl, expiryTime: "2026-12-01T00:00:00Z", caption: [span("Edited", { bold: true })] },
    });
    expect(editableBlockToNotionUpdatePayload(edited)).toEqual({
      image: { caption: [{ type: "text", text: { content: "Edited" }, annotations: span("", { bold: true }).annotations }] },
    });
    expect(() => editableBlockToNotionCreatePayload(edited)).toThrow(/existing Notion-hosted image/);
    expect(markdownToEditableBlocks("![](notion-block-image://missing)")[0]?.type).toBe("paragraph");
  });

  it("uses the SDK's distinct create and update envelopes for external images", () => {
    const [image] = markdownToEditableBlocks("![](https://example.com/diagram.png)");
    const source = { external: { url: "https://example.com/diagram.png" }, caption: [] };
    expect(editableBlockToNotionCreatePayload(image)).toEqual({
      object: "block", type: "image", image: { type: "external", ...source },
    });
    expect(editableBlockToNotionUpdatePayload(image)).toEqual({ image: source });
  });
});

describe("opaque blocks", () => {
  it("extracts human-readable metadata without serializing raw block objects", () => {
    expect(notionBlocksToCanonical(opaqueFixtures)).toMatchObject([
      { kind: "opaque", notionType: "callout", title: "Callout", icon: "💡", summary: "Preserve this callout.", reason: "unsupported_type" },
      { kind: "opaque", id: "db", title: "Reading Tracker", reason: "structural", hasChildren: true },
      { kind: "opaque", id: "child", title: "Draft Notes", targetPageId: "child", reason: "structural" },
      { kind: "opaque", id: "nested", summary: "Heading for a subtree", reason: "nested_children" },
    ]);
    expect(notionBlocksToCanonical([
      { object: "block", id: "partial" }, rawBlock("bookmark", { url: "https://example.com" }),
    ])).toMatchObject([
      { kind: "opaque", id: "partial", notionType: "unsupported" },
      { kind: "opaque", notionType: "bookmark", url: "https://example.com" },
    ]);
  });

  it("provides editable insertion slots around adjacent opaque blocks and keeps base metadata", () => {
    const base = notionBlocksToCanonical([...opaqueFixtures.slice(0, 2),
      rawBlock("paragraph", { rich_text: richText("After") }, "after")]);
    const segments = canonicalBlocksToSegments(base);
    expect(segments.map((part) => part.segmentId)).toEqual(["md-0", "callout", "md-1", "db", "md-2"]);
    expect(segments[4]).toMatchObject({ markdown: "After", sourceBlockIds: ["after"] });
    expect(canonicalBlocksToSegments([])).toEqual([{ kind: "markdown", segmentId: "md-0", markdown: "", sourceBlockIds: [] }]);
    for (const part of segments) {
      if (part.kind === "markdown" && part.segmentId !== "md-2") part.markdown = part.segmentId;
    }
    const edited = segmentsToCanonicalBlocks(segments, base);
    expect(edited.map((block) => block.kind === "editable" ? block.richText[0].text : block.id))
      .toEqual(["md-0", "callout", "md-1", "db", "After"]);
    expect(edited[1]).toBe(base[0]);
    expect(edited[3]).toBe(base[1]);
    expect(segmentsToCanonicalBlocks([], base)).toEqual(base.slice(0, 2));
  });

  it("reattaches known markers, ignores duplicates, and appends every missing opaque block", () => {
    const base = notionBlocksToCanonical(opaqueFixtures);
    const markdown = canonicalBlocksToMarkdown(base);
    expect(markdown).toContain("<!-- notion-opaque:db:child_database -->");
    expect(markdownToCanonicalBlocks(markdown, base)).toEqual(base);
    const edited = markdownToCanonicalBlocks(
      "First\n\n<!-- notion-opaque:db:child_database -->\n\nLast\n\n<!-- notion-opaque:db:child_database -->", base,
    );
    expect(edited.map((block) => block.kind === "opaque" ? block.id : block.richText[0].text))
      .toEqual(["First", "db", "Last", "callout", "child", "nested"]);
    expect(markdownToCanonicalBlocks("No markers", base).slice(1)).toEqual(base);
  });

  it("leaves a marker inside a fenced code block as code", () => {
    const base = notionBlocksToCanonical(opaqueFixtures.slice(0, 1));
    const code = "```md\n<!-- notion-opaque:callout:callout -->\n```";
    expect(markdownToCanonicalBlocks(code, base)).toEqual([
      { kind: "editable", type: "code", language: "markdown", richText: [span("<!-- notion-opaque:callout:callout -->")] },
      base[0],
    ]);
  });
});
