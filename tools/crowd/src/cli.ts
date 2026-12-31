// ABOUTME: Starts a crowd on this computer: scripted or model-driven, light or in real browsers.
// ABOUTME: Everything runs against a local sync server and saved pages, never the real site.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { Film } from "./browsers/film.ts";
import { Driver } from "./browsers/driver.ts";
import { FirefoxWindow } from "./browsers/firefoxWindow.ts";
import { CrowdWindow, type Eyes } from "./browsers/window.ts";
import { Witness } from "./browsers/witness.ts";
import { ModelMind } from "./minds/model.ts";
import { Follower, Leader } from "./people/chain.ts";
import { Crowd, type TimedEvent } from "./people/crowd.ts";
import { castOf } from "./people/personas.ts";
import { createRandom } from "./people/random.ts";
import { ScriptedMind } from "./people/script.ts";
import { Journal, type JournalData } from "./run/journal.ts";
import { Replay } from "./run/replay.ts";
import { startMirror } from "./town/mirror.ts";
import { startSyncServer } from "./town/syncServer.ts";
import { keepOnly, pageUrl, type Town } from "./town/town.ts";
import { CrowdWire } from "./wire/crowdWire.ts";

const HELP = `Usage: bun run crowd [options]

  --people <n>     how many simulated people (12)
  --seconds <n>    how long the crowd lives (120)
  --seed <text>    same seed, same scripted crowd (tide)
  --model <url>    let an open model decide, such as http://127.0.0.1:8080/v1
  --thoughts       print what people think, too
  --thinkers <n>   how many people the model thinks for at once (4)
  --live           put the crowd in the local sync rooms so a browser can join
  --windows <n>    how many of them use a real browser with the extension (0)
  --join <page>    open a browser for you on this page; the crowd sees you
  --watch <page>   also open a browser that only watches this page
  --firefox <path> also watch that page from this Firefox program
  --database-down  the sync server can't load rooms, to see what people see then
  --replay <file>  send a recorded crowd through the rooms instead of a new one
  --from <n>       seconds into the recording to begin (0)
  --film           save what the watching browser sees as film.mp4
  --scroll <n>     how far down the watched page to look, in pixels (0)
  --scale <n>      pixels per point in the watching browser (1)
  --chain          the first windows walk as a chain, each following the one before
  --headed         show the browsers
  --start <pages>  pages people open first, separated by commas
  --pages <list>   keep only these pages, so a small crowd meets more often
  --town <dir>     where the surveyed pages are (.crowd)
  --out <dir>      where to write the journal (.crowd/runs/<seed>)
  --extension <dir> the built extension (extension/dist/chrome-mv3)
  --sync-port <n>  local sync server (1999)
  --mirror-port <n> local stand-in for the internet (8443)
`;

const { values } = parseArgs({
  options: {
    people: { type: "string", default: "12" },
    seconds: { type: "string", default: "120" },
    seed: { type: "string", default: "tide" },
    model: { type: "string" },
    thoughts: { type: "boolean", default: false },
    thinkers: { type: "string", default: "4" },
    live: { type: "boolean", default: false },
    windows: { type: "string", default: "0" },
    join: { type: "string" },
    watch: { type: "string" },
    firefox: { type: "string" },
    "database-down": { type: "boolean", default: false },
    replay: { type: "string" },
    from: { type: "string", default: "0" },
    film: { type: "boolean", default: false },
    scroll: { type: "string", default: "0" },
    scale: { type: "string", default: "1" },
    chain: { type: "boolean", default: false },
    headed: { type: "boolean", default: false },
    start: { type: "string" },
    pages: { type: "string" },
    town: { type: "string", default: ".crowd" },
    out: { type: "string" },
    extension: {
      type: "string",
      default: path.resolve(
        import.meta.dirname,
        "../../../extension/dist/chrome-mv3",
      ),
    },
    "sync-port": { type: "string", default: "1999" },
    "mirror-port": { type: "string", default: "8443" },
    help: { type: "boolean", default: false },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

const TICK_MS = 50;
const LOOK_INTERVAL_MS = 1_000;
/** Without browsers the crowd waits for a slow model, so no thought takes longer than this in its own time. */
const LONGEST_THOUGHT_MS = 3_000;

const out = values.out ?? path.join(values.town, "runs", values.seed);
mkdirSync(out, { recursive: true });
const town = JSON.parse(
  readFileSync(path.join(values.town, "town.json"), "utf8"),
) as Town;
if (values.pages) keepOnly(town, values.pages.split(","));
const seconds = Number(values.seconds);
const windowCount = Number(values.windows);
const startPages = values.start?.split(",");
const isLive =
  values.live ||
  values.join !== undefined ||
  values.replay !== undefined ||
  windowCount > 0 ||
  values.watch !== undefined;
const random = createRandom(values.seed);
const model = values.model
  ? new ModelMind({
      baseUrl: values.model,
      concurrency: Number(values.thinkers),
    })
  : null;
const recorded = values.replay
  ? (JSON.parse(readFileSync(values.replay, "utf8")) as JournalData)
  : null;
const personas = castOf(Number(values.people));
if (recorded) {
  const everyone = castOf(32);
  personas.splice(
    0,
    personas.length,
    ...recorded.people.map(
      ({ name }) => everyone.find((persona) => persona.name === name)!,
    ),
  );
}
const journal = new Journal(values.seed, model?.label ?? "script");
const listeners: Array<(event: TimedEvent) => void> = [
  (event) => journal.note(event),
  narrate,
];

const crowd = new Crowd({
  town,
  random,
  personas,
  mindFor: (persona, index) => {
    if (values.chain && index === 0) return new Leader();
    if (values.chain && index < windowCount)
      return new Follower(personas[index - 1].name);
    return model ?? new ScriptedMind(random.fork(`mind-${persona.name}`));
  },
  startPage:
    startPages && ((_, index) => startPages[index % startPages.length]),
  onEvent: (event) => listeners.forEach((listen) => listen(event)),
});

function narrate(event: TimedEvent): void {
  const at = `${String(Math.floor(event.t / 60_000)).padStart(2)}:${String(Math.floor(event.t / 1000) % 60).padStart(2, "0")}`;
  const line = {
    arrive: () => {
      const { page, how } = event as { page: string; how: string };
      return `${event.who} ${how === "followed" ? "was taken along to" : "came to"} ${page}`;
    },
    say: () => `${event.who}: ${(event as { text: string }).text}`,
    follow: () =>
      `${event.who} follows ${(event as { target: string }).target}`,
    wave: () => `${event.who} waves at ${(event as { at: string }).at}`,
  }[event.type as "arrive" | "say" | "follow" | "wave"]?.();
  if (line) console.log(at, line);
  if (values.thoughts && event.type === "decide" && event.decision.thought) {
    const { thought, do: deed, target } = event.decision;
    console.log(at, `  (${event.who}: ${thought}) ${deed} ${target}`);
  }
}

if (isLive) await runLive();
else await runQuietly();

const data = save();
console.log(
  `\n${data.events.length} events, ${data.tracks.length} stays on pages. ${path.join(out, "journal.json")}`,
);
if (model) console.log("model:", JSON.stringify(model.stats));
process.exit(data.findings.length > 0 ? 1 : 0);

function save(): JournalData {
  const data = journal.data(crowd);
  writeFileSync(path.join(out, "journal.json"), JSON.stringify(data));
  return data;
}

/** No browsers: as fast as the minds allow. */
async function runQuietly(): Promise<void> {
  const thinkingSince = new Map<string, number>();
  for (let now = 0; now <= seconds * 1000; now += TICK_MS) {
    crowd.tick(now);
    journal.sample(crowd);
    if (!model) continue;
    // Models are slow; keep what there is so far.
    if (now % 15_000 === 0) save();
    await Promise.resolve();
    for (;;) {
      let overdue = false;
      for (const person of crowd.people) {
        if (!person.thinking) thinkingSince.delete(person.id);
        else {
          const since = thinkingSince.get(person.id) ?? now;
          thinkingSince.set(person.id, since);
          overdue ||= now - since > LONGEST_THOUGHT_MS;
        }
      }
      if (!overdue) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}

/** In real time, in real rooms, with real browsers among them. */
async function runLive(): Promise<void> {
  const mirrorPort = Number(values["mirror-port"]);
  const syncPort = Number(values["sync-port"]);
  const syncServer = await startSyncServer(syncPort, {
    databaseDown: values["database-down"],
  });
  process.on("exit", () => syncServer.close());
  const mirror = await startMirror({
    port: mirrorPort,
    syncPort,
    cacheDir: path.join(values.town, "cache"),
  });
  const wire = new CrowdWire(crowd, town, `127.0.0.1:${syncPort}`);
  listeners.push((event) => wire.tell(event));

  const openWindow = (
    name: string,
    { scale = 1, headless = !values.headed } = {},
  ) =>
    CrowdWindow.open(name, {
      extension: values.extension,
      mirrorPort,
      town,
      headless,
      scale,
    });
  const picturesOf = (window: Eyes) => async (name: string) => {
    const file = `${window.name}-${name}.png`;
    await window.picture(path.join(out, file)).catch(() => undefined);
    return file;
  };
  const drivers: Driver[] = [];
  const witnesses: Witness[] = [];
  const watching: Eyes[] = [];
  let film: Film | null = null;
  const replay =
    recorded &&
    new Replay(
      recorded,
      crowd,
      (event) => listeners.forEach((listen) => listen(event)),
      Number(values.from) * 1000,
    );
  const watchers = () => watching;
  const driven = crowd.people.slice(0, windowCount);
  await Promise.all(
    driven.map(async (person) => {
      const window = await openWindow(person.persona.name);
      wire.browserPids.set(
        person,
        await window.become(person.persona.name, person.persona.color),
      );
      const driver = new Driver(crowd, person, window);
      const witness = new Witness({
        crowd,
        journal,
        window,
        person,
        watchers,
        takePicture: picturesOf(window),
      });
      listeners.push(
        (event) => driver.tell(event),
        (event) => witness.tell(event),
      );
      drivers.push(driver);
      witnesses.push(witness);
    }),
  );
  crowd.onBrowserTravel = (person, to, how) =>
    drivers.find((driver) => driver.person === person)?.travel(to, how);
  if (values.join) {
    const window = await openWindow("you", { headless: false });
    await window.page.goto(pageUrl(town, values.join));
  }
  if (values.watch) {
    const window = await openWindow("watcher", { scale: Number(values.scale) });
    if (values.film) film = await Film.start(window, path.join(out, "frames"));
    watching.push(window);
    wire.watcherPids.add(await window.become("watcher", "#999999"));
    await window.page.goto(pageUrl(town, values.watch));
    await window.page.evaluate((y) => scrollTo(0, y), Number(values.scroll));
    const witness = new Witness({
      crowd,
      journal,
      window,
      watchers,
      takePicture: picturesOf(window),
    });
    listeners.push((event) => witness.tell(event));
    witnesses.push(witness);
  }

  if (values.firefox) {
    const window = await FirefoxWindow.open({
      program: values.firefox,
      extension: path.resolve(values.extension, "../firefox-mv2"),
      mirrorPort,
      town,
      headless: !values.headed,
    });
    watching.push(window);
    wire.watchersExpected += 1;
    await window.goto(
      pageUrl(
        town,
        values.watch ?? startPages?.[0] ?? Object.keys(town.pages)[0],
      ),
    );
    const witness = new Witness({
      crowd,
      journal,
      window,
      watchers,
      takePicture: picturesOf(window),
    });
    listeners.push((event) => witness.tell(event));
    witnesses.push(witness);
  }

  console.log(
    `${crowd.people.length} people, ${witnesses.length} real browsers.`,
  );
  const started = Date.now();
  const looking = witnesses.map(async (witness) => {
    while (Date.now() - started < seconds * 1000) {
      await witness.look();
      await new Promise((resolve) => setTimeout(resolve, LOOK_INTERVAL_MS));
    }
  });
  while (Date.now() - started < seconds * 1000) {
    if (replay) replay.tick(Date.now() - started);
    else crowd.tick(Date.now() - started);
    wire.publish();
    journal.sample(crowd);
    for (const witness of witnesses) witness.track();
    await new Promise((resolve) => setTimeout(resolve, TICK_MS));
  }
  await Promise.all(looking);
  await Promise.all(drivers.map((driver) => driver.stop()));

  if (film)
    console.log(
      `Filmed ${await (film as Film).save(path.join(out, "film.mp4"))} frames.`,
    );
  const eyes: Eyes[] = [...drivers.map((driver) => driver.window), ...watching];
  await Promise.all(eyes.map((window) => picturesOf(window)("end")));
  const looks = witnesses.reduce((sum, witness) => sum + witness.looks, 0);
  const offsets = witnesses
    .flatMap((witness) => witness.offsets)
    .sort((a, b) => a - b);
  for (const [index, witness] of witnesses.entries())
    console.log(
      `${index === 0 ? "\n" : ""}${witness.name} looked ${witness.looks} times.`,
    );
  console.log(
    `Looked ${looks} times. Resting cursors were drawn ${offsets[Math.floor(offsets.length / 2)] ?? "?"}px off at the median, ${offsets[Math.floor(offsets.length * 0.99)] ?? "?"}px at the 99th percentile.`,
  );
  console.log(
    journal.findings.length === 0
      ? "Everything matched."
      : `${journal.findings.length} differences:`,
  );
  for (const finding of journal.findings) {
    console.log(
      `  ${Math.round(finding.t / 1000)}s ${finding.window} on ${finding.page}: ${finding.check}, ${finding.detail}`,
    );
  }
  await Promise.all(eyes.map((window) => window.close()));
  wire.close();
  mirror.close();
}
