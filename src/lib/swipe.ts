import { useRef, type PointerEvent } from "react";

interface Point { position: number; time: number }

export function useSwipe<T extends HTMLElement>({ axis, canStart, canDrag, start, move, end }: {
  axis: "x" | "y";
  canStart: (event: PointerEvent<T>) => boolean;
  canDrag: (delta: number) => boolean;
  start: () => void;
  move: (delta: number) => void;
  end: (delta: number, velocity: number, cancelled: boolean) => void;
}) {
  const swipe = useRef<{ id: number; origin: number; cross: number; active: boolean; points: Point[] }>(null);
  const position = (event: PointerEvent<T>) => axis === "x" ? event.clientX : event.clientY;
  const cross = (event: PointerEvent<T>) => axis === "x" ? event.clientY : event.clientX;

  function finish(event: PointerEvent<T>, cancelled: boolean) {
    const gesture = swipe.current;
    if (!gesture) return;
    swipe.current = null;
    if (!gesture.active) return;
    const current = position(event);
    const first = gesture.points.find((point) => event.timeStamp - point.time <= 105);
    const velocity = first ? (current - first.position) / Math.max(16, event.timeStamp - first.time) : 0;
    end(current - gesture.origin, velocity, cancelled);
  }

  return {
    onPointerDownCapture(event: PointerEvent<T>) {
      if (event.pointerType === "mouse") return;
      if (swipe.current && event.pointerId !== swipe.current.id) {
        finish(event, true);
        return;
      }
      if (!event.isPrimary || !canStart(event)) return;
      const origin = position(event);
      swipe.current = {
        id: event.pointerId, origin, cross: cross(event), active: false,
        points: [{ position: origin, time: event.timeStamp }],
      };
    },
    onPointerMove(event: PointerEvent<T>) {
      const gesture = swipe.current;
      if (!gesture || gesture.id !== event.pointerId) return;
      const current = position(event);
      const delta = current - gesture.origin;
      if (!gesture.active) {
        const across = Math.abs(cross(event) - gesture.cross);
        if (Math.max(Math.abs(delta), across) < 7) return;
        if (across >= Math.abs(delta) || !canDrag(delta)) {
          swipe.current = null;
          return;
        }
        gesture.active = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        start();
      }
      gesture.points = gesture.points.filter((point) => event.timeStamp - point.time <= 105);
      gesture.points.push({ position: current, time: event.timeStamp });
      move(delta);
    },
    onPointerUp(event: PointerEvent<T>) {
      if (swipe.current?.id === event.pointerId) finish(event, false);
    },
    onPointerCancel(event: PointerEvent<T>) {
      if (swipe.current?.id === event.pointerId) finish(event, true);
    },
    onLostPointerCapture(event: PointerEvent<T>) {
      if (event.target === event.currentTarget && swipe.current?.id === event.pointerId) finish(event, true);
    },
  };
}

export function swipeDirection(distance: number, velocity: number) {
  if (Math.abs(velocity) >= .45 && Math.abs(distance) >= 10) return Math.sign(velocity);
  return Math.abs(distance) >= 64 ? Math.sign(distance) : 0;
}
