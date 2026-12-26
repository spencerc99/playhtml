// ABOUTME: Runs every word away from the page: a no-network, opaque-origin frame that owns one worker per word pack.
// ABOUTME: Words only hand back numbers and short text; anything stuck or broken is stopped without touching the table.

import { BUILTIN_WORDS, type WordSpec } from "./builtinWords";

export interface WordInput {
  t: number;
  frame: number;
  amount: number;
  always: boolean;
  count: number;
  hour: number;
  people: number;
  w: number;
  h: number;
  mouse: { x: number; y: number; distance: number };
  target: { x: number; y: number; distance: number };
  text?: string;
  color?: string;
}

export interface Pose {
  x: number;
  y: number;
  turn: number;
  size: number;
  wide: number;
  tall: number;
  fade: number;
  glow: number;
  light: number;
  blur: number;
  hue: number;
  tint?: string;
  say?: string;
  note?: number;
  drop?: { x: number; color: string };
}

export const REST: Pose = {
  x: 0,
  y: 0,
  turn: 0,
  size: 1,
  wide: 1,
  tall: 1,
  fade: 1,
  glow: 0,
  light: 1,
  blur: 0,
  hue: 0,
};

const LIMITS: Record<string, [number, number]> = {
  x: [-4000, 4000],
  y: [-4000, 4000],
  turn: [-36000, 36000],
  size: [0, 8],
  wide: [0, 6],
  tall: [0, 6],
  fade: [0, 1],
  glow: [0, 3],
  light: [0, 3],
  blur: [0, 60],
  hue: [-36000, 36000],
};

const COLOR =
  /^(?:#[0-9a-f]{3,8}|[a-z]{3,20}|(?:rgb|hsl)a?\([\d\s.,%/deg-]{3,40}\))$/i;

/** What a word handed back, checked field by field. Everything unknown is dropped. */
export function cleanPose(raw: unknown): Partial<Pose> {
  if (!raw || typeof raw !== "object") return {};
  const from = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, [lo, hi]] of Object.entries(LIMITS)) {
    const v = from[key];
    if (typeof v === "number" && Number.isFinite(v))
      out[key] = Math.max(lo, Math.min(hi, v));
  }
  if (typeof from.tint === "string" && COLOR.test(from.tint))
    out.tint = from.tint;
  if (typeof from.say === "string" || typeof from.say === "number") {
    out.say = String(from.say).slice(0, 80);
  }
  if (typeof from.note === "number" && Number.isFinite(from.note)) {
    out.note = Math.max(24, Math.min(100, Math.round(from.note)));
  }
  const drop = from.drop as Record<string, unknown> | undefined;
  if (drop && typeof drop === "object") {
    out.drop = {
      x:
        typeof drop.x === "number" && Number.isFinite(drop.x)
          ? Math.max(-600, Math.min(600, drop.x))
          : 0,
      color:
        typeof drop.color === "string" && COLOR.test(drop.color)
          ? drop.color
          : "#e8a63a",
    };
  }
  return out as Partial<Pose>;
}

/** Runs inside the worker. Kept as text: it never executes on the page. */
const WORKER_HEAD = `
"use strict";
for (const k of ["fetch","XMLHttpRequest","WebSocket","WebSocketStream","WebTransport","EventSource","importScripts","indexedDB","caches","Worker","SharedWorker","BroadcastChannel","RTCPeerConnection","Notification"]) {
  try { Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false }); } catch {}
}
const random = (n) => { const s = Math.sin((n + 1) * 12.9898) * 43758.5453; return s - Math.floor(s); };
const memories = new Map();
const run = (id, key, input) => {
  let memory = memories.get(key);
  if (!memory || input.t === 0) memories.set(key, (memory = {}));
  return words[id]({ ...input, memory, random });
};
let port = null;
const answer = (msg) => {
  const out = [];
  for (const job of msg.jobs) {
    try { out.push({ key: job.key, pose: run(job.id, job.key, job.input) }); }
    catch (e) { out.push({ key: job.key, error: String((e && e.message) || e) }); }
  }
  try { port.postMessage({ n: msg.n, out }); }
  catch (e) { port.postMessage({ n: msg.n, out: msg.jobs.map((j) => ({ key: j.key, error: "gave back something that isn't plain data" })) }); }
};
self.onmessage = (e) => { if (!port && e.ports[0]) { port = e.ports[0]; port.onmessage = (m) => answer(m.data); port.postMessage({ ready: true }); } };
`;

export function workerSource(words: WordSpec[]): string {
  const body = words
    .map((w) => `${JSON.stringify(w.id)}: (${w.source}\n)`)
    .join(",\n");
  return `${WORKER_HEAD}\nconst words = {\n${body}\n};`;
}

const FRAME = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:"><script>
const workers = new Map();
addEventListener("message", (e) => {
  const { open, close, source } = e.data || {};
  if (open) {
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const w = new Worker(url);
    workers.set(open, w);
    w.onerror = (err) => { err.preventDefault(); parent.postMessage({ sketch: true, broke: open, why: err.message || "didn't make sense as code" }, "*"); };
    w.postMessage(0, [e.ports[0]]);
  }
  if (close) { workers.get(close)?.terminate(); workers.delete(close); }
});
parent.postMessage({ sketch: true, up: true }, "*");
</script>`;

export interface Job {
  id: string;
  key: string;
  input: WordInput;
}
export interface JobResult {
  key: string;
  pose?: Partial<Pose>;
  error?: string;
}

interface Pack {
  id: string;
  port: MessagePort | null;
  ready: Promise<void>;
  close: () => void;
  waiting: Map<
    number,
    {
      done: (out: JobResult[]) => void;
      fail: (e: Error) => void;
      timer: number;
    }
  >;
  dead: string | null;
}

const STUCK_MS = 500;

export class Sandbox {
  private frame: HTMLIFrameElement | null = null;
  private frameUp: Promise<boolean>;
  private packs = new Map<string, Pack>();
  private packOf = new Map<string, string>();
  private n = 0;
  private breakListeners = new Map<string, (why: string) => void>();

  /**
   * `bareWorkers` lets words run in a plain worker when the frame can't start. Only for hosts whose
   * own content policy already blocks the network.
   */
  constructor(private opts: { bareWorkers?: boolean } = {}) {
    this.frameUp = this.startFrame();
  }

  private startFrame(): Promise<boolean> {
    return new Promise((resolve) => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.hidden = true;
      frame.title = "word sandbox";
      const give = window.setTimeout(() => resolve(false), 2500);
      window.addEventListener("message", (e) => {
        if (e.source !== frame.contentWindow || !e.data?.sketch) return;
        if (e.data.up) {
          window.clearTimeout(give);
          resolve(true);
        }
        if (e.data.broke)
          this.breakListeners.get(e.data.broke)?.(String(e.data.why));
      });
      frame.srcdoc = FRAME;
      this.frame = frame;
      document.body.appendChild(frame);
    });
  }

  private shipped: Promise<void> | null = null;

  /** The words every table starts with, loaded once however many tables share this sandbox. */
  loadShipped(): Promise<void> {
    return (this.shipped ??= this.load("shipped", BUILTIN_WORDS));
  }

  /** Where words are running, for telling the person the truth about it. */
  async kind(): Promise<"frame" | "worker" | "none"> {
    if (await this.frameUp) return "frame";
    return this.opts.bareWorkers ? "worker" : "none";
  }

  /** Loads a set of words into their own worker. Rejects when the code doesn't parse. */
  async load(packId: string, words: WordSpec[]): Promise<void> {
    this.unload(packId);
    const { port1, port2 } = new MessageChannel();
    const source = workerSource(words);
    const inFrame = await this.frameUp;
    if (!inFrame && !this.opts.bareWorkers)
      throw new Error("the sandbox couldn't start");

    const pack: Pack = {
      id: packId,
      port: port1,
      ready: Promise.resolve(),
      close: () => undefined,
      waiting: new Map(),
      dead: null,
    };
    pack.ready = new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(
        () => reject(new Error("took too long to start")),
        3000,
      );
      const broke = (why: string) => {
        window.clearTimeout(timer);
        reject(new Error(why.replace(/^Uncaught /, "")));
      };
      port1.onmessage = (e) => {
        if (e.data?.ready) {
          window.clearTimeout(timer);
          resolve();
          return;
        }
        const job = pack.waiting.get(e.data?.n);
        if (!job) return;
        pack.waiting.delete(e.data.n);
        window.clearTimeout(job.timer);
        const out: JobResult[] = [];
        for (const r of Array.isArray(e.data.out) ? e.data.out : []) {
          out.push(
            typeof r?.error === "string"
              ? { key: String(r.key), error: r.error.slice(0, 200) }
              : { key: String(r?.key), pose: cleanPose(r?.pose) },
          );
        }
        job.done(out);
      };
      if (inFrame) {
        this.breakListeners.set(packId, broke);
        this.frame!.contentWindow!.postMessage({ open: packId, source }, "*", [
          port2,
        ]);
        pack.close = () =>
          this.frame!.contentWindow?.postMessage({ close: packId }, "*");
      } else {
        const url = URL.createObjectURL(
          new Blob([source], { type: "text/javascript" }),
        );
        const worker = new Worker(url);
        worker.onerror = (e) => {
          e.preventDefault();
          broke(e.message || "didn't make sense as code");
        };
        worker.postMessage(0, [port2]);
        pack.close = () => worker.terminate();
      }
    });
    this.packs.set(packId, pack);
    try {
      await pack.ready;
    } catch (e) {
      this.unload(packId);
      throw e;
    }
    for (const w of words) this.packOf.set(w.id, packId);
  }

  unload(packId: string): void {
    const pack = this.packs.get(packId);
    if (!pack) return;
    pack.close();
    pack.port?.close();
    for (const job of pack.waiting.values()) {
      window.clearTimeout(job.timer);
      job.fail(new Error("stopped"));
    }
    this.packs.delete(packId);
    this.breakListeners.delete(packId);
    for (const [word, p] of this.packOf)
      if (p === packId) this.packOf.delete(word);
  }

  has(wordId: string): boolean {
    return this.packOf.has(wordId);
  }

  /** Runs jobs, grouped by worker. A worker that stops answering is ended and its jobs report why. */
  async run(jobs: Job[]): Promise<JobResult[]> {
    const groups = new Map<Pack, Job[]>();
    const results: JobResult[] = [];
    for (const job of jobs) {
      const pack = this.packs.get(this.packOf.get(job.id) ?? "");
      if (!pack) {
        results.push({ key: job.key, error: "not loaded" });
        continue;
      }
      const list = groups.get(pack);
      if (list) list.push(job);
      else groups.set(pack, [job]);
    }
    await Promise.all(
      [...groups].map(
        ([pack, list]) =>
          new Promise<void>((resolve) => {
            const n = ++this.n;
            const fail = (e: Error) => {
              for (const job of list)
                results.push({ key: job.key, error: e.message });
              resolve();
            };
            const timer = window.setTimeout(
              () => {
                pack.waiting.delete(n);
                this.unload(pack.id);
                fail(new Error("got stuck in a loop, so it was stopped"));
              },
              STUCK_MS + list.length * 2,
            );
            pack.waiting.set(n, {
              done: (out) => (results.push(...out), resolve()),
              fail,
              timer,
            });
            pack.port!.postMessage({ n, jobs: list });
          }),
      ),
    );
    return results;
  }
}

/** Plays a word through once with nobody watching, for ghosts and for checking a model's work. */
export async function rehearse(
  sandbox: Sandbox,
  word: WordSpec,
  input: Partial<WordInput>,
  frames = 40,
): Promise<{ poses: Partial<Pose>[]; error?: string }> {
  const lasts = Math.max(0.3, word.stays ? 2.4 : word.lasts);
  const key = `rehearse:${word.id}:${Math.random()}`;
  const jobs: Job[] = Array.from({ length: frames }, (_, i) => ({
    id: word.id,
    key,
    input: {
      ...blankInput(),
      ...input,
      t: (i / (frames - 1)) * lasts,
      frame: i,
    },
  }));
  const out = await sandbox.run(jobs);
  const bad = out.find((r) => r.error);
  return {
    poses: out.map((r) => r.pose ?? {}),
    ...(bad ? { error: bad.error } : {}),
  };
}

export function blankInput(): WordInput {
  return {
    t: 0,
    frame: 0,
    amount: 0.5,
    always: false,
    count: 1,
    hour: 12,
    people: 1,
    w: 160,
    h: 160,
    mouse: { x: 120, y: 40, distance: 126 },
    target: { x: 240, y: 0, distance: 240 },
  };
}

/** Whether anything happens at all: a word that never leaves rest isn't worth keeping. */
export function doesSomething(poses: Partial<Pose>[]): boolean {
  return poses.some((p) =>
    Object.entries(p).some(([k, v]) =>
      typeof v === "number" && k in REST
        ? Math.abs(v - (REST[k as keyof Pose] as number)) > 0.01
        : v !== undefined && !(k in REST),
    ),
  );
}
