// ABOUTME: What a mind is asked and what it may answer.
// ABOUTME: Scripts and language models fill the same shape, so a crowd can mix them.

import type { Persona } from "./personas.ts";

export type Deed =
  | "read"
  | "link"
  | "back"
  | "search"
  | "visit"
  | "say"
  | "near"
  | "follow"
  | "stop"
  | "wave"
  | "leave";

export interface Decision {
  /** What went through their head. Never shown to other people. */
  thought: string;
  do: Deed;
  /** A page for `link` and `search`, a name for `visit`, `near`, `follow` and `wave`. */
  target: string;
  /** What they type for `say`. */
  say: string;
}

export interface Neighbor {
  name: string;
  /** Pixels between the two cursors on the page. */
  distance: number;
  /** "still", "moving", or who they are following. */
  doing: string;
  /** 0-1, from time spent together, waves and words. */
  closeness: number;
  followsMe: boolean;
}

export interface Line {
  name: string;
  text: string;
  /** Seconds ago. */
  ago: number;
}

/** Why the mind was woken. */
export type Cue =
  | "arrived"
  | "finished a paragraph"
  | "someone spoke"
  | "someone came close"
  | "someone waved at me"
  | "someone started following me";

export interface Situation {
  persona: Persona;
  cue: Cue;
  page: {
    slug: string;
    title: string;
    secondsHere: number;
    paragraphsRead: number;
  };
  /** The paragraph in front of them. */
  reading: string;
  links: string[];
  searchable: string[];
  canGoBack: string | null;
  /** Titles of other pages they have been to, latest last. */
  visited: string[];
  people: Neighbor[];
  /** People on other pages, which the extension lets you jump to. */
  elsewhere: Array<{ name: string; page: string }>;
  chat: Line[];
  following: string | null;
  /** What happened to them, oldest first. */
  memory: string[];
}

export interface Mind {
  readonly label: string;
  decide(situation: Situation): Decision | Promise<Decision>;
}

export const READ_ON: Decision = {
  thought: "",
  do: "read",
  target: "",
  say: "",
};
