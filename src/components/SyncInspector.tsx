import { useState, useSyncExternalStore } from "react";
import type { BlockDiffOperation } from "../../shared/types";
import type { WorkspaceSnapshot, WorkspaceSync } from "../lib/sync";
import { getSyncLogs, subscribeSyncLog } from "../lib/sync-log";
import { Modal, type ModalPresence } from "./Modal";

const mutationLabels = {
  create_page: "Created note",
  patch_page: "Saved note",
  delete_page: "Archived note",
};

function Operation({ operation }: { operation: BlockDiffOperation }) {
  switch (operation.op) {
    case "keep": return <li><code>keep</code> {operation.count} unchanged</li>;
    case "preserve": return <li><code>preserve</code> {operation.blockType} · {operation.blockId}</li>;
    case "create": return <li><code>{operation.step}. create</code> {operation.blockTypes.join(", ")} · {operation.position}</li>;
    case "update":
    case "delete": return <li><code>{operation.step}. {operation.op}</code> {operation.blockId}</li>;
  }
}

export function SyncInspector({ workspace, state, demo, close, onReset, ...presence }: ModalPresence & {
  workspace: WorkspaceSync;
  state: WorkspaceSnapshot;
  demo: boolean;
  close: () => void;
  onReset: () => Promise<void>;
}) {
  const logs = useSyncExternalStore(subscribeSyncLog, getSyncLogs);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetDone, setResetDone] = useState(false);

  async function reset() {
    setResetting(true);
    setResetError("");
    setResetDone(false);
    try {
      await onReset();
      setResetDone(true);
    } catch {
      setResetError("Couldn’t clear offline storage. Close other demo tabs and retry.");
    } finally {
      setResetting(false);
    }
  }

  return <Modal title="Sync inspector" className="inspector-dialog" close={() => { if (!resetting) close(); }} {...presence}>
    <div className="inspector-connection">
      <label className="inspector-toggle">
        <input type="checkbox" role="switch" checked={state.simulatedOffline} disabled={resetting}
          onChange={(event) => { void workspace.setSimulatedOffline(event.currentTarget.checked); }} />
        Simulate offline
      </label>
      <span className="inspector-status" role="status">
        <span className="sync-dot" data-tone={state.online ? "ok" : "pending"} />
        {state.online ? "Online" : "Offline"}
      </span>
    </div>
    <section className="inspector-section" aria-labelledby="inspector-queue">
      <header>
        <h3 id="inspector-queue">Mutation queue</h3>
        <span role="status">{state.queued} queued · {state.cachedPageCount} cached</span>
      </header>
      {state.queue.length === 0 ? <p>No pending mutations.</p> : <ul className="inspector-list">
        {state.queue.map(({ queueId, kind, pageId, title, status, error }) => <li key={queueId}>
          <div className="inspector-row"><strong>{title || pageId}</strong><span>{status}</span></div>
          <code>{kind} · {pageId}</code>
          {error && <p className="error">{error}</p>}
        </li>)}
      </ul>}
    </section>
    <section className="inspector-section" aria-labelledby="inspector-diffs">
      <header><h3 id="inspector-diffs">Block diffs</h3><span role="status">{logs.length} recent</span></header>
      {logs.length === 0 ? <p>Save a note while online to see its block diff.</p> : <ul className="inspector-list">
        {logs.map(({ id, kind, pageId, title, timestamp, durationMs, error, counts, operations }) => <li key={id}>
          <details>
            <summary>
              <span className="inspector-row"><strong>{title || pageId || "Untitled"}</strong><span>{durationMs} ms</span></span>
              <span className="inspector-meta">{error ? "Sync failed" : mutationLabels[kind]} · <time dateTime={timestamp}>
                {new Date(timestamp).toLocaleTimeString()}
              </time></span>
              {!error && <span className="inspector-counts">{Object.entries(counts).map(([op, count]) =>
                <span key={op} data-active={count > 0}>{op} {count}</span>,
              )}</span>}
            </summary>
            {pageId && <code>{pageId}</code>}
            {error && <p className="error">{error}</p>}
            {!error && (operations.length > 0 ? <ul className="inspector-ops">
              {operations.map((operation, index) => <Operation key={index} operation={operation} />)}
            </ul> : <p>{kind === "delete_page" ? "Archived the page in one write." : "No block changes."}</p>)}
          </details>
        </li>)}
      </ul>}
    </section>
    {demo && <footer className="inspector-section inspector-reset">
      <button className="button" type="button" disabled={resetting} onClick={() => { void reset(); }}>
        {resetting ? "Resetting…" : "Reset Demo Workspace"}
      </button>
      {resetDone && <p role="status">Demo workspace reset.</p>}
      {resetError && <p className="error" role="alert">{resetError}</p>}
    </footer>}
  </Modal>;
}
