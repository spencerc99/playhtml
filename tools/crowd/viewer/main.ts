// ABOUTME: Puts the map, the stage, the panel and the controls together and keeps them moving.
// ABOUTME: Plays recorded crowds, or runs a scripted one in the page that a reader can join.

import { ModelMind } from "../src/minds/model.ts";
import type { JournalData } from "../src/run/journal.ts";
import type { Town } from "../src/town/town.ts";
import { PageMap } from "./map.ts";
import { clock, escapeHtml, Panel, type Bug, type Tab } from "./panel.ts";
import { Recording } from "../src/run/recording.ts";
import { LiveScene, type LiveSettings, type Scene } from "./scene.ts";
import { Stage } from "./stage.ts";

interface Settings {
  recordings: Array<{
    file: string;
    label: string;
    startAt?: number;
    person?: string;
  }>;
  bugs: Bug[];
}

const find = <T extends HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
const load = async <T>(file: string) => (await (await fetch(file)).json()) as T;

const PANEL_INTERVAL_MS = 250;
const DOUBLE_TAP_MS = 350;
const SPEEDS = [1, 2, 4];

const [settings, town] = await Promise.all([
  load<Settings>("settings.json"),
  load<Town>("town.json"),
]);
const live: LiveSettings = { people: 20, talkative: 1, restless: 1 };
// A page opened from this computer can let a local model run the live crowd: ?model=http://127.0.0.1:8080/v1
const modelUrl = new URLSearchParams(location.search).get("model");

let scene: Scene;
let choice = 0;
let chosen: string | null = null;
let tab: Tab = "people";
let playing = true;
let speed = 1;
let seeking = false;

const stage = new Stage(find("#scroller"), town, (name) => choose(name));
const map = new PageMap(find("#map canvas"), town, (page, person) => {
  if (person) choose(person);
  else {
    stage.tracking = false;
    stage.open(page);
  }
});
const panel = new Panel(find("#panel-body"), town, settings.bugs);

function choose(name: string | null): void {
  chosen =
    name && scene.people.some((person) => person.name === name) ? name : null;
  if (chosen) {
    tab = "people";
    drawTabs();
    stage.tracking = true;
    const spot = scene.spot(chosen);
    if (spot) stage.open(spot.page, spot.y);
  }
  panel.draw(scene, { tab, chosen });
  find("#panel-body").scrollTop = 0;
}

async function openScene(index: number): Promise<void> {
  choice = index;
  const recording = settings.recordings[index];
  if (recording) {
    const played = new Recording(await load<JournalData>(recording.file));
    if (choice !== index) return;
    played.seek((recording.startAt ?? 0) * 1000);
    scene = played;
  } else {
    scene = new LiveScene(
      town,
      live,
      modelUrl ? new ModelMind({ baseUrl: modelUrl }) : undefined,
    );
    scene.advance(9_000);
  }
  stage.reset();
  map.reset();
  document.body.classList.toggle("live", !recording);
  // The script picks by weight and has no thoughts to show.
  find("#thoughts-toggle").hidden = !recording && !modelUrl;
  drawScenes();
  drawControls();
  if (!stage.page) stage.open(Object.keys(town.pages)[0]);
  choose(recording?.person ?? null);
  if (!chosen) stage.open("Octopus", 0);
}

function drawScenes(): void {
  const labels = [
    ...settings.recordings.map((recording) => recording.label),
    modelUrl ? "Live, local model" : "Live, scripted",
  ];
  find("#scenes").innerHTML = labels
    .map(
      (label, index) =>
        `<button data-scene="${index}" aria-pressed="${index === choice}">${escapeHtml(label)}</button>`,
    )
    .join("");
}

function drawTabs(): void {
  const tabs: Array<[Tab, string]> = [
    ["people", "People"],
    ["talk", "Messages"],
    ["bugs", "Bugs found"],
  ];
  find("#tabs").innerHTML = tabs
    .map(
      ([key, label]) =>
        `<button role="tab" data-tab="${key}" aria-selected="${key === tab}">${label}</button>`,
    )
    .join("");
}

function drawControls(): void {
  const controls = find("#controls");
  const play = `<button id="play">${playing ? "Pause" : "Play"}</button>`;
  const rate = `<button id="speed" aria-label="Speed">${speed}x</button>`;
  if (scene instanceof Recording) {
    const { length, all } = scene;
    const marks = all
      .filter((event) => event.type === "say" || event.type === "follow")
      .map(
        (event) =>
          `<i class="${event.type}" style="left:${((event.t / length) * 100).toFixed(2)}%"></i>`,
      )
      .join("");
    controls.innerHTML = `${play}${rate}<div id="timeline"><div id="marks" aria-hidden="true">${marks}</div><input id="seek" type="range" min="0" max="${length}" step="100" aria-label="Time" /></div><output id="time"></output>`;
    return;
  }
  const slider = (
    key: keyof LiveSettings,
    label: string,
    min: number,
    max: number,
    step: number,
  ) =>
    `<label>${label}<input type="range" data-live="${key}" min="${min}" max="${max}" step="${step}" value="${live[key]}" /></label>`;
  controls.innerHTML = `${play}${rate}${slider("people", "People", 4, 32, 1)}${slider("talkative", "Talkative", 0, 2, 0.1)}${slider("restless", "Restless", 0, 2, 0.1)}<output id="time"></output>`;
}

document.addEventListener("click", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>("button");
  if (!target) return;
  if (target.dataset.scene) void openScene(Number(target.dataset.scene));
  else if (target.dataset.tab) {
    tab = target.dataset.tab as Tab;
    drawTabs();
    panel.draw(scene, { tab, chosen });
    find("#panel-body").scrollTop = 0;
  } else if (target.dataset.person !== undefined)
    choose(target.dataset.person || null);
  else if (target.id === "play") togglePlay();
  else if (target.id === "speed") {
    speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    target.textContent = `${speed}x`;
  }
});

function togglePlay(): void {
  if (!playing && scene instanceof Recording && scene.now >= scene.length)
    scene.seek(0);
  playing = !playing;
  find("#play").textContent = playing ? "Pause" : "Play";
}

find("#map").addEventListener("click", (event) =>
  map.pick(event.clientX, event.clientY, scene),
);
find("#controls").addEventListener("input", (event) => {
  const input = event.target as HTMLInputElement;
  if (input.id === "seek" && scene instanceof Recording) {
    seeking = true;
    scene.seek(Number(input.value));
    map.reset();
    stage.reset();
    seeking = false;
  }
  const key = input.dataset.live as keyof LiveSettings | undefined;
  if (!key) return;
  live[key] = Number(input.value);
  if (key !== "people" && scene instanceof LiveScene) scene.temper(live);
});
find("#controls").addEventListener("change", (event) => {
  if ((event.target as HTMLElement).dataset.live === "people")
    void openScene(choice);
});
find("#thoughts-toggle input").addEventListener("change", (event) => {
  stage.showThoughts = (event.target as HTMLInputElement).checked;
});

// In a live crowd the reader is a person too.
const scroller = find("#scroller");
scroller.addEventListener("pointermove", (event) => {
  if (scene instanceof LiveScene)
    scene.visit({
      page: stage.page,
      ...stage.toPage(event.clientX, event.clientY),
    });
});
scroller.addEventListener("pointerleave", () => {
  if (
    scene instanceof LiveScene &&
    document.activeElement !== find("#speak input")
  )
    scene.visit(null);
});
find("#speak").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = find<HTMLInputElement>("#speak input");
  const text = input.value.trim();
  if (!text || !(scene instanceof LiveScene)) return;
  scene.say(stage.page, text);
  input.value = "";
  tab = "talk";
  drawTabs();
});

let lastD = 0;
document.addEventListener("keydown", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.type === "text")
    return;
  if (event.key === " " && !(event.target instanceof HTMLButtonElement)) {
    event.preventDefault();
    togglePlay();
  }
  if (event.key !== "d") return;
  // The same shortcut as the other recording tools.
  if (event.timeStamp - lastD < DOUBLE_TAP_MS)
    document.body.classList.toggle("bare");
  lastD = event.timeStamp;
});

let lastFrame = performance.now();
let lastPanel = 0;
function frame(now: number): void {
  const elapsed = Math.min(100, now - lastFrame);
  lastFrame = now;
  if (playing && !seeking) {
    scene.advance(elapsed * speed);
    if (scene.length !== null && scene.now >= scene.length) togglePlay();
  }
  stage.draw(scene, chosen);
  map.draw(scene, stage.page, chosen, now);
  if (now - lastPanel > PANEL_INTERVAL_MS) {
    lastPanel = now;
    panel.draw(scene, { tab, chosen });
    const here = scene.people.filter(
      (person) => scene.spot(person.name)?.page === stage.page,
    ).length;
    find("#page-title").textContent = town.pages[stage.page].title;
    find("#page-count").textContent = `${here} here`;
    find("#time").textContent =
      scene.length === null
        ? clock(scene.now)
        : `${clock(scene.now)} / ${clock(scene.length)}`;
    const seek = document.querySelector<HTMLInputElement>("#seek");
    if (seek && document.activeElement !== seek) seek.value = String(scene.now);
    else if (seek && playing) seek.value = String(scene.now);
  }
  requestAnimationFrame(frame);
}

drawTabs();
await openScene(0);
requestAnimationFrame(frame);
