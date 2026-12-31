// ABOUTME: A ref that keeps an element's `inert` attribute in step with a condition.
// ABOUTME: For components the website also renders: its React 18 drops a boolean `inert` prop, unlike the extension's 19.

/** `ref={inertWhen(hidden)}`: the element is inert exactly while `on` is true. */
export function inertWhen(on: boolean): (element: HTMLElement | null) => void {
  return (element) => {
    element?.toggleAttribute("inert", on);
  };
}
