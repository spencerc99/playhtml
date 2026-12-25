// ABOUTME: The full sketch table page: scraps and colors along the bottom, the model and the way out along the top.
// ABOUTME: Keeps the table in this browser, copies it out as a playhtml page, and opens the studies at #studies.

import "./table.css";
import "./page.css";
import { exportPlayhtml } from "./exportPlayhtml";
import { listLocalModels, localModel } from "./model";
import { ASSETS, REVIEW, currentModel, sandbox, setModel } from "./session";
import { standInModel } from "./standIn";
import { firstTable } from "./starters";
import { Table, type ModelStatus, type SavedTable } from "./table";
import { INKS, INK_NAMES, SCRAPS, makeThing } from "./things";

const PICTURES = REVIEW
  ? "https://playhtml.fun/sketch/scraps/"
  : new URL(ASSETS, location.href).href;
const SAVE = "sketch-table-v1";
const MODEL = "sketch-model-v1";

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
const read = <T>(key: string): T | null => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
};
const write = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // A full or blocked store only costs the reload, not the session.
  }
};

const app = document.getElementById("app")!;
const top = el("header", "top");
const board = el("main", "board");
const back = el("div", "back-slider");
const tray = el("footer", "tray");
const shelf = el("div", "shelf");
app.append(top, board, tray);

const saved = read<SavedTable>(SAVE);
const opening = saved?.things?.length
  ? saved
  : firstTable(window.innerWidth, window.innerHeight - 170);

const table = new Table(board, {
  assets: ASSETS,
  features: {
    words: true,
    talk: true,
    past: true,
    squeeze: true,
    ghosts: true,
    act: true,
    string: true,
    takes: true,
    back: true,
    draw: true,
    remove: true,
    resize: true,
  },
  sandbox,
  things: opening.things,
  words: opening.words,
  model: currentModel,
  sliderHost: back,
  onChange: (now) => write(SAVE, now),
  onModel: showStatus,
  onWords: (made) => {
    shelf.replaceChildren(
      ...made
        .filter((w) => w.made !== "hand")
        .slice(-14)
        .map((w) => {
          const b = el("button", "made", w.says[w.says.length - 1]);
          b.type = "button";
          b.title = "add to the selected thing";
          b.addEventListener("click", () => {
            if (!table.addWord({ ...w, says: [w.says[0]] }))
              say("pick something on the table first");
          });
          return b;
        }),
    );
  },
});

// ---- top -----------------------------------------------------------------------------

top.append(el("h1", "", "sketch"));
const studies = el("a", "studies-link", "seven ways in");
studies.href = "#studies";
top.append(studies);
const button = (
  parent: HTMLElement,
  label: string,
  act: (b: HTMLButtonElement) => void,
) => {
  const b = el("button", "", label);
  b.type = "button";
  b.addEventListener("click", () => act(b));
  parent.append(b);
  return b;
};
const toggle = (
  parent: HTMLElement,
  label: string,
  on: boolean,
  act: (on: boolean) => void,
) => {
  const b = button(parent, label, () => {
    const next = b.getAttribute("aria-pressed") !== "true";
    b.setAttribute("aria-pressed", String(next));
    act(next);
  });
  b.setAttribute("aria-pressed", String(on));
  return b;
};
const status = el("button", "status");
status.type = "button";
status.addEventListener("click", () => (settings.hidden = !settings.hidden));
top.append(status, back);
const acts = el("nav", "acts");
top.append(acts);
toggle(acts, "captions", true, (on) => table.showCaptions(on));
toggle(acts, "pretend visitor", false, (on) => table.setGuest(on));
button(acts, "undo", () => table.undo());
button(acts, "start over", () => {
  table.clear();
  say("cleared. Undo brings it back.");
});
button(acts, "copy as playhtml", async () => {
  const html = exportPlayhtml(table.save(), { pictures: PICTURES });
  try {
    await navigator.clipboard.writeText(html);
    say(
      "copied a whole page. Save it as an .html file and open it in two windows.",
    );
  } catch {
    say("this browser didn't allow copying");
  }
});

const toast = el("p", "toast");
toast.setAttribute("role", "status");
app.append(toast);
let toastTimer = 0;
function say(text: string): void {
  toast.textContent = text;
  toast.classList.add("is-up");
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove("is-up"), 4200);
}

// ---- the model -------------------------------------------------------------------------

const settings = el("form", "settings");
settings.hidden = true;
app.append(settings);

function showStatus(s: ModelStatus = { busy: 0 }): void {
  const model = currentModel();
  status.classList.toggle("is-on", !!model);
  status.classList.toggle("is-busy", s.busy > 0);
  const time =
    s.lastMs && !s.busy
      ? `, last word took ${(s.lastMs / 1000).toFixed(1)} s`
      : "";
  status.textContent = model
    ? s.busy
      ? `working out "${s.lastPhrase}"`
      : `${model.label}${time}`
    : "no model on";
}

async function connect(url: string, name: string): Promise<string | null> {
  let names: string[];
  try {
    names = await listLocalModels(url);
  } catch {
    return "Nothing answered there. Is the model server running, and does it allow this page's address?";
  }
  const pick = names.includes(name) ? name : names[0];
  if (!pick) return "That server has no models yet.";
  setModel(localModel(url, pick));
  write(MODEL, { url, name: pick });
  showStatus();
  table.wakeModel();
  return null;
}

function drawSettings(): void {
  settings.replaceChildren();
  if (REVIEW) {
    settings.append(
      el(
        "p",
        "",
        currentModel()
          ? "This review page can't reach a model on your computer, so Claude answers in its place with the same prompt. Its speed and quality are not a local model's."
          : "This review page can't reach a model on your computer, and Claude isn't available to stand in here. The words the table already knows still work.",
      ),
    );
    return;
  }
  const was = read<{ url: string; name: string }>(MODEL);
  const url = el("input");
  url.id = "model-url";
  url.value = was?.url ?? "http://localhost:11434";
  const name = el("input");
  name.id = "model-name";
  name.value = was?.name ?? "";
  name.placeholder = "first one it has";
  const field = (label: string, input: HTMLInputElement) => {
    const l = el("label", "", label);
    l.append(input);
    return l;
  };
  const go = el("button", "", "connect");
  go.type = "submit";
  const out = el("p");
  settings.append(field("Address", url), field("Model", name), go, out);
  settings.onsubmit = async (e) => {
    e.preventDefault();
    out.textContent = "looking...";
    const wrong = await connect(url.value.trim(), name.value.trim());
    out.textContent = wrong ?? "connected";
    if (!wrong) settings.hidden = true;
  };
}

showStatus();
void (async () => {
  await table.ready;
  if (REVIEW) {
    setModel(await standInModel());
    if (currentModel()) table.wakeModel();
  } else {
    const was = read<{ url: string; name: string }>(MODEL);
    if (was) await connect(was.url, was.name);
  }
  showStatus();
  drawSettings();
})();
drawSettings();

// ---- bottom ------------------------------------------------------------------------------

const tools = el("div", "tools");
tray.append(tools);
const toolButtons: HTMLButtonElement[] = [];
function pickTool(tool: "hand" | "pencil"): void {
  table.setTool(tool);
  toolButtons.forEach((b) =>
    b.setAttribute("aria-pressed", String(b.dataset.tool === tool)),
  );
}
for (const [tool, label] of [
  ["hand", "hand"],
  ["pencil", "draw"],
] as const) {
  const b = button(tools, label, () => pickTool(tool));
  b.dataset.tool = tool;
  b.setAttribute("aria-pressed", String(tool === "hand"));
  toolButtons.push(b);
}
const colors = el("div", "colors");
INKS.forEach((c, i) => {
  const b = button(colors, "", () => {
    colors
      .querySelectorAll("button")
      .forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    if (table.recolor(c)) table.setTool("hand", c);
    else {
      table.setTool("pencil", c);
      pickTool("pencil");
    }
  });
  b.style.background = c;
  b.setAttribute("aria-label", INK_NAMES[i]);
  b.setAttribute("aria-pressed", String(i === 0));
});
tools.append(colors);

const scraps = el("div", "scraps");
tray.append(scraps);
/** Drag a scrap up onto the table, or press it to drop it somewhere open. */
function scrap(
  node: HTMLElement,
  make: () => ReturnType<typeof makeThing>,
): void {
  const b = el("button", "scrap");
  b.type = "button";
  b.append(node);
  b.setAttribute("aria-label", `add ${make().name}`);
  b.addEventListener("click", () => {
    pickTool("hand");
    table.add({ ...make(), ...table.openSpot() });
  });
  b.addEventListener("pointerdown", (down) => {
    if (down.pointerType === "touch") return;
    const ghost = node.cloneNode(true) as HTMLElement;
    ghost.classList.add("scrap-held");
    let out = false;
    const move = (e: PointerEvent) => {
      if (
        !out &&
        Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) > 6
      ) {
        out = true;
        document.body.append(ghost);
      }
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
    };
    const up = (e: PointerEvent) => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", up);
      ghost.remove();
      if (!out) return;
      const r = board.getBoundingClientRect();
      // A press that became a drag must not also count as a press.
      b.addEventListener("click", (c) => c.stopImmediatePropagation(), {
        capture: true,
        once: true,
      });
      window.setTimeout(() => b.replaceWith(b), 0);
      if (e.clientY < r.bottom) {
        pickTool("hand");
        table.add({ ...make(), x: e.clientX - r.left, y: e.clientY - r.top });
      }
    };
    addEventListener("pointermove", move);
    addEventListener("pointerup", up);
  });
  scraps.append(b);
}
const picture = (src: string) => {
  const img = el("img");
  img.src = src;
  img.alt = "";
  img.draggable = false;
  return img;
};
for (const s of SCRAPS) {
  scrap(picture(ASSETS + s.src), () =>
    makeThing({ ...s, kind: "image", name: table.freshName(s.name) }),
  );
}
scrap(el("span", "scrap-button", "Subscribe"), () =>
  makeThing({
    kind: "button",
    name: table.freshName("button"),
    label: "Subscribe",
    color: "#2563eb",
    w: 130,
    h: 42,
  }),
);
scrap(el("span", "scrap-heading", "the internet is a place"), () =>
  makeThing({
    kind: "heading",
    name: table.freshName("words"),
    label: "the internet is a place",
    w: 330,
    h: 38,
  }),
);

const own = el("label", "own", "add pictures");
const file = el("input");
file.type = "file";
file.accept = "image/*";
file.multiple = true;
file.id = "own-pictures";
own.append(file);
tray.append(own);
file.addEventListener("change", () => {
  addFiles(Array.from(file.files ?? []));
  file.value = "";
});

function addFiles(files: File[], at?: { x: number; y: number }): void {
  for (const f of files) {
    if (!f.type.startsWith("image/")) continue;
    const url = URL.createObjectURL(f);
    const img = new Image();
    img.onload = () => {
      const k = Math.min(
        1,
        480 / Math.max(img.naturalWidth, img.naturalHeight),
      );
      const c = el("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * k));
      c.height = Math.max(1, Math.round(img.naturalHeight * k));
      c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      const show = Math.min(1, 200 / Math.max(c.width, c.height));
      const name =
        f.name
          .replace(/\.\w+$/, "")
          .replace(/[^a-z ]+/gi, " ")
          .trim()
          .toLowerCase()
          .slice(0, 18) || "picture";
      table.add(
        makeThing({
          kind: "image",
          name: table.freshName(name),
          src: c.toDataURL("image/webp", 0.86),
          w: c.width * show,
          h: c.height * show,
          ...(at ?? table.openSpot()),
        }),
      );
    };
    img.src = url;
  }
}
board.addEventListener("dragover", (e) => e.preventDefault());
board.addEventListener("drop", (e) => {
  e.preventDefault();
  const r = board.getBoundingClientRect();
  addFiles(Array.from(e.dataTransfer?.files ?? []), {
    x: e.clientX - r.left,
    y: e.clientY - r.top,
  });
});
addEventListener("paste", (e) => {
  if ((e.target as HTMLElement).closest("input, textarea")) return;
  addFiles(Array.from(e.clipboardData?.files ?? []));
});

tray.append(shelf);

// ---- the studies ---------------------------------------------------------------------------

const small = document.getElementById("studies")!;
let shown = false;
async function route(): Promise<void> {
  const on = location.hash === "#studies";
  app.hidden = on;
  small.hidden = !on;
  if (on && !shown) {
    shown = true;
    const { mountStudies } = await import("./studies");
    mountStudies(small);
  }
}
addEventListener("hashchange", () => void route());
void route();
