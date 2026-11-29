import { describe, expect, it } from "vitest";
import { areEditableBlocksEqual, canUpdateInPlace, planBlockPatch } from "../../shared/block-diff";
import { markdownToEditableBlocks } from "../../shared/notion-markdown";
import type { BlockPatchPlan, CanonicalBlock, EditableBlock, OpaqueBlock } from "../../shared/types";

function block(text: string, id?: string, type: EditableBlock["type"] = "paragraph"): EditableBlock {
  return { ...markdownToEditableBlocks(text)[0], id, type };
}

function opaque(id: string, notionType = "callout"): OpaqueBlock {
  return { kind: "opaque", id, notionType, reason: "unsupported_type", hasChildren: false };
}

function applyPlan(base: CanonicalBlock[], plan: BlockPatchPlan): CanonicalBlock[] {
  const blocks = [...base];
  const anchorIds = new Map<number, string>();
  plan.ops.forEach((operation, index) => {
    if (operation.op === "insert") {
      const anchor = operation.afterOpIndex === undefined
        ? operation.afterBlockId
        : anchorIds.get(operation.afterOpIndex);
      if (anchor === undefined) throw new Error("Insertion depends on an unavailable operation.");
      const position = anchor === null
        ? operation.useEndIfEmpty && blocks.length === 0 ? blocks.length : 0
        : blocks.findIndex((entry) => entry.id === anchor) + 1;
      if (anchor !== null && position === 0) throw new Error("Insertion anchor was not found.");
      const inserted = operation.blocks.map((entry, offset) => ({ ...entry, id: "inserted-" + index + "-" + offset }));
      blocks.splice(position, 0, ...inserted);
      anchorIds.set(index, inserted.at(-1)!.id);
    } else {
      const position = blocks.findIndex((entry) => entry.id === operation.blockId);
      if (blocks[position]?.kind !== "editable") throw new Error("Only existing editable blocks can be mutated.");
      if (operation.op === "update") {
        blocks[position] = { ...operation.block, id: operation.blockId };
      } else {
        blocks.splice(position, 1);
      }
    }
  });
  return blocks;
}

function expectResult(base: CanonicalBlock[], target: CanonicalBlock[], plan: BlockPatchPlan): void {
  const actual = applyPlan(base, plan);
  expect(actual.length).toBe(target.length);
  actual.forEach((entry, i) => {
    const expected = target[i];
    if (entry.kind === "editable" && expected.kind === "editable") {
      expect(areEditableBlocksEqual(entry, expected)).toBe(true);
    } else {
      expect(entry).toBe(expected);
    }
  });
}

describe("canonical equality", () => {
  it("ignores span chunking and reconciles default values", () => {
    const a = block("**abcd**", "a");
    const b = { ...a, id: undefined, richText: [
      { ...a.richText[0], text: "ab", href: undefined }, { ...a.richText[0], text: "cd", href: null },
    ] };
    expect(areEditableBlocksEqual(a, b)).toBe(true);
    expect(areEditableBlocksEqual(block("Todo", "a", "to_do"), {
      ...block("Todo", undefined, "to_do"),
      checked: false,
    })).toBe(true);
    expect(areEditableBlocksEqual(
      { ...block("const x = 1", "a", "code"), language: "ts" },
      { ...block("const x = 1", "b", "code"), language: "typescript" },
    )).toBe(true);
  });

  it("matches file images by block ID and ignores signed URL changes", () => {
    const file: EditableBlock = {
      ...block("Caption", "file-id", "image"),
      image: { sourceType: "file", url: "https://example.com/a?sig=1", expiryTime: "2026-01-01", caption: block("Caption").richText },
    };
    const refreshed: EditableBlock = {
      ...file, image: { ...file.image!, url: "https://example.com/a?sig=2", expiryTime: "2026-02-01" },
    };
    expect(planBlockPatch([file], [refreshed]).ops).toEqual([]);
    const edited = { ...refreshed, image: { ...refreshed.image!, caption: block("New caption").richText } };
    expect(planBlockPatch([file], [edited]).ops).toEqual([{ op: "update", blockId: "file-id", block: edited }]);
    expect(canUpdateInPlace(file, { ...edited, id: "other-file" })).toBe(false);
    const external: EditableBlock = { ...file, image: { ...file.image!, sourceType: "external" } };
    expect(canUpdateInPlace(file, external)).toBe(false);
    expect(canUpdateInPlace(external, { ...external, image: { ...external.image!, url: "https://example.com/b" } })).toBe(true);
    expect(canUpdateInPlace(block("---", "a", "divider"), block("---", undefined, "divider"))).toBe(false);
  });
});

describe("planBlockPatch", () => {
  it("emits no operations for an unchanged document", () => {
    const base = [block("A", "a"), opaque("note"), block("B", "b")];
    const target = [block("A"), base[1], block("B")];
    expect(planBlockPatch(base, target)).toEqual({
      ops: [],
      stats: { unchanged: 2, updated: 0, inserted: 0, deleted: 0, preservedOpaque: 1 },
    });
  });

  it("updates one typo in a 50-block note", () => {
    const base = Array.from({ length: 50 }, (_, i) => block("Paragraph " + i, "p-" + i));
    const target = base.map((entry, i) => i === 24 ? block("Corrected paragraph 24") : { ...entry, id: undefined });
    const plan = planBlockPatch(base, target);
    expect(plan.ops).toEqual([{ op: "update", blockId: "p-24", block: target[24] }]);
    expect(plan.stats).toEqual({ unchanged: 49, updated: 1, inserted: 0, deleted: 0, preservedOpaque: 0 });
    expectResult(base, target, plan);
  });

  it("replaces a type-converted block by inserting before deleting", () => {
    const base = [block("A", "a"), block("B", "b")];
    const target = [block("A"), block("B", undefined, "heading_2")];
    const plan = planBlockPatch(base, target);
    expect(plan.ops).toEqual([
      { op: "insert", afterBlockId: "a", useEndIfEmpty: false, blocks: [target[1]] },
      { op: "delete", blockId: "b" },
    ]);
    expect(plan.stats).toEqual({ unchanged: 1, updated: 0, inserted: 1, deleted: 1, preservedOpaque: 0 });
    expectResult(base, target, plan);
  });

  it("inserts at the start of a nonempty page", () => {
    const base = [block("A", "a")];
    const target = [block("Start"), block("A")];
    const plan = planBlockPatch(base, target);
    expect(plan.ops).toEqual([{ op: "insert", afterBlockId: null, useEndIfEmpty: false, blocks: [target[0]] }]);
    expectResult(base, target, plan);
  });

  it("inserts in the middle using the preceding surviving block", () => {
    const base = [block("A", "a"), block("B", "b")];
    const target = [block("A"), block("New"), block("B")];
    const plan = planBlockPatch(base, target);
    expect(plan.ops).toEqual([{ op: "insert", afterBlockId: "a", useEndIfEmpty: false, blocks: [target[1]] }]);
    expectResult(base, target, plan);
  });

  it("uses end for an empty page", () => {
    const target = [block("First")];
    const plan = planBlockPatch([], target);
    expect(plan.ops).toEqual([{ op: "insert", afterBlockId: null, useEndIfEmpty: true, blocks: target }]);
    expectResult([], target, plan);
  });

  it.each([[150, [100, 50]], [250, [100, 100, 50]]])(
    "batches %i inserts and chains indexes after preceding updates",
    (count, batchLengths) => {
      const base = [block("Before", "before"), block("After", "after")];
      const additions = Array.from({ length: count }, (_, i) => block("New " + i, undefined, "heading_1"));
      const target = [block("Updated"), ...additions, block("After")];
      const plan = planBlockPatch(base, target);
      expect(plan.ops[0]).toMatchObject({ op: "update", blockId: "before" });
      const inserts = plan.ops.filter((operation) => operation.op === "insert");
      expect(inserts.map((operation) => operation.blocks.length)).toEqual(batchLengths);
      expect(inserts.map((operation) => operation.afterBlockId)).toEqual(batchLengths.map(() => "before"));
      expect(inserts.map((operation) => operation.afterOpIndex))
        .toEqual(batchLengths.map((_, i) => i === 0 ? undefined : i));
      expect(plan.stats).toEqual({ unchanged: 1, updated: 1, inserted: count, deleted: 0, preservedOpaque: 0 });
      expectResult(base, target, plan);
    },
  );

  it("retains the longest exact subsequence when blocks reorder", () => {
    const base = [block("A", "a"), block("B", "b"), block("C", "c")];
    const target = [block("C"), block("A"), block("B")];
    const plan = planBlockPatch(base, target);
    expect(plan.ops).toEqual([
      { op: "insert", afterBlockId: null, useEndIfEmpty: false, blocks: [target[0]] },
      { op: "delete", blockId: "c" },
    ]);
    expect(plan.stats).toEqual({ unchanged: 2, updated: 0, inserted: 1, deleted: 1, preservedOpaque: 0 });
    expectResult(base, target, plan);
  });

  it("pairs edits in order and never mutates opaque blocks across large adjacent edits", () => {
    const callout = opaque("callout");
    const database = opaque("database", "child_database");
    const base = [
      block("Intro", "intro"), block("Remove this heading", "drop", "heading_2"), callout,
      block("Middle heading", "middle", "heading_1"), database, block("Old ending", "ending"),
    ];
    const target = [
      block("New start", undefined, "heading_1"), block("Edited intro"), callout,
      block("New middle"), block("Edited middle heading", undefined, "heading_1"),
      block("Middle bullet", undefined, "bulleted_list_item"), database,
      block("New last header", undefined, "heading_3"), block("Edited ending"), block("---"),
    ];
    const plan = planBlockPatch(base, target);
    expect(plan.ops.map((operation) => operation.op)).toEqual([
      "update", "update", "update", "insert", "insert", "insert", "insert", "insert", "delete",
    ]);
    expect(plan.ops.filter((operation) => operation.op === "insert").map((operation) => operation.afterBlockId))
      .toEqual([null, "callout", "middle", "database", "ending"]);
    expect(plan.stats).toEqual({ unchanged: 0, updated: 3, inserted: 5, deleted: 1, preservedOpaque: 2 });
    expectResult(base, target, plan);
  });

  it("defensively restores missing anchors in their original partitions", () => {
    const callout = opaque("callout");
    const database = opaque("database", "child_database");
    const base = [
      block("Above", "above"), callout, block("Between", "between"), database, block("Below", "below"),
    ];
    const target = [block("Above"), block("New boundary heading", undefined, "heading_2"),
      block("Between"), database, block("New below", "below")];
    const plan = planBlockPatch(base, target);
    expect(plan.stats).toEqual({ unchanged: 2, updated: 1, inserted: 1, deleted: 0, preservedOpaque: 2 });
    expectResult(base, [target[0], callout, ...target.slice(1)], plan);

    const clear = planBlockPatch(base, []);
    expect(clear.ops).toEqual([
      { op: "delete", blockId: "above" }, { op: "delete", blockId: "between" }, { op: "delete", blockId: "below" },
    ]);
    expectResult(base, [callout, database], clear);
  });

  it("keeps opaque anchors in base order if the target reorders or duplicates them", () => {
    const base = [opaque("first"), opaque("second"), opaque("third")];
    const plan = planBlockPatch(base, [base[2], base[0], base[0], base[1]]);
    expect(plan.ops).toEqual([]);
    expect(plan.stats.preservedOpaque).toBe(3);
    expectResult(base, base, plan);
  });
});
