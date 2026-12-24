// ABOUTME: Drag, wheel and pinch to move around a canvas larger than the screen.
// ABOUTME: Keeps the view in a ref, so moving never re-renders the page.

import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { Rect } from "@movement/ink/inkTiles";

const MAX_ZOOM = 12;
/** The whole canvas can be shrunk to this share of the screen. */
const MIN_FIT = 0.6;

export function usePanZoom(
  targetRef: RefObject<HTMLElement | null>,
  world: { width: number; height: number },
) {
  const viewRef = useRef<Rect | null>(null);

  /** The view that shows the whole canvas. */
  const wholeView = useCallback((): Rect => {
    const aspect = window.innerWidth / window.innerHeight;
    const w = Math.max(world.width, world.height * aspect);
    const h = w / aspect;
    return { x: (world.width - w) / 2, y: (world.height - h) / 2, w, h };
  }, [world.width, world.height]);

  const reset = useCallback(() => {
    viewRef.current = wholeView();
  }, [wholeView]);

  /** Zooms about a point on screen. */
  const zoomAt = useCallback(
    (clientX: number, clientY: number, factor: number) => {
      const view = (viewRef.current ??= wholeView());
      const w = Math.min(
        wholeView().w / MIN_FIT,
        Math.max(window.innerWidth / MAX_ZOOM, view.w / factor),
      );
      const h = (w * window.innerHeight) / window.innerWidth;
      const atX = clientX / window.innerWidth;
      const atY = clientY / window.innerHeight;
      viewRef.current = {
        x: view.x + atX * (view.w - w),
        y: view.y + atY * (view.h - h),
        w,
        h,
      };
    },
    [wholeView],
  );

  useEffect(reset, [reset]);

  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    const pointers = new Map<number, { x: number; y: number }>();

    const pan = (dx: number, dy: number) => {
      const view = (viewRef.current ??= wholeView());
      const scale = view.w / window.innerWidth;
      viewRef.current = {
        ...view,
        x: view.x - dx * scale,
        y: view.y - dy * scale,
      };
    };
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return {
        distance: Math.hypot(a.x - b.x, a.y - b.y),
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      };
    };

    const onDown = (event: PointerEvent) => {
      target.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    };
    const onMove = (event: PointerEvent) => {
      const from = pointers.get(event.pointerId);
      if (!from) return;
      const to = { x: event.clientX, y: event.clientY };
      if (pointers.size === 2) {
        const before = spread();
        pointers.set(event.pointerId, to);
        const after = spread();
        pan(after.x - before.x, after.y - before.y);
        zoomAt(after.x, after.y, after.distance / Math.max(1, before.distance));
        return;
      }
      pointers.set(event.pointerId, to);
      if (pointers.size === 1) pan(to.x - from.x, to.y - from.y);
    };
    const onUp = (event: PointerEvent) => pointers.delete(event.pointerId);
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      // Trackpad pinches arrive as wheel events with ctrl held.
      if (event.ctrlKey || event.metaKey) {
        zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.01));
      } else {
        pan(-event.deltaX, -event.deltaY);
      }
    };

    target.addEventListener("pointerdown", onDown);
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
    target.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", reset);
    return () => {
      target.removeEventListener("pointerdown", onDown);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      target.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", reset);
    };
  }, [targetRef, wholeView, zoomAt, reset]);

  return { viewRef, reset };
}
