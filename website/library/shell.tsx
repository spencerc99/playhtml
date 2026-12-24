// ABOUTME: Pieces every library page shares: header, prototype strip, code blocks, live tags and playhtml setup.
// ABOUTME: Uses the homepage's header and page styles so the library reads as part of playhtml.fun.

import "../homepage.scss";
import "../pages.scss";
import "./library.scss";
import {
  createElement,
  type ReactNode,
  useEffect,
  useMemo,
  useState,
} from "react";
import { playhtml } from "playhtml";
import { getLocalPreviewInitOptions } from "../components/home/localPreview";
import { defineEntry, type LibraryEntry } from "./catalog";
import type { AttributeValues } from "./snippets";

// Every library page joins one room, so the lamp on the shelf is the same lamp
// on its own page, in the docs and in the shop.
export const LibraryRoom = "component-library-prototype";

export function startPlayhtml(): void {
  const { cursorRoom, ...localPreview } = getLocalPreviewInitOptions();
  void playhtml.init({
    room: LibraryRoom,
    ...localPreview,
    cursors: { enabled: true, room: cursorRoom ?? "page" },
  });
}

// Keeps ?playhtmlHost on localhost links, so a local check stays local.
export function libraryLink(path: string, params: Record<string, string> = {}) {
  const search = new URLSearchParams(params);
  const host = new URLSearchParams(location.search).get("playhtmlHost");
  if (host) search.set("playhtmlHost", host);
  const query = search.toString();
  return `/library/${path}${query ? `?${query}` : ""}`;
}

export const componentLink = (tag: string) =>
  libraryLink("component/", { c: tag });

type PageName = "components" | "component" | "make" | "guide" | "shop";

const Tour: Array<[PageName, string, string]> = [
  ["components", "", "the shelf"],
  ["component", "component/", "one component"],
  ["make", "make/", "make and publish"],
  ["guide", "guide/", "in the docs"],
  ["shop", "shop/", "the lamp shop"],
];

export function Page({
  name,
  children,
  bare = false,
}: {
  name: PageName;
  children: ReactNode;
  bare?: boolean;
}) {
  return (
    <>
      <div className="lib-strip">
        <p>
          <b>Prototype.</b> Syncing, the box and the publish checks are real.
          Makers other than playhtml, publishing and payment are pretend.
        </p>
        <nav aria-label="Prototype pages">
          {Tour.map(([page, path, label]) => (
            <a
              key={page}
              href={
                page === "component"
                  ? componentLink("play-lamp")
                  : libraryLink(path)
              }
              aria-current={page === name ? "page" : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
      </div>
      {bare ? null : (
        <header className="ph-header">
          <a
            className="ph-header__wordmark"
            href="/"
            aria-label="playhtml home"
          >
            playhtml
          </a>
          <nav className="ph-header__nav" aria-label="Site">
            <a
              href="/docs/"
              aria-current={name === "guide" ? "page" : undefined}
            >
              docs
            </a>
            <a
              href={libraryLink("")}
              aria-current={
                name !== "guide" && name !== "shop" ? "page" : undefined
              }
            >
              components
            </a>
            <a href="/gallery/">gallery</a>
            <a href="/events/">events</a>
          </nav>
          <span className="ph-header__spacer" />
          <a
            className="ph-header__support"
            href="https://github.com/sponsors/spencerc99"
          >
            support
          </a>
        </header>
      )}
      <main id="main" className={bare ? undefined : "ph-page__main"}>
        {children}
      </main>
    </>
  );
}

/** A live component from the library, defined the first time it's shown. */
export function Live({
  entry,
  id = entry.tag,
  values = {},
}: {
  entry: LibraryEntry;
  id?: string;
  values?: AttributeValues;
}) {
  useMemo(() => defineEntry(entry), [entry]);
  return createElement(entry.tag, { id, ...values });
}

const TokenPattern =
  /(\/\/[^\n]*|<!--[\s\S]*?-->)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(<\/?[a-z][\w-]*)|\b(import|export|default|const|let|return|from|if|else|for|of|new|function|delete)\b/g;

export function highlight(code: string): ReactNode[] {
  const pieces: ReactNode[] = [];
  let last = 0;
  for (const match of code.matchAll(TokenPattern)) {
    if (match.index > last) pieces.push(code.slice(last, match.index));
    const kind = match[1] ? "c" : match[2] ? "s" : match[3] ? "t" : "a";
    pieces.push(
      <span key={match.index} className={kind}>
        {match[0]}
      </span>,
    );
    last = match.index + match[0].length;
  }
  pieces.push(code.slice(last));
  return pieces;
}

export function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="ph-code__copy"
      onClick={async () => {
        await navigator.clipboard?.writeText(text);
        setCopied(true);
      }}
    >
      {copied ? "copied" : "copy"}
    </button>
  );
}

export function Code({
  code,
  children,
  tall = false,
}: {
  code: string;
  /** Sits in the bar above the code, such as tabs. */
  children?: ReactNode;
  tall?: boolean;
}) {
  return (
    <div className={`ph-code lib-code${tall ? " lib-code--tall" : ""}`}>
      <div className="ph-code__head">
        {children}
        <span className="ph-code__spacer" />
        <CopyButton text={code} />
      </div>
      <pre tabIndex={0}>{highlight(code)}</pre>
    </div>
  );
}

export function Segments<Option extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<readonly [Option, string]>;
  value: Option;
  onChange: (option: Option) => void;
}) {
  return (
    <div
      className="ph-gallery__views lib-segments"
      role="group"
      aria-label={label}
    >
      {options.map(([option, text]) => (
        <button
          type="button"
          key={option}
          aria-pressed={value === option}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}
