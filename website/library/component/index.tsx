// ABOUTME: One component's page: two visitors side by side, its settings, and code to paste anywhere.
// ABOUTME: Also shows its source and what it is allowed to do.

import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { findEntry, type LibraryEntry } from "../catalog";
import { Code, componentLink, libraryLink, Page, Segments } from "../shell";
import {
  type AttributeValues,
  embedSnippet,
  htmlSnippet,
  reactSnippet,
} from "../snippets";
import type { AttributeSpec } from "../runtime/component";

function Window({
  label,
  entry,
  values,
}: {
  label: string;
  entry: LibraryEntry;
  values: AttributeValues;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(values);
  latest.current = values;
  const send = () =>
    frame.current?.contentWindow?.postMessage(
      { libraryAttributes: latest.current },
      location.origin,
    );
  useEffect(send, [values]);
  const src = useMemo(
    () => libraryLink("stage/", { c: entry.tag }),
    [entry.tag],
  );
  return (
    <figure className="lib-window">
      <figcaption>
        <i />
        <i />
        <i />
        {label}
      </figcaption>
      <iframe
        ref={frame}
        src={src}
        title={label}
        allow="autoplay"
        onLoad={send}
      />
    </figure>
  );
}

function Knob({
  name,
  spec,
  value,
  onChange,
}: {
  name: string;
  spec: AttributeSpec;
  value: string | number;
  onChange: (value: string | number) => void;
}) {
  const label = (
    <span>
      {name.replaceAll("-", " ")}
      {spec.about ? <i> {spec.about}</i> : null}
    </span>
  );
  if (spec.type === "choice") {
    return (
      <label>
        {label}
        <select
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          {spec.options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </label>
    );
  }
  const isColor = spec.type === "text" && /^#[0-9a-f]{6}$/i.test(spec.default);
  return (
    <label>
      {label}
      <input
        type={isColor ? "color" : spec.type}
        value={value}
        {...(spec.type === "number"
          ? { min: spec.min, max: spec.max, step: "any" }
          : {})}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

function Facts({ entry }: { entry: LibraryEntry }) {
  const size = (new Blob([entry.source]).size / 1024).toFixed(1);
  const facts: Array<[string, string]> = [
    [
      "runs",
      entry.reviewed
        ? "in your page, reviewed by Spencer"
        : "in a box, until it's reviewed",
    ],
    ["can reach the internet", "no"],
    [
      "shows words visitors type",
      entry.visitorWords ? "yes, so check on it" : "no",
    ],
    ["makes sound", entry.sound ? "yes" : "no"],
    ["size", `${size} KB`],
    ["version", "1"],
    ["license", "MIT"],
  ];
  return (
    <dl className="lib-facts">
      {facts.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

type Place = "html" | "react" | "embed";

function ComponentPage({ entry }: { entry: LibraryEntry }) {
  const defaults = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(entry.attributes).map(([name, spec]) => [
          name,
          spec.default,
        ]),
      ),
    [entry],
  );
  const [values, setValues] = useState<AttributeValues>(defaults);
  const [place, setPlace] = useState<Place>("html");
  const [whose, setWhose] = useState<"own" | "same">("own");
  const sameOne = whose === "same";
  const code = {
    html: () => htmlSnippet([entry], values, { sameOne }),
    react: () => reactSnippet(entry, values, { sameOne }),
    embed: () => embedSnippet(entry, values),
  }[place]();
  const hasKnobs = Object.keys(entry.attributes).length > 0;

  return (
    <Page name="component">
      <div className="lib-component">
        <a className="lib-back" href={libraryLink("")}>
          {"\u2190"} all components
        </a>
        <header className="lib-component__head">
          <div>
            <h1>{entry.name}</h1>
            <p>
              {entry.about} <span>by {entry.maker}</span>
            </p>
            {entry.remixOf ? (
              <p className="lib-lineage">
                remixed from{" "}
                <a href={componentLink(entry.remixOf)}>{entry.remixOf}</a>
              </p>
            ) : null}
          </div>
          <a
            className="ph-btn"
            href={libraryLink("make/", { from: entry.tag })}
          >
            {entry.isDraft ? "keep editing" : "remix it"}
          </a>
        </header>

        <div className="lib-windows">
          <Window label="one visitor" entry={entry} values={values} />
          <Window label="another visitor" entry={entry} values={values} />
        </div>

        <div className="lib-component__cols">
          <section>
            <h2>Put it on your site</h2>
            {hasKnobs ? (
              <div className="lib-knobs">
                {Object.entries(entry.attributes).map(([name, spec]) => (
                  <Knob
                    key={name}
                    name={name}
                    spec={spec}
                    value={values[name]}
                    onChange={(value) =>
                      setValues((current) => ({ ...current, [name]: value }))
                    }
                  />
                ))}
              </div>
            ) : null}
            {place === "embed" ? null : (
              <fieldset className="lib-whose">
                <legend className="ph-visually-hidden">Which one</legend>
                <label>
                  <input
                    type="radio"
                    checked={!sameOne}
                    onChange={() => setWhose("own")}
                  />
                  <span>
                    <b>A new one</b> just for my page
                  </span>
                </label>
                <label>
                  <input
                    type="radio"
                    checked={sameOne}
                    onChange={() => setWhose("same")}
                  />
                  <span>
                    <b>This exact one</b> shared with every site that has it
                  </span>
                </label>
              </fieldset>
            )}
            <Code code={code}>
              <Segments
                label="Where it goes"
                value={place}
                onChange={setPlace}
                options={[
                  ["html", "HTML"],
                  ["react", "React"],
                  ["embed", "Embed"],
                ]}
              />
            </Code>
            {place === "embed" ? (
              <p className="lib-hint">
                For places that only take embeds, like Notion.
              </p>
            ) : null}
          </section>
          <section>
            <h2>What it can do</h2>
            <Facts entry={entry} />
            <a
              className="lib-report"
              href={`https://github.com/spencerc99/playhtml/issues/new?title=${encodeURIComponent(`Report: ${entry.tag}`)}`}
            >
              report a problem
            </a>
          </section>
        </div>

        <section>
          <h2>How it's made</h2>
          <Code code={entry.source} tall>
            <span>{entry.tag}.js</span>
          </Code>
        </section>
      </div>
    </Page>
  );
}

const entry = findEntry(new URLSearchParams(location.search).get("c"));
if (entry) document.title = `${entry.name} | playhtml components`;

createRoot(document.getElementById("root")!).render(
  entry ? (
    <ComponentPage entry={entry} />
  ) : (
    <Page name="component">
      <p className="lib-empty">
        No component has that name.{" "}
        <a href={libraryLink("")}>See all components</a>
      </p>
    </Page>
  ),
);
// This page doesn't join the room itself, so the two windows count two people.
