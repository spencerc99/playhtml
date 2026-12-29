// ABOUTME: Runs an unreviewed component in a sandbox with no network and no access to the page.
// ABOUTME: The page keeps the shared data; the box only sends small edits, checked and rate limited here.

import litSource from "../../../node_modules/lit-html/lit-html.js?raw";
import innerSource from "./box-inner.js?raw";
import type { AttributeSpec } from "./component";

export interface BoxManifest {
  tag: string;
  about: string;
  attributes: Record<string, AttributeSpec>;
  defaultData: Record<string, unknown>;
  defaultPresence: unknown;
  sound: boolean;
  every: number;
  countsVisits: boolean;
}

export interface BoxPerson {
  pid: string;
  name?: string;
  color: string;
  isMe: boolean;
  presence?: unknown;
}

export interface BoxState {
  data: unknown;
  everyone: BoxPerson[];
  me: BoxPerson;
  attrs: Record<string, string | number>;
}

type EditStep = {
  path: string[];
  value?: unknown;
  remove?: true;
  call?: "push" | "splice";
  args?: unknown[];
};

export interface BoxHandlers {
  onHello(manifest: BoxManifest): void;
  /** Applies a checked edit to the shared data. */
  onEdit(mutate: (draft: any) => void): void;
  onReplace(data: unknown): void;
  onPresence?(presence: unknown): void;
  onRendered?(text: string): void;
  onError?(message: string): void;
  /** It tried to reach something outside the box. */
  onBlocked?(what: string): void;
  /** It kept writing, so its edits are no longer applied. */
  onPaused?(): void;
}

// More edits than this in the window means a runaway loop, not a person.
const MaxEdits = 60;
const EditWindowMs = 2000;
const MaxEditBytes = 8_000;
const MaxHeight = 900;
const UnsafeKeys = new Set(["__proto__", "constructor", "prototype"]);

// Only the box's own scripts carry the nonce. That keeps a component from
// running code in a frame of its own, where it could undo the box's cleanup.
const boxPolicy = (nonce: string) =>
  [
    "default-src 'none'",
    `script-src 'nonce-${nonce}' blob:`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
  ].join("; ");

const scriptText = (value: unknown) =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

// The runtime starts from a blob, because a module passes its nonce on to
// everything it imports, and the component could then import from any site.
function innerDocument(source: string, nonce: string): string {
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${boxPolicy(nonce)}">
<style>html,body{margin:0;background:transparent}body{overflow:hidden;font-size:16px;line-height:1.5}*{box-sizing:border-box}#root{width:fit-content;max-width:100%;margin:0 auto;padding:4px}</style>
<div id="root"></div>
<script nonce="${nonce}">{
  const box = ${scriptText({ litSource, source, innerSource })};
  window.__BOX__ = box;
  const start = document.createElement("script");
  start.type = "module";
  start.src = URL.createObjectURL(new Blob([box.innerSource], { type: "text/javascript" }));
  document.head.append(start);
}</script>`;
}

// Two frames deep: the outer one's policy stops the inner one from navigating
// itself to another site, which a single sandbox would allow.
function outerDocument(source: string): string {
  const nonce = crypto.randomUUID();
  return `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${boxPolicy(nonce)}; frame-src 'none'">
<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style>
<script nonce="${nonce}">addEventListener("securitypolicyviolation",(e)=>parent.postMessage({playBoxOuter:e.blockedURI||e.violatedDirective},"*"))</script>
<iframe sandbox="allow-scripts" allow="autoplay" title="component"></iframe>
<script nonce="${nonce}">document.querySelector("iframe").srcdoc=${scriptText(innerDocument(source, nonce))}</script>`;
}

function isStep(step: any): step is EditStep {
  return (
    Boolean(step) &&
    Array.isArray(step.path) &&
    step.path.length <= 8 &&
    step.path.every(
      (key: unknown) => typeof key === "string" && !UnsafeKeys.has(key),
    ) &&
    (step.call === undefined
      ? step.path.length > 0
      : (step.call === "push" || step.call === "splice") &&
        Array.isArray(step.args))
  );
}

export function replaySteps(draft: any, steps: EditStep[]): void {
  for (const step of steps) {
    const parentPath = step.call ? step.path : step.path.slice(0, -1);
    let target = draft;
    for (const key of parentPath) target = target?.[key];
    if (!target || typeof target !== "object") continue;
    if (step.call) {
      if (Array.isArray(target))
        (target as any)[step.call](...(step.args ?? []));
      continue;
    }
    const key = step.path[step.path.length - 1];
    if (step.remove) delete target[key];
    else target[key] = step.value;
  }
}

export class Box {
  readonly frame: HTMLIFrameElement;
  private edits: number[] = [];
  private paused = false;
  private greeted = false;

  constructor(
    host: HTMLElement,
    source: string,
    private handlers: BoxHandlers,
  ) {
    this.frame = document.createElement("iframe");
    this.frame.setAttribute("sandbox", "allow-scripts");
    this.frame.allow = "autoplay";
    this.frame.title = "component";
    this.frame.style.cssText =
      "display:block;width:100%;height:40px;border:0;background:transparent;color-scheme:light";
    this.frame.srcdoc = outerDocument(source);
    window.addEventListener("message", this.receive);
    host.append(this.frame);
  }

  private get inner(): Window | null {
    return (this.frame.contentWindow?.[0 as any] as unknown as Window) ?? null;
  }

  private receive = (event: MessageEvent) => {
    if (!this.frame.contentWindow) return;
    if (event.source === this.frame.contentWindow && event.data?.playBoxOuter) {
      this.handlers.onBlocked?.(String(event.data.playBoxOuter));
      return;
    }
    if (event.source !== this.inner) return;
    const message = event.data?.playBox;
    if (!message) return;
    switch (message.type) {
      case "hello":
        if (this.greeted) return;
        this.greeted = true;
        this.handlers.onHello(message.manifest);
        break;
      case "edit":
        if (
          Array.isArray(message.steps) &&
          message.steps.every(isStep) &&
          this.allow(message)
        ) {
          this.handlers.onEdit((draft) => replaySteps(draft, message.steps));
        }
        break;
      case "replace":
        if (this.allow(message)) this.handlers.onReplace(message.data);
        break;
      case "presence":
        if (this.allow(message)) this.handlers.onPresence?.(message.presence);
        break;
      case "size":
        this.frame.style.height = `${Math.min(MaxHeight, Math.max(16, Number(message.height) || 0))}px`;
        break;
      case "rendered":
        this.handlers.onRendered?.(String(message.text));
        break;
      case "blocked":
        this.handlers.onBlocked?.(String(message.what));
        break;
      case "error":
        this.handlers.onError?.(String(message.message));
        break;
    }
  };

  private allow(message: unknown): boolean {
    if (this.paused) return false;
    if (JSON.stringify(message).length > MaxEditBytes) return false;
    const now = Date.now();
    this.edits = this.edits.filter((at) => now - at < EditWindowMs);
    this.edits.push(now);
    if (this.edits.length <= MaxEdits) return true;
    this.paused = true;
    this.handlers.onPaused?.();
    return false;
  }

  send(state: BoxState): void {
    const look = getComputedStyle(this.frame);
    this.inner?.postMessage(
      {
        playBox: {
          type: "state",
          state: JSON.parse(JSON.stringify(state)),
          look: { color: look.color, font: look.fontFamily },
        },
      },
      "*",
    );
  }

  /** Tells the component that this person just arrived. */
  visit(): void {
    this.inner?.postMessage({ playBox: { type: "visit" } }, "*");
  }

  /** Presses the component's first button, for the publish checks. */
  press(): void {
    this.inner?.postMessage({ playBox: { type: "try" } }, "*");
  }

  remove(): void {
    window.removeEventListener("message", this.receive);
    this.frame.remove();
  }
}
