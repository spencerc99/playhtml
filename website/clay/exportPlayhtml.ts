// ABOUTME: Turns the table into a plain web page: each thing becomes a playhtml element with its own words as code.
// ABOUTME: Touches are shared counts, so everyone on the page sees the same jump and the same lamp stay on.

import { BUILTIN_WORDS, type WordSpec } from "./builtinWords";
import { readSentence } from "./sentence";
import { outline, type Thing } from "./things";
import type { SavedTable } from "./table";
import runtime from "./pageRuntime.js?raw";

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "thing";
/** Inside a script tag, a closing tag in a string would end the script. */
const js = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c");

function face(t: Thing, pictures: string): string {
  if (t.kind === "image") {
    const src = /^(?:data|blob):/.test(t.src ?? "") ? t.src! : pictures + t.src;
    return `<img src="${esc(src)}" alt="${esc(t.name)}" draggable="false">`;
  }
  if (t.kind === "button")
    return `<span class="clay-button" style="--color:${esc(t.color ?? "#2563eb")}">${esc(t.label ?? "")}</span>`;
  if (t.kind === "heading")
    return `<span class="clay-heading" style="--color:${esc(t.color ?? "#1c1c1c")}">${esc(t.label ?? "")}</span>`;
  const closed = t.kind === "shape";
  return `<svg viewBox="${-t.w / 2} ${-t.h / 2} ${t.w} ${t.h}" style="--color:${esc(t.color ?? "#c0373c")}"><path class="${closed ? "clay-lump" : "clay-squiggle"}" d="${outline(t.points ?? [], closed)}"/></svg>`;
}

export function exportPlayhtml(
  saved: SavedTable,
  opts: { pictures: string; playhtml?: string },
): string {
  const known = [...saved.words, ...BUILTIN_WORDS];
  const byId = new Map(known.map((w) => [w.id, w]));
  const names = new Map<string, string>();
  const ids = new Map<string, string>();
  for (const t of saved.things) {
    const base = slug(t.name);
    let id = base;
    for (let n = 2; names.has(id); n++) id = `${base}-${n}`;
    names.set(id, t.id);
    ids.set(t.id, id);
  }
  const used = new Map<string, WordSpec>();
  const things = saved.things.map((t) => {
    const others = saved.things
      .filter((o) => o !== t)
      .map((o) => ({ id: o.id, name: o.name }));
    const { phrases } = readSentence(t.text, known, others);
    const plays = phrases.flatMap((p) => {
      const key = p.key.replace(/#\d+$/, "");
      const word = byId.get(t.made[key] ?? p.wordId ?? "");
      if (!word) return [];
      used.set(word.id, word);
      const dial = t.amounts[key] ?? p;
      const m = p.moment;
      return [
        {
          word: word.id,
          when: m.kind,
          ...(m.seconds ? { seconds: m.seconds } : {}),
          ...(m.times ? { times: m.times } : {}),
          ...(m.hours ? { hours: m.hours } : {}),
          ...(m.thingId ? { thing: ids.get(m.thingId) } : {}),
          ...(p.targetId ? { target: ids.get(p.targetId) } : {}),
          ...(p.say ? { text: p.say } : {}),
          ...(p.color ? { color: p.color } : {}),
          ...(p.afterPrevious ? { then: true } : {}),
          amount: Number(dial.amount.toFixed(2)),
          pace: Number(dial.pace.toFixed(2)),
          stays: p.stays ?? word.stays,
          lasts: word.lasts,
        },
      ];
    });
    return { t, id: ids.get(t.id)!, plays };
  });

  const left = Math.min(...saved.things.map((t) => t.x - t.w / 2), 0);
  const top = Math.min(...saved.things.map((t) => t.y - t.h / 2), 0);
  const height =
    Math.max(...saved.things.map((t) => t.y + t.h / 2), 400) - top + 80;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>made of clay</title>
<style>
  body { margin: 0; background: #f6f5f1; }
  #clay { position: relative; min-height: ${Math.round(height)}px; }
  .clay-thing { position: absolute; cursor: grab; touch-action: none; user-select: none; }
  .clay-thing > div { width: 100%; height: 100%; }
  .clay-thing img, .clay-thing svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .clay-lump { fill: var(--tint, var(--color)); }
  .clay-squiggle { fill: none; stroke: var(--tint, var(--color)); stroke-width: 7; stroke-linecap: round; }
  .clay-button { display: inline-block; white-space: nowrap; padding: 11px 24px; border-radius: 999px; color: #fff; font: 700 17px/1.2 system-ui; background: var(--tint, var(--color)); }
  .clay-heading { white-space: nowrap; font: 700 34px/1.1 "Times New Roman", serif; color: var(--tint, var(--color)); }
  .clay-says { position: absolute; bottom: calc(100% + 12px); left: 50%; transform: translateX(-50%); padding: 6px 12px; background: #fff; border: 1.5px solid; border-radius: 14px; font: 17px/1.25 Georgia, serif; width: max-content; max-width: 220px; }
  .clay-says:empty { display: none; }
</style>
</head>
<body>
<div id="clay">
${things
  .map(
    ({ t, id }) =>
      `  <!-- the ${esc(t.name).replace(/--/g, "")}: ${esc(t.text).replace(/--/g, "")} -->\n` +
      `  <div id="${id}" class="clay-thing" style="left:${Math.round(t.x - left - t.w / 2 + 20)}px;top:${Math.round(t.y - top - t.h / 2 + 20)}px;width:${Math.round(t.w)}px;height:${Math.round(t.h)}px"><div>${face(t, opts.pictures)}</div><p class="clay-says" style="margin:0"></p></div>`,
  )
  .join("\n")}
</div>

<script type="module">
import { playhtml } from "${opts.playhtml ?? "https://unpkg.com/playhtml@latest"}";

// Each word is a small function: what time it is in, how the thing sits out.
const words = {
${[...used.values()].map((w) => `  ${js(w.id)}: ${w.source.replace(/<\/(script)/gi, "<\\/$1").replace(/\n/g, "\n  ")}`).join(",\n")}
};

// What each thing does, and when.
const things = {
${things.map(({ t, id, plays }) => `  ${js(id)}: { turn: ${Math.round(t.turn)}, plays: ${js(plays)} }`).join(",\n")}
};

${runtime.replace(/^\/\/ ABOUTME:.*\n/gm, "").trim()}
</script>
</body>
</html>
`;
}
