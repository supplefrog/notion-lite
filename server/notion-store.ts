import { Client } from "@notionhq/client";
import type {
  BlockObjectRequest, PageIconRequest, PageObjectResponse, RichTextItemRequest,
  UpdateBlockParameters,
} from "@notionhq/client";
import {
  chunkRichTextSpans, editableBlockToNotionCreatePayload, editableBlockToNotionUpdatePayload,
  markdownToEditableBlocks, normalizeNotionRichText, notionBlocksToCanonical,
} from "../shared/notion-markdown";
import type { CreatePageRequest, EditableBlock, PatchPageRequest, TreeFlatEntry } from "../shared/types";
import {
  buildTree, checkConflict, insertPosition, newestFirst, normalizedTitle, pageDetail, planPagePatch,
  searchResult, StoreError, type PageMetadata, type WorkspaceStore,
} from "./store";

function isActivePage(page: { object: string }): page is PageObjectResponse {
  return page.object === "page" && "properties" in page && !(page as PageObjectResponse).in_trash;
}

function titleProperty(page: PageObjectResponse) {
  return Object.entries(page.properties).find(([, property]) => property.type === "title");
}

function metadata(page: PageObjectResponse): PageMetadata {
  const title = titleProperty(page)?.[1];
  const parent = page.parent;
  const parentId = parent.type === "page_id" ? parent.page_id
    : parent.type === "block_id" ? parent.block_id
    : parent.type === "data_source_id" ? parent.data_source_id
    : parent.type === "database_id" ? parent.database_id : null;
  const icon = page.icon;
  const iconValue = icon?.type === "emoji" ? icon.emoji
    : icon?.type === "file" ? icon.file.url
    : icon?.type === "external" ? icon.external.url
    : icon?.type === "custom_emoji" ? icon.custom_emoji.url : null;
  return {
    id: page.id,
    title: normalizedTitle(normalizeNotionRichText(title?.type === "title" ? title.title : []).map(({ text }) => text).join("")),
    icon: iconValue, parentId, url: page.url ?? null, createdTime: page.created_time, lastEditedTime: page.last_edited_time,
  };
}

function titleItems(title: string): RichTextItemRequest[] {
  const chunks = chunkRichTextSpans([{
    text: title,
    annotations: { bold: false, italic: false, strikethrough: false, underline: false, code: false },
  }]);
  if (chunks.length > 100) throw new StoreError("INVALID_REQUEST", "The title is too long.");
  return chunks.map(({ text }) => ({ type: "text", text: { content: text } }));
}

function iconPayload(icon: string | null | undefined): PageIconRequest | null | undefined {
  if (!icon) return icon === undefined ? undefined : null;
  return /^https?:\/\//i.test(icon) ? { type: "external", external: { url: icon } } : { type: "emoji", emoji: icon };
}

function retryDelay(headers: unknown, retry: number): number {
  const header = headers instanceof Headers ? headers.get("Retry-After")
    : Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
  if (typeof header === "string") {
    const value = header.trim();
    if (/^\d+$/.test(value) && Number.isFinite(Number(value))) return Number(value) * 1000;
    const retryAt = Date.parse(value);
    if (Number.isFinite(retryAt)) return Math.max(0, retryAt - Date.now());
  }
  return 1000 * 2 ** retry;
}

async function paginate<T>(load: (cursor?: string) => Promise<{ results: T[]; has_more: boolean; next_cursor: string | null }>) {
  const results: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    const page = await load(cursor);
    results.push(...page.results);
    if (!page.has_more) return results;
    if (!page.next_cursor || seen.has(page.next_cursor)) {
      throw new StoreError("NOTION_UPSTREAM_ERROR", "Notion returned an invalid pagination cursor.");
    }
    cursor = page.next_cursor;
    seen.add(cursor);
  }
}

async function runInPairs<T>(items: T[], run: (item: T) => Promise<unknown>): Promise<void> {
  for (let index = 0; index < items.length; index += 2) {
    const results = await Promise.allSettled(items.slice(index, index + 2).map(run));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }
}

function blockPayloads<T>(blocks: EditableBlock[], convert: (block: EditableBlock) => T): T[] {
  try {
    return blocks.map(convert);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      throw new StoreError("INVALID_REQUEST", error.message);
    }
    throw error;
  }
}

const createBlock = (block: EditableBlock) => editableBlockToNotionCreatePayload(block) as BlockObjectRequest;

export class NotionStore implements WorkspaceStore {
  private readonly notion: Client;

  constructor(token: string, private readonly inboxPageId?: string) {
    this.notion = new Client({
      auth: token,
      notionVersion: "2026-03-11",
      fetch: (url, init) => globalThis.fetch(url, init),
      retry: false,
      logger: () => {},
    });
  }

  private async request<T>(call: () => Promise<T>): Promise<T> {
    for (let retry = 0; ; retry++) {
      try {
        return await call();
      } catch (error) {
        const { status, code, headers } = (error ?? {}) as { status?: number; code?: string; headers?: unknown };
        if (status === 429 && retry < 3) {
          const delay = retryDelay(headers, retry);
          if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay));
          continue;
        }
        if (status === 404 || code === "object_not_found") throw new StoreError("NOT_FOUND", "The requested Notion item was not found.");
        if (code === "notionhq_client_invalid_path_parameter" || (status === 400 && code === "validation_error")) {
          throw new StoreError("INVALID_REQUEST", "Notion rejected the supplied data.");
        }
        throw new StoreError("NOTION_UPSTREAM_ERROR", "The Notion request failed.");
      }
    }
  }

  private async listPages(query?: string): Promise<PageMetadata[]> {
    const pages = await paginate((start_cursor) => this.request(() => this.notion.search({
      filter: { value: "page", property: "object" }, page_size: 100,
      ...(query ? { query } : {}), ...(start_cursor ? { start_cursor } : {}),
    })));
    return pages.filter(isActivePage).map(metadata);
  }

  async getTree() {
    return buildTree(await this.listPages(), this.inboxPageId);
  }

  async search(query: string, limit = 20) {
    const pages = await this.listPages();
    const matches = query ? await this.listPages(query) : pages.slice().sort(newestFirst);
    const tree = buildTree(query ? [...pages, ...matches] : pages, this.inboxPageId);
    return { query, results: [...new Set(matches.map(({ id }) => id))].slice(0, limit).map((id) => searchResult(tree.flatIndex[id])) };
  }

  private async retrievePage(pageId: string): Promise<PageObjectResponse> {
    const page = await this.request(() => this.notion.pages.retrieve({ page_id: pageId }));
    if (!isActivePage(page)) throw new StoreError("NOT_FOUND", "The requested page was not found.");
    return page;
  }

  private async pageLocation(page: PageObjectResponse): Promise<Pick<TreeFlatEntry, "parentId" | "sectionId" | "pathTitles">> {
    const parents = [metadata(page)];
    const seen = new Set([page.id]);
    let current = page;
    while (current.parent.type === "page_id" || current.parent.type === "block_id") {
      const parent = current.parent;
      const parentId = parent.type === "page_id" ? parent.page_id : parent.block_id;
      if (seen.has(parentId)) break;
      try {
        current = await this.retrievePage(parentId);
      } catch (error) {
        if (error instanceof StoreError && error.code === "NOT_FOUND") break;
        throw error;
      }
      seen.add(current.id);
      seen.add(parentId);
      parents.push(metadata(current));
    }
    return {
      parentId: parents[1]?.id ?? null,
      sectionId: parents.at(-1)!.id,
      pathTitles: parents.reverse().map(({ title }) => title),
    };
  }

  private async listBlocks(pageId: string) {
    const blocks = await paginate((start_cursor) => this.request(() => this.notion.blocks.children.list({
      block_id: pageId, page_size: 100, ...(start_cursor ? { start_cursor } : {}),
    })));
    return notionBlocksToCanonical(blocks.filter((block) => !("in_trash" in block && block.in_trash)));
  }

  async getPage(pageId: string) {
    const page = await this.retrievePage(pageId);
    const [blocks, location] = await Promise.all([this.listBlocks(page.id), this.pageLocation(page)]);
    return pageDetail(metadata(page), blocks, location);
  }

  async createPage(input: CreatePageRequest) {
    const explicitParent = input.parentId?.trim();
    let parentId = explicitParent || (await this.getTree()).inboxPageId;
    if (!parentId) throw new StoreError("NOT_FOUND", "No parent page is available for capture.");
    if (explicitParent) {
      try {
        parentId = (await this.retrievePage(explicitParent)).id;
      } catch (error) {
        if (error instanceof StoreError && (error.code === "INVALID_REQUEST" || error.code === "NOT_FOUND")) {
          throw new StoreError("NOT_FOUND", "The parent page was not found.");
        }
        throw error;
      }
    }
    const children = blockPayloads(markdownToEditableBlocks(input.markdown ?? ""), createBlock);
    const title = titleItems(normalizedTitle(input.title));
    const created = await this.request(() => this.notion.pages.create({
      parent: { page_id: parentId }, properties: { title: { type: "title", title } },
      icon: iconPayload(input.icon), children: children.slice(0, 100),
    }));
    for (let index = 100; index < children.length; index += 100) {
      await this.request(() => this.notion.blocks.children.append({
        block_id: created.id, position: { type: "end" }, children: children.slice(index, index + 100),
      }));
    }
    return this.getPage(created.id);
  }

  async patchPage(pageId: string, input: PatchPageRequest) {
    const live = await this.retrievePage(pageId);
    checkConflict(live.last_edited_time, input);
    const blocks = await this.listBlocks(live.id);
    const plan = planPagePatch(blocks, input);
    const updates = plan.ops.flatMap((op) => op.op === "update" ? [op] : []);
    const deletes = plan.ops.flatMap((op) => op.op === "delete" ? [op] : []);
    const updatePayloads = blockPayloads(updates.map(({ block }) => block), editableBlockToNotionUpdatePayload);
    const inserts = plan.ops.flatMap((op, index) => op.op === "insert"
      ? [{ op, index, children: blockPayloads(op.blocks, createBlock) }] : []);
    let apiCalls = 0;
    const write = <T>(call: () => Promise<T>) => this.request(() => {
      apiCalls++;
      return call();
    });

    const title = input.title === undefined ? undefined : normalizedTitle(input.title);
    if (title !== undefined && title !== metadata(live).title) {
      const titleItemsUpdate = titleItems(title);
      const property = titleProperty(live)?.[0] ?? "title";
      await write(() => this.notion.pages.update({ page_id: live.id, properties: { [property]: { type: "title", title: titleItemsUpdate } } }));
    }
    await runInPairs(updatePayloads.map((payload, index) => ({ ...payload, block_id: updates[index].blockId })),
      (payload) => write(() => this.notion.blocks.update(payload as UpdateBlockParameters)));

    const inserted = new Map<number, string>();
    for (const { op, index, children } of inserts) {
      const position = insertPosition(op, inserted, blocks.length > 0 || inserted.size > 0);
      const result = await write(() => this.notion.blocks.children.append({ block_id: live.id, position, children }));
      const last = result.results.at(-1)?.id;
      if (!last || result.results.length !== children.length) {
        throw new StoreError("NOTION_UPSTREAM_ERROR", "Notion did not confirm all inserted blocks.");
      }
      inserted.set(index, last);
    }
    await runInPairs(deletes, ({ blockId }) => write(() => this.notion.blocks.delete({ block_id: blockId })));

    const page = await this.getPage(live.id);
    return { page, stats: { ...plan.stats, apiCalls } };
  }

  async deletePage(pageId: string) {
    await this.request(() => this.notion.pages.update({ page_id: pageId, in_trash: true }));
    return { ok: true, id: pageId, archived: true, inTrash: true } as const;
  }

  async getBlockImage(blockId: string) {
    const block = await this.request(() => this.notion.blocks.retrieve({ block_id: blockId }));
    if (!("type" in block) || block.type !== "image" || block.in_trash) {
      throw new StoreError("NOT_FOUND", "The requested image was not found.");
    }
    const image = block.image;
    if (image.type === "file") return { blockId: block.id, url: image.file.url, expiresAt: image.file.expiry_time, sourceType: "file" } as const;
    if (image.type === "external") return { blockId: block.id, url: image.external.url, expiresAt: null, sourceType: "external" } as const;
    throw new StoreError("NOT_FOUND", "The requested image was not found.");
  }
}
