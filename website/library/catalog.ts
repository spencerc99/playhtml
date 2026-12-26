// ABOUTME: The library's shelf: every component's file, maker and how it runs.
// ABOUTME: Also keeps the drafts someone publishes in this prototype, which stay in their browser.

import type { AttributeSpec, ComponentDefinition } from "./runtime/component";
import { defineTag } from "./runtime/tags";

export const Kinds = [
  "light",
  "people",
  "words",
  "making together",
  "games",
  "sound",
] as const;
export type Kind = (typeof Kinds)[number];

export interface LibraryEntry {
  tag: string;
  name: string;
  maker: string;
  /** Reviewed components run in the page. The rest run in a box. */
  reviewed: boolean;
  kinds: Kind[];
  /** Takes two columns on the shelf. */
  wide?: boolean;
  source: string;
  about: string;
  attributes: Record<string, AttributeSpec>;
  definition?: ComponentDefinition;
  sound: boolean;
  /** Shows words that visitors typed. */
  visitorWords: boolean;
  remixOf?: string;
  isDraft?: boolean;
}

export interface Draft {
  tag: string;
  about: string;
  source: string;
  attributes: Record<string, AttributeSpec>;
  sound: boolean;
  visitorWords: boolean;
  remixOf?: string;
}

// Only the reviewed files are ever imported and run by the page itself.
const reviewedModules = import.meta.glob<ComponentDefinition>(
  "./components/play-*.js",
  { eager: true, import: "default" },
);
const sources = import.meta.glob<string>("./components/*.js", {
  eager: true,
  query: "?raw",
  import: "default",
});

const sourceOf = (tag: string) => sources[`./components/${tag}.js`];

const reviewed: Array<[tag: string, kinds: Kind[], wide?: boolean]> = [
  ["play-lamp", ["light"]],
  ["play-plant", ["making together"]],
  ["play-candle", ["light"]],
  ["play-fridge", ["words", "making together"], true],
  ["play-online-count", ["people"]],
  ["play-guestbook", ["words", "people"], true],
  ["play-wheel", ["games"]],
  ["play-last-note", ["words"]],
  ["play-goal", ["games", "people"], true],
  ["play-reaction", ["people"]],
  ["play-view-count", ["people"]],
];

// Sample makers, to show how the shelf reads with other people's work on it.
const boxed: Array<
  Pick<LibraryEntry, "tag" | "kinds" | "wide" | "about" | "attributes"> & {
    sound?: boolean;
  }
> = [
  {
    tag: "wren-wind-chimes",
    kinds: ["sound"],
    about: "Brush a chime and everyone on the page hears it.",
    sound: true,
    attributes: {
      tubes: { type: "number", default: 6, min: 3, max: 8 },
      metal: {
        type: "choice",
        default: "brass",
        options: ["brass", "copper", "steel"],
      },
    },
  },
  {
    tag: "otto-campfire",
    kinds: ["people", "light"],
    wide: true,
    about: "A fire that grows with every person who is here.",
    attributes: { seats: { type: "number", default: 8, min: 3, max: 14 } },
  },
  {
    tag: "moss-wishing-well",
    kinds: ["making together"],
    about: "Toss in a coin in your color. The wish itself is never saved.",
    attributes: {
      water: { type: "text", default: "#6f9fd8", about: "color of the water" },
    },
  },
  {
    tag: "pico-pixel-patch",
    kinds: ["making together"],
    about: "A small quilt of squares. Press one to dye it your color.",
    attributes: { size: { type: "number", default: 10, min: 4, max: 16 } },
  },
  {
    tag: "juno-mood-ring",
    kinds: ["people"],
    wide: true,
    about:
      "Everyone adds how they feel, and the ring blends the latest twelve.",
    attributes: { question: { type: "text", default: "how are you?" } },
  },
];

const nameOf = (tag: string) => tag.split("-").slice(1).join(" ");
const showsWords = (source: string) =>
  /<(input|textarea)\b/.test(source) || source.includes("contenteditable");

export const entries: LibraryEntry[] = [
  ...reviewed.map(([tag, kinds, wide]) => {
    const definition = reviewedModules[`./components/${tag}.js`];
    return {
      tag,
      name: nameOf(tag),
      maker: "playhtml",
      reviewed: true,
      kinds,
      wide,
      source: sourceOf(tag),
      definition,
      about: definition.about,
      attributes: definition.attributes ?? {},
      sound: Boolean(definition.sound),
      visitorWords: showsWords(sourceOf(tag)),
    };
  }),
  ...boxed.map((entry) => ({
    ...entry,
    name: nameOf(entry.tag),
    maker: entry.tag.split("-")[0],
    reviewed: false,
    source: sourceOf(entry.tag),
    sound: Boolean(entry.sound),
    visitorWords: showsWords(sourceOf(entry.tag)),
  })),
];

const DraftsKey = "playhtml-library-drafts";

// The stage pages swap out localStorage to give each window its own identity,
// so they hand the real drafts over on `window`.
function readDrafts(): Draft[] {
  try {
    const raw =
      (window as any).__libraryDrafts ?? localStorage.getItem(DraftsKey);
    const parsed = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function publishDraft(draft: Draft): void {
  const others = readDrafts().filter(({ tag }) => tag !== draft.tag);
  localStorage.setItem(
    DraftsKey,
    JSON.stringify([draft, ...others].slice(0, 12)),
  );
}

export function draftEntries(): LibraryEntry[] {
  return readDrafts().map((draft) => ({
    ...draft,
    name: nameOf(draft.tag),
    maker: draft.tag.split("-")[0],
    reviewed: false,
    kinds: [],
    isDraft: true,
  }));
}

export function findEntry(tag: string | null): LibraryEntry | undefined {
  return [...entries, ...draftEntries()].find((entry) => entry.tag === tag);
}

export function defineEntry(entry: LibraryEntry): void {
  defineTag(
    entry.definition
      ? { tag: entry.tag, boxed: false, definition: entry.definition }
      : { tag: entry.tag, boxed: true, source: entry.source },
  );
}
