// ABOUTME: Puts an InkCanvas inside a page element and keeps it sized to it.
// ABOUTME: Reports when the browser can't run one, so the owner can draw SVG instead.

import {
  useLayoutEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
} from "react";
import { InkCanvas, type InkStats, type StageColors } from "../ink/InkCanvas";
import { INK_FADE, type InkFade } from "../ink/inkFade";
import type { Point } from "../ink/inkGeometry";
import type { InkSpot, TrailAge } from "../ink/inkInspect";
import type { Rect } from "../ink/inkTiles";

/** What a page can ask of the canvas while it plays. */
export interface InkTrailsHandle {
  /** The trails as shown now, redrawn at any size on a transparent background. */
  snapshot(width: number, height: number): HTMLCanvasElement;
  stats(): InkStats;
  /** What is on the page and how old it is. Ages are against `now`. */
  survey(): { now: number; view: Rect; trails: TrailAge[] };
  /** The topmost ink within `slack` of a point, in the trails' space. */
  inkAt(at: Point, slack: number): InkSpot | null;
}

/** Props shared by the components that draw trails on the GPU. */
export interface InkProps {
  /** Set while the GPU canvas is drawing; null when SVG is. */
  handleRef?: MutableRefObject<InkTrailsHandle | null>;
  /** Shows this part of the trails' space instead of the default view. Read
   * every frame, so a page can pan and zoom without re-rendering. */
  getView?: () => Rect | null;
  /** How trails fade with age. INK_FADE by default. */
  fade?: InkFade;
  /** Colors trails by how far they have faded, for tuning. */
  stageColors?: StageColors | null;
  /** Use WebGL even without a GPU, for tests and screenshots. */
  allowSoftware?: boolean;
}

interface UseInkCanvasOptions {
  hostRef: RefObject<HTMLElement | null>;
  allowSoftware: boolean;
  handleRef: InkProps["handleRef"];
  fade: InkProps["fade"];
  stageColors: InkProps["stageColors"];
  /** Called with each new canvas, before anything is drawn on it. */
  onReady: (ink: InkCanvas) => void;
  onUnavailable: () => void;
  /** Called when the element changes size, with the scale from old to new. */
  onResize?: (ink: InkCanvas, scaleX: number, scaleY: number) => void;
}

export interface InkCanvasRefs {
  inkRef: MutableRefObject<InkCanvas | null>;
  /** The part of the trails' space on screen, set by whoever renders. */
  viewRef: MutableRefObject<Rect>;
}

const pictures = new WeakMap<Element, (scale: number) => HTMLCanvasElement>();

/**
 * Puts a plain picture in place of every trail canvas inside `root`, for tools
 * that copy the page: a WebGL canvas reads as blank outside its own frame.
 * `scale` is picture pixels per page pixel. Returns what undoes it.
 */
export function freezeInk(root: Element, scale: number): () => void {
  const frozen = [
    ...root.querySelectorAll<HTMLCanvasElement>("canvas"),
  ].flatMap((canvas) => {
    const picture = pictures.get(canvas)?.(scale);
    if (!picture) return [];
    picture.style.cssText = canvas.style.cssText;
    canvas.after(picture);
    canvas.style.display = "none";
    return [{ canvas, picture }];
  });
  return () => {
    for (const { canvas, picture } of frozen) {
      picture.remove();
      canvas.style.display = "";
    }
  };
}

export function useInkCanvas(options: UseInkCanvasOptions): InkCanvasRefs {
  const { hostRef, allowSoftware } = options;
  const latest = useRef(options);
  latest.current = options;
  const inkRef = useRef<InkCanvas | null>(null);
  const viewRef = useRef<Rect>({ x: 0, y: 0, w: 1, h: 1 });

  useLayoutEffect(() => {
    const host = hostRef.current!;
    // Made here rather than in JSX: a canvas whose context was given up can't
    // get a new one, and React may run this effect twice on one element.
    const canvas = document.createElement("canvas");
    canvas.className = "trails-ink";
    canvas.style.cssText =
      "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
    host.appendChild(canvas);
    const ink = InkCanvas.create(canvas, {
      allowSoftware,
      onFailure: () => latest.current.onUnavailable(),
    });
    if (!ink) {
      canvas.remove();
      latest.current.onUnavailable();
      return;
    }
    inkRef.current = ink;
    pictures.set(canvas, (scale) =>
      ink.snapshot(
        viewRef.current,
        host.clientWidth * scale,
        host.clientHeight * scale,
      ),
    );
    ink.setFade(latest.current.fade ?? INK_FADE);
    ink.setStageColors(latest.current.stageColors ?? null);
    latest.current.onReady(ink);
    const { handleRef } = latest.current;
    if (handleRef) {
      handleRef.current = {
        snapshot: (width, height) =>
          ink.snapshot(viewRef.current, width, height),
        stats: () => ink.stats,
        survey: () => ({
          now: ink.inkTime,
          view: viewRef.current,
          trails: ink.survey(),
        }),
        inkAt: (at, slack) => ink.inkAt(at, slack),
      };
    }

    let width = 0;
    let height = 0;
    const resize = () => {
      const { clientWidth, clientHeight } = host;
      ink.resize(clientWidth, clientHeight, window.devicePixelRatio || 1);
      if (clientWidth === 0 || clientHeight === 0) return;
      if (width > 0 && (width !== clientWidth || height !== clientHeight)) {
        latest.current.onResize?.(
          ink,
          clientWidth / width,
          clientHeight / height,
        );
      }
      width = clientWidth;
      height = clientHeight;
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    // Browser zoom and moving to another display change only the pixel ratio.
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      if (handleRef) handleRef.current = null;
      inkRef.current = null;
      ink.dispose();
      canvas.remove();
    };
  }, [allowSoftware, hostRef]);

  const { fade = INK_FADE, stageColors = null } = options;
  useLayoutEffect(() => {
    inkRef.current?.setFade(fade);
  }, [fade]);
  useLayoutEffect(() => {
    inkRef.current?.setStageColors(stageColors);
  }, [stageColors]);

  return { inkRef, viewRef };
}
