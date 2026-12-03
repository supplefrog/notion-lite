import { summarizeBlockPatch } from "../shared/block-diff";
import { markdownToEditableBlocks, parseInlineRichText } from "../shared/notion-markdown";
import type { CanonicalBlock, CreatePageRequest, EditableBlock, OpaqueBlock, PatchPageRequest, TreeResponse } from "../shared/types";
import {
  buildTree, checkConflict, insertPosition, newestFirst, normalizedTitle, pageDetail, planPagePatch,
  searchResult, StoreError, type PageMetadata, type WorkspaceStore,
} from "./store";

type MockPage = PageMetadata & { blocks: CanonicalBlock[]; inTrash: boolean };
type Seed = [id: string, title: string, parentId: string | null, markdown: string, icon?: string];
const INBOX = "sec-inbox";
const PRIVATE = "sec-private";
const PUBLIC = "sec-public-cms";
const REFLECTIONS = "page-reflections";
const STEADY_IMAGE = "blk-img-steady";
const EXPIRED_IMAGE = "blk-img-expired-demo";
const QUICK_REF_IMAGE = "blk-quick-ref-image";
const MOCK_IMAGE_IDS = new Set([STEADY_IMAGE, EXPIRED_IMAGE, QUICK_REF_IMAGE]);

const longPassage = [
  "On Monday I tried to reconstruct a decision from a week earlier. I had four tabs open, each with a plausible version of the same note. One contained the decision, another contained the objection that changed it, and a third contained the source that would have let me evaluate both. I spent the first few minutes checking dates and opening links. By the time I had the full trail, I had forgotten the wording of the question that sent me looking in the first place.",
  "The next day I wrote the decision, objection, and source on the same page and gave the page a title that matched the words I would use to look for it. When the question came up again, I could hold it in my head all the way through the lookup. I also noticed that the objection was narrower than I had remembered. It applied to the initial rollout and left room for a smaller trial, which was enough to make progress that afternoon.",
  "I used to measure this kind of improvement by timing the trip from search to result. The more revealing measurement was how many times I had to rephrase the thing I was trying to learn. Each time I had to remember a folder name or decide which version was authoritative, I exchanged a question about the work for a question about the filing system. These detours were short and individually reasonable. Together they made it harder to follow a line of thought across more than one document.",
  "Fast retrieval also made it easier to leave loose ends visible. I could put a date beside an unresolved claim and return to it after the next conversation. Previously I tended to write a summary that sounded more settled than the underlying evidence, because I knew how inconvenient a second visit would be. A useful archive should make revision ordinary. I can point a colleague at the current answer and still keep the observations that might cause us to change it.",
  "For the next month I am keeping a small list of moments when I abandon a lookup. I record the question as I originally phrased it and the last thing I tried. Once a week I pick one entry and fix the smallest obstacle I can find. Sometimes the fix is a title, sometimes it is moving a link into the paragraph it supports, and sometimes it is deciding which document owns the answer. The test is whether I can answer the same question on a busy day while it still matters.",
].join(" ");

const seeds: Seed[] = [
  [INBOX, "1. Inbox", null, "A place for incoming notes and small tasks. Sort them when you have enough context to decide where they belong.", "📥"],
  ["page-messages-archive", "Messages Archive", INBOX, "## 18 November · 09:40\n\nNora moved Friday’s review to 14:00. Bring a short list of open questions.\n\n---\n\n## 20 November · 16:15\n\nThe [project checklist](https://www.notion.com/help) is ready for a final pass."],
  ["page-todo", "To Do", INBOX, "# This week\n\n## Home\n\n- [x] Renew library card\n- [ ] Back up travel photos\n\n### Friday\n\n- [ ] Send the **review notes**\n- [x] ~~Print the old draft~~"],
  ["page-tools", "Tools", INBOX, "## Small scripts\n\nUse `rg` to locate notes by their titles before reorganizing the folders.\n\n```ts\nconst noteTitles = pages.map((page) => page.title);\n```\n\n```sh\nrg --files -g '*.md'\n```"],
  ["page-unsorted", "Unsorted", INBOX, "- Check the closing time for the library.\n- Keep the link to the [MDN web docs](https://developer.mozilla.org/).\n\n> Ask which detail would change the decision."],
  ["page-pixel7-pwa", "Pixel 7 PWA Checklist", INBOX, "## Home-screen check\n\n- [ ] Install from Chrome and launch from the home screen.\n- [ ] Test drawer and editor scrolling with 90 Hz enabled.\n- [ ] Check safe-area padding in portrait and landscape.\n- [ ] Capture a note in airplane mode and reconnect."],
  [PRIVATE, "2. Private", null, "Personal notes, reading plans, and journal entries.", "🔒"],
  ["page-career-study", "Career & Study", PRIVATE, "Choose one reading goal for the week and write a short account of what you learned.\n\n## Friday review\n\nTurn each unanswered question into a short practice exercise."],
  ["page-creds", "Creds", PRIVATE, "Recovery checklist for shared home devices. Record the device owner, backup location, and date of the last recovery drill.\n\n## Recovery drill\n\nVerify you can reach the offline backup from a second device."],
  ["page-diary", "Diary", PRIVATE, "## Sunday, 22 November\n\nI took the slow road home after the rain. The bakery had opened its back door, and the street smelled of bread for half a block. I waited at the crossing long enough to see a delivery rider stop and retie a bundle of flowers.\n\nI meant to spend the afternoon clearing the desk. Instead I read three chapters beside the window, with the receipts still spread out where I had left them. It felt *surprisingly easy* to return to the book after making tea.\n\n> I want to remember the walk more clearly than the list of things I bought.\n\nTomorrow I’ll see whether the alley is as quiet before the shops open."],
  ["page-dreams", "Dreams", PRIVATE, "## 17 November\n\nA station with no platform numbers. Someone directed me upstairs to find the sea.\n\n---\n\n## 25 November\n\nI opened a map and found a pencil drawing of the room I was already in."],
  [REFLECTIONS, "Reflections", PRIVATE, "## A quieter review\n\nI’m trying a shorter weekly review built around one observation and a small next step.\n\nThe diagrams capture the two versions I tested."],
  [PUBLIC, "3. Public (CMS)", null, "Published guides and essays, alongside drafts for future updates.", "🌐"],
  ["page-buying-guides", "Buying Guides", PUBLIC, "Start with the constraints that would actually rule out a purchase. Compare the remaining candidates after trying them in the intended environment."],
  ["page-keyboards-2026", "Mechanical Keyboards 2026", "page-buying-guides", "### What to compare\n\n- Compact boards leave more room for the mouse.\n- Silent tactile switches suit a shared workroom.\n- Check firmware support and replacement keycaps.\n\n> Type a paragraph at normal speed before spending time on switch samples.\n\n[VIA setup guide](https://www.caniusevia.com/docs/specification)"],
  ["page-essays-ideas", "Essays & Ideas", PUBLIC, "Drafts and published writing on tools, habits, and the way people learn from their work."],
  ["page-fast-tools-essay", "Why Fast Tools Change How You Think", "page-essays-ideas", "## The question you carry\n\n***A small delay changes what you remember.*** Read the **related [web performance notes](https://web.dev/learn/performance)** and keep a [`performance.now()`](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now) measurement next to your observations.\n\n> Write down what you wanted to know before you open the search box.\n\n" + longPassage],
  ["page-protocols", "Protocols", PUBLIC, "## Weekly archive review\n\n1. Capture unresolved notes.\n2. Check links against the current documents.\n3. Schedule the next review.\n\n```sh\nrg -l 'TODO' notes/\n```"],
  ["page-skills", "Skills", PUBLIC, "Pick a task that reproduces the part of the skill you find difficult.\n\n## Practice log\n\nRecord one improvement and one thing you still have to practice."],
  ["page-quick-ref", "Quick Reference", PUBLIC, "# Heading 1\n\n## Heading 2\n\n### Heading 3\n\nA paragraph with *emphasis* and **bold text**.\n\n- One bullet\n\n1. First numbered item\n\n- [ ] Checkable task\n\n> A short quotation\n\n---\n\n```js\nconst ready = true;\n```"],
  ["page-archive-notes", "Archive Notes", PUBLIC, "Working notes from the last index review. Archive this page once the links have been checked."],
];

function card(id: string, notionType: string, title: string, extras: Partial<OpaqueBlock> = {}): OpaqueBlock {
  const hasChildren = notionType === "child_database" || notionType === "child_page";
  return { kind: "opaque", id, notionType, title, hasChildren, reason: hasChildren ? "structural" : "unsupported_type", ...extras };
}

function imagePath(blockId: string): string {
  return `/api/blocks/${encodeURIComponent(blockId)}/image`;
}

function fileImage(id: string, label: string, expired = false): EditableBlock {
  const caption = parseInlineRichText(label);
  return {
    kind: "editable", id, type: "image", richText: caption,
    image: { sourceType: "file", url: `${imagePath(id)}?asset=1${expired ? "&expired=1" : ""}`, expiryTime: null, caption },
  };
}

function withId(block: EditableBlock): EditableBlock & { id: string } {
  return { ...structuredClone(block), id: `blk-${crypto.randomUUID()}` };
}

export class MockStore implements WorkspaceStore {
  private readonly pages = new Map<string, MockPage>();

  constructor(private readonly inboxPageId?: string) {
    seeds.forEach(([id, title, parentId, markdown, icon], index) => {
      const timestamp = new Date(Date.UTC(2026, 10, 15, 9, index)).toISOString();
      const blocks = markdownToEditableBlocks(markdown).map((block, i) => ({ ...block, id: `blk-${id}-${i}` }));
      this.pages.set(id, { id, title, icon: icon ?? null, parentId, url: null, createdTime: timestamp, lastEditedTime: timestamp, blocks, inTrash: false });
    });
    const content = (id: string) => this.pages.get(id)!.blocks;
    content("page-tools").push(card("blk-tools-bookmark", "bookmark", "MDN Web Docs", { url: "https://developer.mozilla.org/" }));
    content("page-career-study").splice(1, 0, card("blk-study-tracker", "child_database", "Study & Reading Tracker"));
    content("page-creds").splice(1, 0, card("blk-creds-callout", "callout", "Use a password manager for actual secrets", { icon: "🔑" }));
    content(REFLECTIONS).push(fileImage(STEADY_IMAGE, "Weekly review diagram"), fileImage(EXPIRED_IMAGE, "Review cycle after revision", true));
    content("page-buying-guides").push(card("page-keyboards-2026", "child_page", "Mechanical Keyboards 2026", { targetPageId: "page-keyboards-2026" }));
    content("page-essays-ideas").push(card("page-fast-tools-essay", "child_page", "Why Fast Tools Change How You Think", { targetPageId: "page-fast-tools-essay" }));
    content("page-protocols").splice(1, 0, card("blk-protocol-callout", "callout", "Review open notes before moving them", { icon: "📌" }));
    content("page-skills").splice(1, 0, card("blk-skill-matrix", "child_database", "Skill Progression Matrix"));
    content("page-quick-ref").push(fileImage(QUICK_REF_IMAGE, "Sample diagram"));
  }

  private activePages(): MockPage[] {
    return [...this.pages.values()].filter((page) => !page.inTrash);
  }

  private page(id: string): MockPage {
    const page = this.pages.get(id);
    if (!page || page.inTrash) throw new StoreError("NOT_FOUND", "The requested page was not found.");
    return page;
  }

  private tree(): TreeResponse {
    return buildTree(this.activePages(), this.inboxPageId);
  }

  async getTree() {
    return this.tree();
  }

  async search(query: string, limit = 20) {
    const tree = this.tree();
    const term = query.toLowerCase();
    const results = Object.values(tree.flatIndex).filter(({ title }) => title.toLowerCase().includes(term));
    if (!term) results.sort(newestFirst);
    return { query, results: results.slice(0, limit).map(searchResult) };
  }

  async getPage(pageId: string) {
    const { blocks, inTrash: _inTrash, ...metadata } = this.page(pageId);
    const { parentId, sectionId, pathTitles } = this.tree().flatIndex[pageId];
    return pageDetail(metadata, structuredClone(blocks), { parentId, sectionId, pathTitles });
  }

  async createPage(input: CreatePageRequest) {
    const parentId = input.parentId?.trim() || this.tree().inboxPageId;
    this.page(parentId);
    const id = `page-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    this.pages.set(id, {
      id, parentId, title: normalizedTitle(input.title), icon: input.icon ?? null, url: null,
      createdTime: now, lastEditedTime: now, blocks: markdownToEditableBlocks(input.markdown ?? "").map(withId), inTrash: false,
    });
    return this.getPage(id);
  }

  async patchPage(pageId: string, input: PatchPageRequest, includeDiff = false) {
    const page = this.page(pageId);
    checkConflict(page.lastEditedTime, input);
    const plan = planPagePatch(page.blocks, input);
    const diff = includeDiff ? summarizeBlockPatch(plan, page.blocks) : undefined;
    const blocks = page.blocks.slice();
    const inserted = new Map<number, string>();
    function findBlock(id: string) {
      const index = blocks.findIndex((block) => block.id === id);
      if (index < 0) throw new StoreError("INTERNAL_ERROR", "The patch references a missing block.");
      return index;
    }

    for (const [index, op] of plan.ops.entries()) {
      if (op.op === "update") {
        const at = findBlock(op.blockId);
        const old = blocks[at];
        const updated = { ...structuredClone(op.block), id: op.blockId };
        if (old.kind === "editable" && old.image?.sourceType === "file" && updated.image) {
          updated.image = { ...old.image, caption: updated.image.caption };
        }
        blocks[at] = updated;
      } else if (op.op === "insert") {
        if (op.blocks.some((block) => block.image?.sourceType === "file")) {
          throw new StoreError("INVALID_REQUEST", "An existing Notion-hosted image cannot be created from its block reference.");
        }
        const position = insertPosition(op, inserted, blocks.length > 0);
        const at = position.type === "start" ? 0 : position.type === "end" ? blocks.length : findBlock(position.after_block.id) + 1;
        const batch = op.blocks.map(withId);
        blocks.splice(at, 0, ...batch);
        inserted.set(index, batch[batch.length - 1].id);
      } else {
        blocks.splice(findBlock(op.blockId), 1);
      }
    }

    const title = input.title === undefined ? page.title : normalizedTitle(input.title);
    const apiCalls = plan.ops.length + Number(title !== page.title);
    if (apiCalls) {
      page.blocks = blocks;
      page.title = title;
      page.lastEditedTime = new Date(Math.max(Date.now(), Date.parse(page.lastEditedTime) + 1)).toISOString();
    }
    return { page: await this.getPage(pageId), stats: { ...plan.stats, apiCalls }, ...(diff && { diff }) };
  }

  async deletePage(pageId: string) {
    this.page(pageId);
    const sections = this.tree();
    const queue = [...sections.sections];
    while (queue.length) {
      const node = queue.pop()!;
      if (node.id !== pageId) {
        queue.push(...node.children);
        continue;
      }
      const toArchive = [node];
      while (toArchive.length) {
        const descendant = toArchive.pop()!;
        this.page(descendant.id).inTrash = true;
        toArchive.push(...descendant.children);
      }
      break;
    }
    return { ok: true, id: pageId, archived: true, inTrash: true } as const;
  }

  async getBlockImage(blockId: string) {
    const image = this.findImage(blockId);
    if (!image) throw new StoreError("NOT_FOUND", "The requested image was not found.");
    if (MOCK_IMAGE_IDS.has(blockId)) {
      const now = Date.now();
      return { blockId, url: `${imagePath(blockId)}?asset=1&token=${now}`, expiresAt: new Date(now + 3_600_000).toISOString(), sourceType: "file" } as const;
    }
    return { blockId, url: image.url, expiresAt: image.expiryTime, sourceType: image.sourceType };
  }

  private findImage(blockId: string) {
    const block = this.activePages().flatMap(({ blocks }) => blocks).find(({ id }) => id === blockId);
    return block?.kind === "editable" && block.type === "image" ? block.image : undefined;
  }

  renderMockImageAsset(blockId: string, expired: boolean): Response | null {
    if (!MOCK_IMAGE_IDS.has(blockId) || !this.findImage(blockId)) return null;
    if (expired) return new Response("The signed image URL has expired.", { status: 403 });
    const title = blockId === EXPIRED_IMAGE ? "Revised review cycle" : "Weekly review";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="320" viewBox="0 0 720 320" role="img" aria-labelledby="title">
  <title id="title">${title}</title>
  <rect width="720" height="320" rx="18" fill="#f4f1e8"/>
  <text x="48" y="74" font-family="Georgia,serif" font-size="36" fill="#23291e">${title}</text>
  <g fill="#e0e8d2" stroke="#82936d" stroke-width="2">
    <rect x="48" y="122" width="180" height="88" rx="12"/>
    <rect x="270" y="122" width="180" height="88" rx="12"/>
    <rect x="492" y="122" width="180" height="88" rx="12"/>
  </g>
  <path d="M228 166h37m-12-7 12 7-12 7m197-7h37m-12-7 12 7-12 7M580 220v36H138v-36m-7 12 7-12 7 12" fill="none" stroke="#5e7450" stroke-width="2"/>
  <g fill="#253121" font-family="system-ui,sans-serif" font-size="21" text-anchor="middle">
    <text x="138" y="173">Observe</text>
    <text x="360" y="173">Choose</text>
    <text x="582" y="173">Try</text>
  </g>
</svg>`;
    return new Response(svg, { headers: { "Content-Type": "image/svg+xml" } });
  }
}
