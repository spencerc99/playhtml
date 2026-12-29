// ABOUTME: Writes the code people copy to put library components on their own site.
// ABOUTME: One script tag covers everything; boxed components are named in it with a pinned version.

import type { LibraryEntry } from "./catalog";

export const ReviewedScript = "https://cdn.jsdelivr.net/npm/playhtml/init.js";
export const LibraryScript = "https://playhtml.fun/play.js";

export type AttributeValues = Record<string, string | number>;

const escapeAttribute = (value: string | number) =>
  String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;");

export function changedAttributes(
  entry: LibraryEntry,
  values: AttributeValues,
): AttributeValues {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([name, value]) =>
        String(entry.attributes[name]?.default) !== String(value),
    ),
  );
}

export function tagLine(
  entry: LibraryEntry,
  values: AttributeValues = {},
  { sameOne = false, react = false } = {},
): string {
  const attributes = [
    `id="${sameOne ? entry.tag : entry.name.replaceAll(" ", "-")}"`,
    ...Object.entries(changedAttributes(entry, values)).map(
      ([name, value]) => `${name}="${escapeAttribute(value)}"`,
    ),
    ...(sameOne
      ? [`data-source="playhtml.fun/components/${entry.tag}#${entry.tag}"`]
      : []),
  ];
  const open =
    attributes.join(" ").length > 58
      ? `<${entry.tag}\n  ${attributes.join("\n  ")}\n`
      : `<${entry.tag} ${attributes.join(" ")}`;
  return react
    ? `${open}${open.endsWith("\n") ? "" : " "}/>`
    : `${open}></${entry.tag}>`;
}

export function scriptLine(chosen: LibraryEntry[]): string {
  const boxed = chosen.filter((entry) => !entry.reviewed);
  if (boxed.length === 0) {
    return `<script type="module" src="${ReviewedScript}"></script>`;
  }
  const names = boxed.map((entry) => `${entry.tag}@1`).join(",");
  return `<script type="module" src="${LibraryScript}?with=${names}"></script>`;
}

export function htmlSnippet(
  chosen: LibraryEntry[],
  values: AttributeValues = {},
  options: { sameOne?: boolean } = {},
): string {
  return [
    ...chosen.map((entry) => tagLine(entry, values, options)),
    "",
    scriptLine(chosen),
  ].join("\n");
}

export function reactSnippet(
  entry: LibraryEntry,
  values: AttributeValues,
  options: { sameOne?: boolean } = {},
): string {
  const line = tagLine(entry, values, { ...options, react: true })
    .split("\n")
    .map((text) => `      ${text}`)
    .join("\n");
  const setup = entry.reviewed ? "" : ` with={["${entry.tag}@1"]}`;
  return `import { PlayProvider } from "@playhtml/react";

export function Page() {
  return (
    <PlayProvider${setup}>
${line}
    </PlayProvider>
  );
}`;
}

export function embedSnippet(
  entry: LibraryEntry,
  values: AttributeValues,
): string {
  const params = new URLSearchParams(
    Object.entries(changedAttributes(entry, values)).map(([name, value]) => [
      name,
      String(value),
    ]),
  );
  params.set("room", "my-page");
  return `<iframe
  src="https://playhtml.fun/embed/${entry.tag}?${params}"
  title="${entry.name}"
  style="border: 0; width: 100%; height: 260px"
></iframe>`;
}
