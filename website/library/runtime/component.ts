// ABOUTME: The authoring format for library components: one file, one `component({...})` call.
// ABOUTME: Also reads attributes and scopes styles, shared by the in-page and boxed runners.

import type { ElementInitializer } from "@playhtml/common";

export { html, svg, nothing } from "lit-html";

export type AttributeSpec =
  | {
      type: "number";
      default: number;
      min?: number;
      max?: number;
      about?: string;
    }
  | { type: "text"; default: string; about?: string }
  | { type: "choice"; default: string; options: string[]; about?: string };

export interface ComponentDefinition extends Pick<
  ElementInitializer,
  "defaultLocalData"
> {
  /** The tag people write. The first word is the maker's handle. */
  tag: string;
  about: string;
  attributes?: Record<string, AttributeSpec>;
  defaultData?: Record<string, unknown>;
  defaultPresence?: unknown;
  /** Re-render on this interval (ms), for things that burn down or grow. */
  every?: number;
  /** Runs once per visit. The place for a visit counter's one write. */
  onVisit?: (context: {
    setData: (mutate: (draft: any) => void) => void;
  }) => void;
  /** Plays sound. Shown on the component's page. */
  sound?: boolean;
  /** CSS for the tag. `&` is the tag itself. */
  styles?: string;
  view: (context: any) => unknown;
}

export function component(
  definition: ComponentDefinition,
): ComponentDefinition {
  return definition;
}

export function readAttributes(
  specs: Record<string, AttributeSpec> | undefined,
  read: (name: string) => string | null,
): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  for (const [name, spec] of Object.entries(specs ?? {})) {
    const raw = read(name);
    if (raw === null) {
      values[name] = spec.default;
    } else if (spec.type === "number") {
      const parsed = Number.parseFloat(raw);
      values[name] = Number.isFinite(parsed)
        ? Math.min(
            spec.max ?? Infinity,
            Math.max(spec.min ?? -Infinity, parsed),
          )
        : spec.default;
    } else if (spec.type === "choice") {
      values[name] = spec.options.includes(raw) ? raw : spec.default;
    } else {
      values[name] = raw;
    }
  }
  return values;
}

// `@keyframes` can't be nested inside a rule, so they are lifted out before
// the rest is nested under the component's own selector.
export function scopeStyles(selector: string, styles: string): string {
  const keyframes: string[] = [];
  let rest = "";
  let index = 0;
  while (index < styles.length) {
    const start = styles.indexOf("@keyframes", index);
    if (start === -1) {
      rest += styles.slice(index);
      break;
    }
    rest += styles.slice(index, start);
    let depth = 0;
    let end = styles.indexOf("{", start);
    if (end === -1) break;
    for (; end < styles.length; end += 1) {
      if (styles[end] === "{") depth += 1;
      if (styles[end] === "}" && --depth === 0) break;
    }
    keyframes.push(styles.slice(start, end + 1));
    index = end + 1;
  }
  return `${selector} {\n${rest}\n}\n${keyframes.join("\n")}`;
}
