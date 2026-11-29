import { useId, useState } from "react";
import type { TreeFlatEntry } from "../../shared/types";
import { Icon } from "./Icons";
import { Modal, type ModalPresence } from "./Modal";

export function PageActions({ page, close, onSubpage, onRename, onCopy, onArchive, ...presence }: ModalPresence & {
  page: TreeFlatEntry;
  close: () => void;
  onSubpage: () => void;
  onRename: () => void;
  onCopy: () => void;
  onArchive: () => void;
}) {
  const local = page.id.startsWith("local-");
  const notionId = page.id.replaceAll("-", "");
  const notionUrl = !local && /^[\da-f]{32}$/i.test(notionId) ? `https://www.notion.so/${notionId}` : null;
  return <Modal title="Page Actions" className="page-actions-dialog" close={close} {...presence}>
    <p className="action-page-title">{page.title}</p>
    <div className="page-actions-list">
      <button type="button" data-initial-focus onClick={onSubpage}><Icon name="plus" /> New subpage here</button>
      <button type="button" onClick={onRename}><Icon name="edit" /> Rename page</button>
      <button type="button" onClick={onCopy}><Icon name="copy" /> Copy Markdown</button>
      {notionUrl && <a href={notionUrl} target="_blank" rel="noopener noreferrer"><Icon name="external" /> Open in Notion</a>}
      <button type="button" className="danger" onClick={onArchive}><Icon name="archive" /> {local ? "Discard page" : "Archive page"}</button>
    </div>
  </Modal>;
}

export function RenamePage({ page, close, onRename, ...presence }: ModalPresence & {
  page: TreeFlatEntry; close: () => void; onRename: (title: string) => void;
}) {
  const id = useId();
  const [title, setTitle] = useState(page.title);
  const [error, setError] = useState("");
  return <Modal title="Rename page" close={close} {...presence}>
    <form className="capture-form" onSubmit={(event) => {
      event.preventDefault();
      try {
        onRename(title);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "Couldn’t rename this page.");
      }
    }}>
      <label htmlFor={id}>Page title</label>
      <input id={id} data-initial-focus required value={title}
        aria-describedby={error ? id + "-error" : undefined}
        onChange={(event) => { setTitle(event.target.value); setError(""); }} />
      {error && <p id={id + "-error"} className="error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button className="button" type="button" onClick={close}>Cancel</button>
        <button className="button primary" type="submit" disabled={!title.trim() || title.trim() === page.title}>Rename</button>
      </div>
    </form>
  </Modal>;
}
