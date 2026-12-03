import { mergeRichTextSpans, normalizeNotionCodeLanguage } from "./notion-markdown";
import type { BlockDiffSummary, BlockPatchOp, BlockPatchPlan, CanonicalBlock, EditableBlock, OpaqueBlock, RichTextSpan } from "./types";

function richTextKey(spans: RichTextSpan[]) {
  return mergeRichTextSpans(spans).map(({ text, href, annotations }) => [
    text, href, annotations.bold, annotations.italic, annotations.strikethrough, annotations.underline, annotations.code,
  ]);
}

function editableBlockKey(block: EditableBlock): string {
  const { type, image } = block;
  if (type === "image") {
    const identity = image?.sourceType === "file" ? block.id ?? image.url : image?.url;
    return JSON.stringify([type, image?.sourceType, identity, richTextKey(image?.caption ?? block.richText)]);
  }
  if (type === "divider") return type;
  if (type === "code") {
    const text = block.richText.map((span) => span.text).join("");
    return JSON.stringify([type, normalizeNotionCodeLanguage(block.language), text]);
  }
  return JSON.stringify([type, type === "to_do" && block.checked === true, richTextKey(block.richText)]);
}

export function areEditableBlocksEqual(a: EditableBlock, b: EditableBlock): boolean {
  return editableBlockKey(a) === editableBlockKey(b);
}

export function canUpdateInPlace(a: EditableBlock, b: EditableBlock): boolean {
  if (a.type !== b.type || a.type === "divider") return false;
  if (a.type !== "image") return true;
  if (a.image?.sourceType === "external") return b.image?.sourceType === "external";
  return a.image?.sourceType === "file" && b.image?.sourceType === "file" && !!a.id && a.id === b.id;
}

type Match = { baseIndex: number; targetIndex: number };

function longestMatches<Base, Target>(
  base: Base[],
  target: Target[],
  equal: (a: Base, b: Target) => boolean,
): Match[] {
  const matches: Match[] = [];
  if (!base.length || !target.length) return matches;
  const lengths = Array.from({ length: base.length + 1 }, () => new Uint32Array(target.length + 1));
  for (let i = base.length - 1; i >= 0; i--) {
    for (let j = target.length - 1; j >= 0; j--) {
      lengths[i][j] = equal(base[i], target[j])
        ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < base.length && j < target.length && lengths[i][j] > 0) {
    if (equal(base[i], target[j])) {
      matches.push({ baseIndex: i++, targetIndex: j++ });
    } else if (lengths[i + 1][j] > lengths[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return matches;
}

function partitionBase(blocks: CanonicalBlock[]) {
  const slices: EditableBlock[][] = [[]];
  const anchors: OpaqueBlock[] = [];
  for (const block of blocks) {
    if (block.kind === "opaque") {
      anchors.push(block);
      slices.push([]);
    } else {
      slices[anchors.length].push(block);
    }
  }
  return { slices, anchors };
}

function distributeUnanchoredRange(base: EditableBlock[][], target: EditableBlock[]): EditableBlock[][] {
  if (base.length === 1) return [target];

  // Recover absent boundaries using surviving IDs or exact content, then use the
  // previous slice length to place any edits with no matching neighbors.
  const identify = (block: EditableBlock) => ({ id: block.id, key: editableBlockKey(block) });
  const matches = longestMatches(base.flat().map(identify), target.map(identify),
    (a, b) => (!!a.id && a.id === b.id) || a.key === b.key);
  let baseEnd = 0;
  let targetStart = 0;
  let matchIndex = 0;
  const slices = base.slice(0, -1).map((slice) => {
    baseEnd += slice.length;
    while (matches[matchIndex]?.baseIndex < baseEnd) matchIndex++;
    const before = matches[matchIndex - 1];
    const after = matches[matchIndex];
    const predictedEnd = before
      ? before.targetIndex + baseEnd - before.baseIndex
      : targetStart + slice.length;
    const end = Math.max(targetStart, Math.min(predictedEnd, after?.targetIndex ?? target.length));
    const result = target.slice(targetStart, end);
    targetStart = end;
    return result;
  });
  slices.push(target.slice(targetStart));
  return slices;
}

function partitionTarget(blocks: CanonicalBlock[], base: ReturnType<typeof partitionBase>): EditableBlock[][] {
  const anchorIndexes = new Map(base.anchors.map((block, index) => [block.id, index]));
  const slices: EditableBlock[][] = [];
  let editable: EditableBlock[] = [];
  for (const block of blocks) {
    if (block.kind === "editable") {
      editable.push(block);
      continue;
    }
    const index = anchorIndexes.get(block.id);
    if (index === undefined || index < slices.length) continue;
    slices.push(...distributeUnanchoredRange(base.slices.slice(slices.length, index + 1), editable));
    editable = [];
  }
  return slices.concat(distributeUnanchoredRange(base.slices.slice(slices.length), editable));
}

function requireBlockId(id: string | null | undefined): string {
  if (!id) throw new TypeError("Patch base blocks must have IDs to be mutated or used as insertion anchors.");
  return id;
}

export function planBlockPatch(baseBlocks: CanonicalBlock[], targetBlocks: CanonicalBlock[]): BlockPatchPlan {
  const base = partitionBase(baseBlocks);
  const target = partitionTarget(targetBlocks, base);
  const updates: BlockPatchOp[] = [];
  const deletes: BlockPatchOp[] = [];
  const insertRuns: { afterBlockId: string | null; blocks: EditableBlock[] }[] = [];
  const stats = { unchanged: 0, updated: 0, inserted: 0, deleted: 0, preservedOpaque: base.anchors.length };

  base.slices.forEach((baseSlice, index) => {
    const targetSlice = target[index];
    const unchanged = longestMatches(baseSlice.map(editableBlockKey), targetSlice.map(editableBlockKey),
      (a, b) => a === b);
    const survivors = new Map<number, string | undefined>();
    let baseStart = 0;
    let targetStart = 0;

    function pairGap(baseEnd: number, targetEnd: number) {
      const gapBase = baseSlice.slice(baseStart, baseEnd);
      const gapTarget = targetSlice.slice(targetStart, targetEnd);
      const paired = longestMatches(gapBase, gapTarget, canUpdateInPlace);
      const updated = new Set<number>();
      for (const { baseIndex, targetIndex } of paired) {
        const blockId = requireBlockId(gapBase[baseIndex].id);
        updates.push({ op: "update", blockId, block: gapTarget[targetIndex] });
        survivors.set(targetStart + targetIndex, blockId);
        updated.add(baseIndex);
        stats.updated++;
      }
      gapBase.forEach((block, i) => {
        if (updated.has(i)) return;
        deletes.push({ op: "delete", blockId: requireBlockId(block.id) });
        stats.deleted++;
      });
    }

    for (const { baseIndex, targetIndex } of unchanged) {
      pairGap(baseIndex, targetIndex);
      survivors.set(targetIndex, baseSlice[baseIndex].id);
      stats.unchanged++;
      baseStart = baseIndex + 1;
      targetStart = targetIndex + 1;
    }
    pairGap(baseSlice.length, targetSlice.length);

    let cursor: string | null | undefined = base.anchors[index - 1]?.id ?? null;
    let pending: EditableBlock[] = [];
    function flushInserts() {
      if (!pending.length) return;
      insertRuns.push({ afterBlockId: cursor === null ? null : requireBlockId(cursor), blocks: pending });
      stats.inserted += pending.length;
      pending = [];
    }

    targetSlice.forEach((block, i) => {
      if (survivors.has(i)) {
        flushInserts();
        cursor = survivors.get(i);
      } else {
        pending.push(block);
      }
    });
    flushInserts();
  });

  const ops = [...updates];
  for (const { afterBlockId, blocks } of insertRuns) {
    let afterOpIndex: number | undefined;
    for (let start = 0; start < blocks.length; start += 100) {
      ops.push({
        op: "insert",
        blocks: blocks.slice(start, start + 100),
        afterBlockId,
        ...(afterOpIndex === undefined ? {} : { afterOpIndex }),
        useEndIfEmpty: start === 0 && baseBlocks.length === 0,
      });
      afterOpIndex = ops.length - 1;
    }
  }
  return { ops: ops.concat(deletes), stats };
}

export function summarizeBlockPatch(plan: BlockPatchPlan, baseBlocks: CanonicalBlock[]): BlockDiffSummary {
  const { unchanged, updated, inserted, deleted, preservedOpaque } = plan.stats;
  const operations: BlockDiffSummary["operations"] = [];
  if (unchanged) operations.push({ op: "keep", count: unchanged });
  for (const block of baseBlocks) {
    if (block.kind === "opaque") operations.push({ op: "preserve", blockId: block.id, blockType: block.notionType });
  }
  for (const [index, op] of plan.ops.entries()) {
    const step = index + 1;
    if (op.op === "insert") {
      const position = op.afterOpIndex !== undefined ? `After operation ${op.afterOpIndex + 1}`
        : op.afterBlockId ? `After ${op.afterBlockId}` : op.useEndIfEmpty ? "At end" : "At start";
      operations.push({ op: "create", step, blockTypes: op.blocks.map((block) => block.type), position });
    } else {
      operations.push({ op: op.op, step, blockId: op.blockId });
    }
  }
  return { counts: { keep: unchanged, update: updated, create: inserted, delete: deleted, preserve: preservedOpaque }, operations };
}
