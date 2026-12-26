// ABOUTME: A docs page where the demo is a library component instead of code written for the docs.
// ABOUTME: Shows how readers get from a guide to the component, its code and a remix.

import { useState } from "react";
import { createRoot } from "react-dom/client";
import { entries, type LibraryEntry } from "../catalog";
import {
  Code,
  componentLink,
  libraryLink,
  Live,
  Page,
  Segments,
  startPlayhtml,
} from "../shell";
import { reactSnippet, htmlSnippet } from "../snippets";

const Sidebar: Array<[string, Array<[string, boolean?]>]> = [
  ["START", [["Getting started"], ["Core concepts"]]],
  [
    "BUILDING BLOCKS",
    [
      ["Built-in elements", true],
      ["Custom elements"],
      ["Publishing a component"],
      ["People and presence"],
      ["Events"],
      ["Page-level data"],
      ["Shared elements"],
    ],
  ],
  ["ADVANCED", [["Data best practices"], ["Loading state"], ["Cursors"]]],
];

const component = (tag: string) =>
  entries.find((entry) => entry.tag === tag) as LibraryEntry;

function Demo({ entry }: { entry: LibraryEntry }) {
  return (
    <figure className="lib-demo">
      <figcaption>
        DEMO {"\u2014"} {entry.name}
      </figcaption>
      <Live entry={entry} />
      <nav aria-label={`${entry.name} links`}>
        <a href={componentLink(entry.tag)}>Open {"\u2192"}</a>
        <a href={libraryLink("make/", { from: entry.tag })}>Remix {"\u2192"}</a>
      </nav>
    </figure>
  );
}

const ToggleCode = `<img
  id="porch-light"
  src="/lamp.png"
  can-toggle
/>

<style>
  #porch-light.clicked {
    filter: brightness(1.2) drop-shadow(0 0 40px #ffd873);
  }
</style>`;

function GuidePage() {
  const [framework, setFramework] = useState<"html" | "react">("html");
  const lamp = component("play-lamp");
  return (
    <Page name="guide">
      <div className="lib-docs">
        <nav className="lib-docs__side" aria-label="Docs">
          <a className="lib-docs__top" href={libraryLink("")}>
            Components
          </a>
          {Sidebar.map(([group, pages]) => (
            <div key={group}>
              <b>{group}</b>
              {pages.map(([title, current]) => (
                <span key={title} aria-current={current ? "page" : undefined}>
                  {title}
                </span>
              ))}
            </div>
          ))}
        </nav>
        <article>
          <h1>can-toggle</h1>
          <p>
            <code>can-toggle</code> gives an element an on and off state that
            everyone shares. Click it, and it switches for everyone on the page.
            It stays that way after a reload.
          </p>
          <Demo entry={lamp} />
          <h2>Use it on your own element</h2>
          <p>
            Add the attribute and an <code>id</code>. While it's on, the element
            has the <code>clicked</code> class, so you can style it with CSS.
          </p>
          <Code code={ToggleCode} />
          <h2>Or use the ready-made lamp</h2>
          <p>
            The demo above is a component from the library. Add its tag to get
            the same lamp, with settings you can change.
          </p>
          <Code
            code={
              framework === "html"
                ? htmlSnippet([lamp], { shade: "mushroom" })
                : reactSnippet(lamp, { shade: "mushroom" })
            }
          >
            <Segments
              label="Framework"
              value={framework}
              onChange={setFramework}
              options={[
                ["html", "Vanilla HTML"],
                ["react", "React"],
              ]}
            />
          </Code>
          <h2>Components built this way</h2>
          <div className="lib-docs__more">
            {["play-candle", "play-reaction"].map((tag) => (
              <Demo key={tag} entry={component(tag)} />
            ))}
          </div>
        </article>
      </div>
    </Page>
  );
}

createRoot(document.getElementById("root")!).render(<GuidePage />);
startPlayhtml();
