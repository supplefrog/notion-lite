import { useId, useState, type FormEvent } from "react";
import type { CreatePageRequest, TreeResponse } from "../../shared/types";
import { Modal, type ModalPresence } from "./Modal";

export function QuickCaptureModal({ tree, close, onCreate, ...presence }: ModalPresence & {
  tree: TreeResponse; close: () => void; onCreate: (input: CreatePageRequest) => void;
}) {
  const id = useId();
  const [title, setTitle] = useState("");
  const [markdown, setMarkdown] = useState("");
  const [parentId, setParentId] = useState(tree.inboxPageId);
  const [error, setError] = useState("");
  const parents = Object.values(tree.flatIndex);

  function submit(event: FormEvent) {
    event.preventDefault();
    try {
      onCreate({ parentId, title, markdown });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create the note.");
    }
  }

  return <Modal title="Quick Capture" close={close} {...presence}>
    <form className="capture-form" onSubmit={submit}>
      <label htmlFor={id + "-title"}>Title</label>
      <input id={id + "-title"} data-initial-focus placeholder="Untitled" value={title} onChange={(event) => setTitle(event.target.value)} />
      <label htmlFor={id + "-body"}>Note <span className="muted">(optional)</span></label>
      <textarea id={id + "-body"} rows={4} value={markdown} onChange={(event) => setMarkdown(event.target.value)} />
      <label htmlFor={id + "-parent"}>Save to</label>
      <select id={id + "-parent"} value={parentId} onChange={(event) => setParentId(event.target.value)}>
        {parents.map((parent) => <option key={parent.id} value={parent.id}>{parent.pathTitles.join(" / ")}</option>)}
      </select>
      {error && <p role="alert" className="error">{error}</p>}
      <div className="dialog-actions">
        <button className="button" type="button" onClick={close}>Cancel</button>
        <button className="button primary" type="submit" disabled={!parentId}>Create note</button>
      </div>
    </form>
  </Modal>;
}
