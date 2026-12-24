// ABOUTME: The component shelf: search, live components people can play with, and a tray of the ones they take.
// ABOUTME: Reviewed components come first; everyone else's run in a box.

import { type ReactNode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  draftEntries,
  entries,
  type Kind,
  Kinds,
  type LibraryEntry,
} from "./catalog";
import {
  Code,
  componentLink,
  libraryLink,
  Live,
  Page,
  startPlayhtml,
} from "./shell";
import { htmlSnippet } from "./snippets";

const TrayKey = "playhtml-library-tray";

function readTray(): string[] {
  try {
    return JSON.parse(localStorage.getItem(TrayKey) ?? "[]");
  } catch {
    return [];
  }
}

function matches(entry: LibraryEntry, query: string, kind: Kind | null) {
  if (kind && !entry.kinds.includes(kind)) return false;
  const text =
    `${entry.name} ${entry.maker} ${entry.about} ${entry.kinds.join(" ")}`.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

function Card({
  entry,
  taken,
  onTake,
}: {
  entry: LibraryEntry;
  taken: boolean;
  onTake: () => void;
}) {
  return (
    <article className={`lib-card${entry.wide ? " lib-card--wide" : ""}`}>
      <div className="lib-card__stage">
        <Live entry={entry} />
      </div>
      <div className="lib-card__text">
        <div>
          <h3>
            <a href={componentLink(entry.tag)}>{entry.name}</a>
          </h3>
          <span className="lib-card__by">by {entry.maker}</span>
        </div>
        <button
          type="button"
          className="lib-take"
          aria-pressed={taken}
          onClick={onTake}
        >
          {taken ? "taken" : "take"}
        </button>
      </div>
    </article>
  );
}

// The same three lamps that stand in the shop.
const ShopLamps = [
  { shade: "mushroom", glow: "#ffb38a" },
  { shade: "moon", glow: "#ffeeb0" },
  { shade: "tulip", glow: "#ffb3c1" },
];
const lampEntry = entries.find((entry) => entry.tag === "play-lamp")!;

function ShopTile() {
  return (
    <article className="lib-card lib-card--wide lib-shop-tile">
      <div>
        {ShopLamps.map((lamp) => (
          <Live
            key={lamp.shade}
            entry={lampEntry}
            id={`shop-${lamp.shade}`}
            values={lamp}
          />
        ))}
      </div>
      <a href={libraryLink("shop/")}>visit the lamp shop</a>
    </article>
  );
}

function Shelf({
  title,
  note,
  shown,
  tray,
  toggle,
  children,
}: {
  title: string;
  note: string;
  shown: LibraryEntry[];
  /** Tiles after the components. */
  children?: ReactNode;
  tray: string[];
  toggle: (tag: string) => void;
}) {
  if (shown.length === 0) return null;
  return (
    <section className="lib-shelf">
      <div className="lib-shelf__head">
        <h2>{title}</h2>
        <p>{note}</p>
      </div>
      <div className="lib-grid">
        {shown.map((entry) => (
          <Card
            key={entry.tag}
            entry={entry}
            taken={tray.includes(entry.tag)}
            onTake={() => toggle(entry.tag)}
          />
        ))}
        {children}
      </div>
    </section>
  );
}

function Tray({
  taken,
  toggle,
}: {
  taken: LibraryEntry[];
  toggle: (tag: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (taken.length === 0) return null;
  return (
    <aside className="lib-tray" aria-label="Taken components">
      {open ? (
        <div className="lib-tray__code">
          <p>Paste this where you want them on your page.</p>
          <Code code={htmlSnippet(taken)} />
        </div>
      ) : null}
      <div className="lib-tray__bar">
        <ul>
          {taken.map((entry) => (
            <li key={entry.tag}>
              {entry.name}
              <button
                type="button"
                aria-label={`put back ${entry.name}`}
                onClick={() => toggle(entry.tag)}
              >
                {"\u00d7"}
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className="ph-btn ph-btn--small ph-btn--primary"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "close" : "get the code"}
        </button>
      </div>
    </aside>
  );
}

function ShelfPage() {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind | null>(null);
  const [tray, setTray] = useState(readTray);
  const all = useMemo(() => [...draftEntries(), ...entries], []);
  const shown = all.filter((entry) => matches(entry, query, kind));

  useEffect(() => {
    localStorage.setItem(TrayKey, JSON.stringify(tray));
  }, [tray]);

  const toggle = (tag: string) =>
    setTray((current) =>
      current.includes(tag)
        ? current.filter((other) => other !== tag)
        : [...current, tag],
    );
  const shelf = { tray, toggle };

  return (
    <Page name="components">
      <section className="ph-page__hero">
        <div className="ph-page__title">
          <h1>Components</h1>
          <span className="ph-hand">go on, press things</span>
        </div>
        <p>
          Shared objects you can put on any website with one tag. The ones on
          this page are live, and everyone here is using the same ones.
        </p>
        <div className="ph-page__actions">
          <a className="ph-btn ph-btn--primary" href={libraryLink("make/")}>
            Make a component
          </a>
        </div>
      </section>

      <div className="lib-finder">
        <nav className="ph-gallery__views lib-segments" aria-label="Gallery">
          <a href="/gallery/">sites</a>
          <a href={libraryLink("")} aria-current="page">
            components
          </a>
        </nav>
        <input
          type="search"
          value={query}
          placeholder="search components"
          aria-label="search components"
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="lib-kinds" role="group" aria-label="Kind">
          {Kinds.map((option) => (
            <button
              type="button"
              key={option}
              aria-pressed={kind === option}
              onClick={() => setKind(kind === option ? null : option)}
            >
              {option}
            </button>
          ))}
        </div>
      </div>

      <Shelf
        title="Yours"
        note="Published in this browser only."
        shown={shown.filter((entry) => entry.isDraft)}
        {...shelf}
      />
      <Shelf
        title="Spencer's picks"
        note="Reviewed. They work on any page that has playhtml."
        shown={shown.filter((entry) => entry.reviewed)}
        {...shelf}
      >
        {!query && (!kind || kind === "light") ? <ShopTile /> : null}
      </Shelf>
      <Shelf
        title="From everyone"
        note="Not reviewed yet, so each one runs in a box that can't reach the rest of your page."
        shown={shown.filter((entry) => !entry.reviewed && !entry.isDraft)}
        {...shelf}
      >
        {!query && !kind ? (
          <a className="lib-add-tile" href={libraryLink("make/")}>
            + add yours
          </a>
        ) : null}
      </Shelf>
      {shown.length === 0 ? (
        <p className="lib-empty">
          Nothing here yet.{" "}
          <a href={libraryLink("make/")}>Make the first one</a>
        </p>
      ) : null}

      <Tray
        taken={tray
          .map((tag) => all.find((entry) => entry.tag === tag))
          .filter((entry): entry is LibraryEntry => Boolean(entry))}
        toggle={toggle}
      />
    </Page>
  );
}

createRoot(document.getElementById("root")!).render(<ShelfPage />);
startPlayhtml();
