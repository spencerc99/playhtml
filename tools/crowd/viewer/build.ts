// ABOUTME: Puts the viewer, the pages and recorded crowds into one folder of plain files.
// ABOUTME: The folder works from any web server, or published as an artifact.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    town: { type: "string", default: ".crowd" },
    out: { type: "string", default: ".crowd/viewer" },
    /** Which journals to play and what to call them; see README. */
    settings: { type: "string", default: ".crowd/viewer.json" },
    serve: { type: "boolean", default: false },
  },
});

const root = path.resolve(import.meta.dirname, "..");
const { out } = values;
const settings = existsSync(values.settings)
  ? (JSON.parse(readFileSync(values.settings, "utf8")) as {
      recordings: Array<{ journal: string; file?: string }>;
      bugs: Array<{ picture?: string }>;
    })
  : { recordings: [], bugs: [] };

const MODULES = [
  "viewer/main",
  "viewer/map",
  "viewer/panel",
  "viewer/scene",
  "viewer/stage",
  "src/people/body",
  "src/people/crowd",
  "src/people/mind",
  "src/people/personas",
  "src/people/script",
  "src/minds/model",
  "src/run/recording",
  "src/town/town",
];

function put(file: string, content: string): void {
  const target = path.join(out, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
}

const transpiler = new Bun.Transpiler({ loader: "ts", target: "browser" });
function transpile(source: string, target: string): void {
  const code = transpiler
    .transformSync(readFileSync(source, "utf8"))
    .replace(/(from\s*"\.[^"]*)\.ts"/g, '$1.js"');
  put(target, code);
}
for (const module of MODULES)
  transpile(path.join(root, `${module}.ts`), `${module}.js`);
transpile(
  path.resolve(root, "../playwright/src/random.ts"),
  "src/people/random.js",
);

for (const file of ["index.html", "style.css"])
  put(file, readFileSync(path.join(root, "viewer", file), "utf8"));
put("town.json", readFileSync(path.join(values.town, "town.json"), "utf8"));

const fonts: Array<[string, string]> = [
  [
    "atkinson-hyperlegible/files/atkinson-hyperlegible-latin-400-normal",
    "atkinson-400",
  ],
  [
    "atkinson-hyperlegible/files/atkinson-hyperlegible-latin-700-normal",
    "atkinson-700",
  ],
  [
    "source-serif-4/files/source-serif-4-latin-400-italic",
    "source-serif-italic",
  ],
];
mkdirSync(path.join(out, "fonts"), { recursive: true });
for (const [source, name] of fonts) {
  const file = path.resolve(
    root,
    "../../node_modules/@fontsource",
    `${source}.woff2`,
  );
  if (existsSync(file))
    copyFileSync(file, path.join(out, "fonts", `${name}.woff2`));
}

mkdirSync(path.join(out, "pages/small"), { recursive: true });
const { pages } = JSON.parse(
  readFileSync(path.join(values.town, "town.json"), "utf8"),
) as { pages: Record<string, unknown> };
for (const slug of Object.keys(pages)) {
  const picture = path.join(values.town, "pages", `${slug}.jpg`);
  const small = path.join(out, "pages/small", `${slug}.jpg`);
  copyFileSync(picture, path.join(out, "pages", `${slug}.jpg`));
  if (!existsSync(small))
    execFileSync("ffmpeg", [
      "-v",
      "error",
      "-y",
      "-i",
      picture,
      "-vf",
      "scale=200:-1:flags=area",
      "-q:v",
      "5",
      small,
    ]);
}

settings.recordings.forEach((recording, index) => {
  recording.file = `recordings/${index}.json`;
  put(recording.file, readFileSync(recording.journal, "utf8"));
});
for (const bug of settings.bugs) {
  if (!bug.picture) continue;
  mkdirSync(path.join(out, "bugs"), { recursive: true });
  copyFileSync(bug.picture, path.join(out, "bugs", path.basename(bug.picture)));
  bug.picture = `bugs/${path.basename(bug.picture)}`;
}
// Where the journals were on this computer is nobody else's business.
const recordings = settings.recordings.map(
  ({ journal, ...recording }) => recording,
);
put("settings.json", JSON.stringify({ ...settings, recordings }));
console.log(`Wrote ${out}`);

if (values.serve) {
  const server = Bun.serve({
    port: 5188,
    fetch: (request) =>
      new Response(
        Bun.file(
          path.join(
            out,
            new URL(request.url).pathname.replace(/\/$/, "/index.html"),
          ),
        ),
      ),
  });
  console.log(`Open ${server.url}`);
}
