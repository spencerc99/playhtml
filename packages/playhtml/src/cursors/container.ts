// ABOUTME: Resolves the CursorContainer option to an HTMLElement or null.
// ABOUTME: Called fresh each time — never caches — so stale refs don't occur.
import type { CursorContainer } from "../index";

export function resolveCursorContainer(
  container: CursorContainer | undefined,
): HTMLElement | null {
  if (container === undefined) return document.body;
  if (typeof container === "string") {
    return document.querySelector(container) as HTMLElement | null;
  }
  if (typeof container === "function") {
    return container();
  }
  return container;
}

const ANCHORING_PROPERTIES = [
  "transform",
  "translate",
  "rotate",
  "scale",
  "perspective",
  "filter",
  "backdropFilter",
] as const;

/** Whether `position: fixed` descendants are placed relative to this element. */
function anchorsFixedChildren(style: CSSStyleDeclaration): boolean {
  return (
    ANCHORING_PROPERTIES.some(
      (property) => style[property] && style[property] !== "none",
    ) ||
    /transform|translate|rotate|scale|perspective|filter/.test(
      style.willChange ?? "",
    ) ||
    /paint|layout|strict|content/.test(style.contain ?? "")
  );
}

/**
 * The element that cursors appended to `container` are positioned against, or
 * null when that is the page or the viewport. A plain wrapper (static, no
 * transform) anchors nothing itself, but something around it may.
 */
export function findCursorAnchor(
  container: HTMLElement,
  coordinateMode: "relative" | "absolute",
): HTMLElement | null {
  let nearest: HTMLElement | null = null;
  let element: HTMLElement | null = container;
  while (element && element !== document.body) {
    const style = getComputedStyle(element);
    const positioned = !!style.position && style.position !== "static";
    const anchorsFixed = anchorsFixedChildren(style);
    if (positioned || anchorsFixed) nearest ??= element;
    // Relative mode draws with position: fixed, which a positioned ancestor
    // doesn't hold. Once anything does, cursors switch to position: absolute
    // and land on the nearest of the two kinds.
    if (
      nearest &&
      (anchorsFixed || element === container || coordinateMode === "absolute")
    ) {
      return nearest;
    }
    element = element.parentElement;
  }
  return null;
}

/**
 * The scale, rotation and skew that `element` is drawn with, including what
 * the elements around it add.
 */
export function getDrawnTransform(element: HTMLElement): {
  a: number;
  b: number;
  c: number;
  d: number;
} {
  let total = { a: 1, b: 0, c: 0, d: 1 };
  let current: HTMLElement | null = element;
  while (current && current !== document.body) {
    const { transform } = getComputedStyle(current);
    if (transform && transform !== "none") {
      const m = new DOMMatrixReadOnly(transform);
      total = {
        a: m.a * total.a + m.c * total.b,
        b: m.b * total.a + m.d * total.b,
        c: m.a * total.c + m.c * total.d,
        d: m.b * total.c + m.d * total.d,
      };
    }
    current = current.parentElement;
  }
  return total;
}
