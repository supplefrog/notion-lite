import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { swipeDirection, useSwipe } from "../lib/swipe";
import { Icon } from "./Icons";

export interface ModalPresence {
  open: boolean;
  onExited: () => void;
}

export function Modal({ title, close, open, onExited, children, className = "" }: ModalPresence & {
  title: string; close: () => void; children: ReactNode; className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const origin = useRef({ top: 0, height: 1 });
  const titleId = useId();
  const swipe = useSwipe<HTMLElement>({
    axis: "y",
    canStart: (event) => open && !className.includes("lightbox") && window.matchMedia("(max-width: 899.98px)").matches &&
      !(event.target instanceof Element && event.target.closest("button")),
    canDrag: (delta) => delta > 0,
    start: () => {
      const element = dialog.current!;
      origin.current = { top: new DOMMatrixReadOnly(getComputedStyle(element).transform).m42, height: element.offsetHeight };
      element.dataset.dragging = "true";
    },
    move: (delta) => {
      const element = dialog.current!;
      const displacement = Math.max(0, origin.current.top + delta);
      element.style.setProperty("--sheet-offset", `${displacement}px`);
      element.style.setProperty("--sheet-dim", String(Math.max(0, 1 - displacement / origin.current.height)));
    },
    end: (distance, velocity, cancelled) => {
      const element = dialog.current!;
      delete element.dataset.dragging;
      element.style.removeProperty("--sheet-offset");
      element.style.removeProperty("--sheet-dim");
      if (!cancelled && swipeDirection(distance, velocity) > 0) close();
    },
  });

  useLayoutEffect(() => {
    const element = dialog.current!;
    const previous = document.activeElement;
    element.showModal();
    element.querySelector<HTMLElement>("[data-initial-focus]")?.focus({ preventScroll: true });
    return () => {
      element.close();
      if (previous instanceof HTMLElement && previous.isConnected &&
        (document.activeElement === document.body || document.activeElement === element)) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    if (open) return;
    const element = dialog.current!;
    let current = true;
    const transitions = element.getAnimations().filter((animation) => animation.playState !== "finished");
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (!current) return;
      element.close();
      onExited();
    });
    return () => { current = false; };
  }, [open, onExited]);

  return <dialog ref={dialog} className={`dialog ${className}`} aria-labelledby={titleId} data-closing={!open}
    onCancel={(event) => { event.preventDefault(); if (open) close(); }}
    onClick={(event) => { if (open && event.target === event.currentTarget) close(); }}>
    <div className="dialog-inner" inert={!open}>
      <header className="dialog-header" {...swipe}>
        <span className="sheet-grabber" aria-hidden="true" />
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" aria-label="Close" onClick={close}><Icon name="close" /></button>
      </header>
      {children}
    </div>
  </dialog>;
}
