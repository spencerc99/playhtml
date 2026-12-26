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
  const containerStyle = getComputedStyle(container);
  if (
    containerStyle.position !== "static" ||
    anchorsFixedChildren(containerStyle)
  ) {
    return container;
  }
  let ancestor = container.parentElement;
  while (ancestor && ancestor !== document.body) {
    const style = getComputedStyle(ancestor);
    // Relative mode draws with position: fixed, which only needs this check.
    if (anchorsFixedChildren(style)) return ancestor;
    if (
      coordinateMode === "absolute" &&
      style.position &&
      style.position !== "static"
    ) {
      return ancestor;
    }
    ancestor = ancestor.parentElement;
  }
  return null;
}
