// ABOUTME: Write or remix a component, watch it as two visitors, and publish it when the checks pass.
// ABOUTME: Everything runs in the same box unreviewed components use. Publishing stays in this browser.

import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { findEntry, publishDraft } from "../catalog";
import {
  componentLink,
  highlight,
  libraryLink,
  Page,
  startPlayhtml,
} from "../shell";
import type { BoxManifest } from "../runtime/box";
import { starters, type StarterName } from "./starters";
import { type Check, runChecks, Tryout } from "./tryout";

const from = findEntry(new URLSearchParams(location.search).get("from"));

function openingSource(): string {
  if (!from) return starters.counter.source;
  if (from.isDraft) return from.source;
  const name = from.tag.split("-").slice(1).join("-");
  return from.source.replaceAll(from.tag, `you-${name}`);
}

function Editor({
  source,
  onChange,
}: {
  source: string;
  onChange: (source: string) => void;
}) {
  return (
    <div className="lib-editor">
      <pre aria-hidden="true">{highlight(`${source}\n`)}</pre>
      <textarea
        value={source}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        aria-label="component code"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Tab" || event.shiftKey) return;
          event.preventDefault();
          const field = event.currentTarget;
          field.setRangeText(
            "  ",
            field.selectionStart,
            field.selectionEnd,
            "end",
          );
          onChange(field.value);
        }}
      />
    </div>
  );
}

function CheckMark({ state }: { state: Check["state"] }) {
  return (
    <svg viewBox="0 0 20 20" aria-label={state} className={`is-${state}`}>
      <circle cx="10" cy="10" r="8.5" />
      {state === "passed" ? <path d="M6 10.5 L9 13.5 L14.5 7" /> : null}
      {state === "failed" ? <path d="M7 7 L13 13 M13 7 L7 13" /> : null}
    </svg>
  );
}

function MakePage() {
  const [source, setSource] = useState(openingSource);
  const [checks, setChecks] = useState<Check[]>([]);
  const [manifest, setManifest] = useState<BoxManifest | null>(null);
  const [problem, setProblem] = useState("");
  const [paused, setPaused] = useState(false);
  const [touched, setTouched] = useState(false);
  const windows = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const backstage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    let tryout: Tryout | null = null;
    setChecks((current) =>
      current.map((check) => ({
        ...check,
        state: "waiting",
        detail: undefined,
      })),
    );
    // Waits for a pause in typing, then starts both visitors over.
    const timer = window.setTimeout(async () => {
      setProblem("");
      setPaused(false);
      setTouched(false);
      setManifest(null);
      tryout = new Tryout(
        windows.map((slot) => slot.current!),
        source,
        {
          onError: setProblem,
          onPaused: () => setPaused(true),
          onSaved: () => setTouched(true),
        },
      );
      const result = await runChecks(
        backstage.current!,
        source,
        setChecks,
        abort.signal,
      );
      if (!abort.signal.aborted) setManifest(result.manifest);
    }, 500);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
      tryout?.remove();
    };
  }, [source]);

  const ready =
    checks.length > 0 &&
    checks.every(({ state }) => state === "passed" || state === "yours");
  // The maker's own change in the windows settles what the checks couldn't.
  const shownChecks = checks.map((check) =>
    check.state === "yours" && touched
      ? { ...check, state: "passed" as const, detail: undefined }
      : check,
  );

  const publish = () => {
    if (!ready || !manifest) return;
    publishDraft({
      tag: manifest.tag,
      about: String(manifest.about ?? ""),
      source,
      attributes: manifest.attributes,
      sound: manifest.sound,
      visitorWords: /<(input|textarea)\b/.test(source),
      remixOf: from?.isDraft ? from.remixOf : from?.tag,
    });
    location.href = componentLink(manifest.tag);
  };

  return (
    <Page name="make">
      <div className="lib-make">
        <header>
          <h1>
            {from && !from.isDraft ? `Remix ${from.name}` : "Make a component"}
          </h1>
          <label className="lib-starters">
            start from
            <select
              defaultValue={from ? "" : "counter"}
              onChange={(event) =>
                setSource(starters[event.target.value as StarterName].source)
              }
            >
              {from ? (
                <option value="" disabled>
                  {from.name}
                </option>
              ) : null}
              {Object.entries(starters).map(([name, { label }]) => (
                <option key={name} value={name}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </header>
        <div className="lib-make__cols">
          <Editor source={source} onChange={setSource} />
          <div className="lib-make__side">
            <div className="lib-windows lib-windows--small">
              {["you", "someone else"].map((label, index) => (
                <figure key={label} className="lib-window">
                  <figcaption>
                    <i />
                    <i />
                    <i />
                    {label}
                  </figcaption>
                  <div className="lib-window__body" ref={windows[index]} />
                </figure>
              ))}
            </div>
            {problem ? (
              <p className="lib-problem" role="alert">
                {problem}
              </p>
            ) : null}
            {paused ? (
              <p className="lib-problem" role="alert">
                Stopped. It kept saving without anyone touching it.
              </p>
            ) : null}
            <ul className="lib-checks" aria-live="polite">
              {shownChecks.map((check) => (
                <li key={check.id}>
                  <CheckMark state={check.state} />
                  <span>
                    {check.label}
                    {check.detail ? <i>{check.detail}</i> : null}
                  </span>
                </li>
              ))}
            </ul>
            <button
              type="button"
              className="ph-btn ph-btn--primary"
              disabled={!ready}
              onClick={publish}
            >
              publish
            </button>
            <p className="lib-hint">
              Anyone can use it right away, in a box. Spencer looks at new ones
              and moves some to the <a href={libraryLink("")}>picks</a>.
            </p>
          </div>
        </div>
        <div className="lib-backstage" ref={backstage} aria-hidden="true" />
      </div>
    </Page>
  );
}

createRoot(document.getElementById("root")!).render(<MakePage />);
startPlayhtml();
