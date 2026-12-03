import { MockStore } from "../../server/mock-store";
import { StoreError } from "../../server/store";
import type {
  AuthStatusResponse, BlockImageResponse, CreatePageRequest, HealthResponse,
  LoginResponse, LogoutResponse, PageDetailResponse, PatchPageRequest,
} from "../../shared/types";
import { ApiError } from "./api";
import { clearSyncLog, createdPageDiff, logMutation, type MutationResult, type SyncLogEvent } from "./sync-log";

export { getSyncLogs as getDemoLogs, subscribeSyncLog as subscribeDemoLog } from "./sync-log";

const authStatus = { authenticated: true, mode: "mock", configured: true } satisfies AuthStatusResponse;
const statusByCode: Partial<Record<StoreError["code"], number>> = {
  INVALID_REQUEST: 400, NOT_FOUND: 404, CONFLICT: 409,
};
let store = new MockStore();

export function resetDemoStore() {
  store = new MockStore();
  clearSyncLog();
}

async function run<T>(action: (source: MockStore) => T | Promise<T>, signal?: AbortSignal): Promise<T> {
  const source = store;
  await new Promise<void>((resolve) => setTimeout(resolve, 60));
  signal?.throwIfAborted();
  if (source !== store) throw new DOMException("The demo workspace was reset.", "AbortError");
  try {
    return await action(source);
  } catch (error) {
    if (error instanceof StoreError) {
      throw new ApiError(statusByCode[error.code] ?? 500, {
        code: error.code, error: error.message, currentLastEditedTime: error.currentLastEditedTime,
      });
    }
    throw error;
  }
}

async function inlineImage(source: MockStore, blockId: string, url: string) {
  const asset = /^\/api\/blocks\/[^/]+\/image\?(.+)$/.exec(url);
  if (!asset || new URLSearchParams(asset[1]).get("asset") !== "1") return url;
  // The renderer can supply the fresh bytes immediately, including for the expired fixture.
  const response = source.renderMockImageAsset(blockId, false);
  if (!response?.ok) throw new StoreError("NOT_FOUND", "The requested image was not found.");
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(await response.text());
}

async function inlinePage(source: MockStore, page: PageDetailResponse) {
  const blocks = await Promise.all(page.blocks.map(async (block) => {
    if (block.kind !== "editable" || block.image?.sourceType !== "file" || !block.id) return block;
    const url = await inlineImage(source, block.id, block.image.url);
    return url === block.image.url ? block : { ...block, image: { ...block.image, url, expiryTime: null } };
  }));
  return { ...page, blocks };
}

function log<T>(kind: SyncLogEvent["kind"], fallback: Pick<SyncLogEvent, "pageId" | "title">,
  action: (source: MockStore) => Promise<MutationResult<T>>,
) {
  const source = store;
  return logMutation(kind, fallback, () => run(action), () => source === store);
}

export const demoApi = {
  health: () => run<HealthResponse>(() => ({
    ok: true, service: "notion-lite", version: "1.0.0", mode: "mock", timestamp: new Date().toISOString(),
  })),
  authStatus: () => run<AuthStatusResponse>(() => ({ ...authStatus })),
  login: () => run<LoginResponse>(() => ({ ...authStatus, expiresAt: new Date(Date.now() + 3_600_000).toISOString() })),
  logout: () => run<LogoutResponse>(() => ({ authenticated: false })),
  tree: () => run((source) => source.getTree()),
  search: (query: string, limit: number, signal?: AbortSignal) => run((source) => source.search(
    query.trim(), Number.isFinite(limit) ? Math.min(50, Math.max(1, Math.trunc(limit))) : 20,
  ), signal),
  page: (id: string) => run(async (source) => inlinePage(source, await source.getPage(id))),
  createPage: (input: CreatePageRequest) => log("create_page", { pageId: "", title: input.title }, async (source) => {
    const page = await source.createPage(input);
    return { data: await inlinePage(source, page), pageId: page.id, title: page.title, diff: createdPageDiff(page) };
  }),
  patchPage: (id: string, input: PatchPageRequest) => log("patch_page", { pageId: id, title: input.title }, async (source) => {
    const { page, stats, diff } = await source.patchPage(id, input, true);
    return { data: { page: await inlinePage(source, page), stats, diff }, pageId: id, title: page.title, diff };
  }),
  deletePage: (id: string) => log("delete_page", { pageId: id }, async (source) => {
    const { title } = await source.getPage(id);
    return { data: await source.deletePage(id), pageId: id, title };
  }),
  blockImage: (id: string) => run<BlockImageResponse>(async (source) => {
    const image = await source.getBlockImage(id);
    const url = image.sourceType === "file" ? await inlineImage(source, id, image.url) : image.url;
    return url === image.url ? image : { ...image, url, expiresAt: null };
  }),
};
