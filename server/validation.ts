import type { CanonicalBlock, CreatePageRequest, DocumentSegment, OpaqueBlock, PatchPageRequest, RichTextSpan } from "../shared/types";
import { StoreError } from "./store";

const editableTypes = new Set([
  "heading_1", "heading_2", "heading_3", "paragraph", "bulleted_list_item", "numbered_list_item",
  "to_do", "quote", "divider", "code", "image",
]);
const annotations = ["bold", "italic", "strikethrough", "underline", "code"];
const opaqueReasons = new Set(["structural", "nested_children", "unsupported_type"]);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function optionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function optionalNullableString(value: unknown): value is string | null | undefined {
  return value === null || optionalString(value);
}

function isRichText(value: unknown): value is RichTextSpan[] {
  return Array.isArray(value) && value.every((span) => {
    if (!record(span) || typeof span.text !== "string" || !optionalNullableString(span.href)) return false;
    const properties = span.annotations;
    return record(properties) && annotations.every((key) => typeof properties[key] === "boolean");
  });
}

function isOpaqueBlock(value: unknown): value is OpaqueBlock {
  return record(value) && value.kind === "opaque" && typeof value.id === "string"
    && typeof value.notionType === "string" && typeof value.hasChildren === "boolean"
    && typeof value.reason === "string" && opaqueReasons.has(value.reason);
}

function isBlock(value: unknown): value is CanonicalBlock {
  if (isOpaqueBlock(value)) return true;
  if (!record(value) || value.kind !== "editable" || typeof value.type !== "string" || !editableTypes.has(value.type)
    || !optionalString(value.id) || !isRichText(value.richText) || !optionalString(value.language)
    || (value.checked !== undefined && typeof value.checked !== "boolean")) return false;
  if (value.type !== "image") return value.image === undefined;
  const image = value.image;
  return record(image) && typeof image.url === "string" && (image.expiryTime === null || typeof image.expiryTime === "string")
    && isRichText(image.caption) && (image.sourceType === "file" || (image.sourceType === "external"
      && (/^https?:\/\/[^/?#]+/i.test(image.url) || image.url.startsWith("/api/blocks/"))));
}

function isSegment(value: unknown): value is DocumentSegment {
  if (!record(value) || typeof value.segmentId !== "string") return false;
  if (value.kind === "opaque") return isOpaqueBlock(value.block);
  return value.kind === "markdown" && typeof value.markdown === "string" && Array.isArray(value.sourceBlockIds)
    && value.sourceBlockIds.every((id) => typeof id === "string");
}

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  const value: unknown = await request.json().catch(() => null);
  if (!record(value)) throw new StoreError("INVALID_REQUEST", "Send a JSON object in the request body.");
  return value;
}

export function createInput(body: Record<string, unknown>): CreatePageRequest {
  const { title, parentId, markdown, icon } = body;
  if (typeof title !== "string" || !optionalString(parentId) || !optionalString(markdown) || !optionalNullableString(icon)) {
    throw new StoreError("INVALID_REQUEST", "A page requires a title and valid page fields.");
  }
  return { title, parentId, markdown, icon };
}

export function patchInput(body: Record<string, unknown>): PatchPageRequest {
  const { title, blocks, segments, markdown, baseBlocks, expectedLastEditedTime, forceOverwrite } = body;
  if (!optionalString(title) || !optionalString(markdown) || !optionalString(expectedLastEditedTime)
    || (expectedLastEditedTime !== undefined && !Number.isFinite(Date.parse(expectedLastEditedTime)))
    || (forceOverwrite !== undefined && typeof forceOverwrite !== "boolean")
    || (blocks !== undefined && (!Array.isArray(blocks) || !blocks.every(isBlock)))
    || (baseBlocks !== undefined && (!Array.isArray(baseBlocks) || !baseBlocks.every(isBlock)))
    || (segments !== undefined && (!Array.isArray(segments) || !segments.every(isSegment)))) {
    throw new StoreError("INVALID_REQUEST", "The page patch contains invalid fields.");
  }
  return { title, blocks, segments, markdown, baseBlocks, expectedLastEditedTime, forceOverwrite };
}
