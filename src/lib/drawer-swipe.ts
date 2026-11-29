import { useRef } from "react";
import { swipeDirection, useSwipe } from "./swipe";

export function useDrawerSwipe({ enabled, open, reading, onOpen, onClose }: {
  enabled: boolean; open: boolean; reading: boolean; onOpen: () => void; onClose: () => void;
}) {
  const drag = useRef<{ shell: HTMLDivElement; drawer: HTMLElement; width: number; origin: number }>(null);
  const progress = (drawer: HTMLElement, width: number) =>
    Math.max(0, Math.min(1, 1 + new DOMMatrixReadOnly(getComputedStyle(drawer).transform).m41 / width));

  return useSwipe<HTMLDivElement>({
    axis: "x",
    canStart(event) {
      if (!enabled || (!open && (!reading || event.clientX < 24)) || !(event.target instanceof Element)) return false;
      const area = open ? ".sidebar, .drawer-scrim" : ".workspace-main";
      if (!event.target.closest(area)) return false;
      const code = event.target.closest("pre");
      if (code && code.scrollWidth > code.clientWidth) return false;
      const drawer = event.currentTarget.querySelector<HTMLElement>(".sidebar");
      if (!drawer?.offsetWidth) return false;
      const width = drawer.offsetWidth;
      drag.current = { shell: event.currentTarget, drawer, width, origin: progress(drawer, width) };
      return true;
    },
    canDrag(delta) {
      const origin = drag.current!.origin;
      return (delta > 0 && origin < 1) || (delta < 0 && origin > 0);
    },
    start() {
      const { shell, drawer, width } = drag.current!;
      drag.current!.origin = progress(drawer, width);
      shell.dataset.drawerDragging = "true";
    },
    move(delta) {
      const { shell, width, origin } = drag.current!;
      shell.style.setProperty("--drawer-progress", String(Math.max(0, Math.min(1, origin + delta / width))));
    },
    end(distance, velocity, cancelled) {
      const { shell } = drag.current!;
      drag.current = null;
      delete shell.dataset.drawerDragging;
      shell.style.removeProperty("--drawer-progress");
      if (cancelled) return;
      const direction = swipeDirection(distance, velocity);
      if (direction > 0 && !open) onOpen();
      if (direction < 0 && open) onClose();
    },
  });
}
