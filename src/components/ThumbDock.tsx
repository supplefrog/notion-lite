import type { RefObject } from "react";
import { Icon } from "./Icons";

export function ThumbDock({ hidden, editing, canEdit, canCapture, editRef, search, edit, capture }: {
  hidden: boolean; editing: boolean; canEdit: boolean; canCapture: boolean; editRef: RefObject<HTMLButtonElement | null>;
  search: () => void; edit: () => void; capture: () => void;
}) {
  return <div className="thumb-dock" role="group" aria-label="Note shortcuts"
    data-hidden={hidden} data-editing={editing} inert={hidden || editing} aria-hidden={hidden || editing || undefined}>
    <button type="button" className="icon-button" aria-label="Search notes" title="Search notes" onClick={search}>
      <Icon name="search" />
    </button>
    <button type="button" className="icon-button dock-edit" ref={editRef} aria-label="Edit note" title="Edit note"
      disabled={!canEdit} onClick={edit}>
      <Icon name="edit" /><Icon name="check" />
    </button>
    <span className="dock-divider" aria-hidden="true" />
    <button type="button" className="icon-button dock-capture" aria-label="Quick Capture" title="Quick Capture"
      disabled={!canCapture} onClick={capture}><Icon name="plus" /></button>
  </div>;
}
