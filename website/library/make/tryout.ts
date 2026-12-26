// ABOUTME: Runs a component file in two boxes that share data in memory, as two visitors.
// ABOUTME: Powers the live preview and the checks a component has to pass before it can be published.

import { Box, type BoxManifest, type BoxPerson } from "../runtime/box";
import { readAttributes } from "../runtime/component";

const people: BoxPerson[] = [
  { pid: "visitor-a", name: "you", color: "#c0373c", isMe: false },
  { pid: "visitor-b", name: "someone else", color: "#274b9e", isMe: false },
];

export interface TryoutEvents {
  onHello?(manifest: BoxManifest): void;
  onError?(message: string): void;
  onBlocked?(what: string): void;
  onPaused?(): void;
  onSaved?(): void;
}

export class Tryout {
  manifest: BoxManifest | null = null;
  data: any = undefined;
  edits = 0;
  readonly text = ["", ""];
  private boxes: Box[];
  private presence: unknown[] = [undefined, undefined];

  constructor(hosts: HTMLElement[], source: string, events: TryoutEvents) {
    const changed = (mutate: () => void) => {
      this.edits += 1;
      mutate();
      this.send();
      events.onSaved?.();
    };
    this.boxes = hosts.map(
      (host, index) =>
        new Box(host, source, {
          onHello: (manifest) => {
            if (!this.manifest) {
              this.manifest = manifest;
              this.data = structuredClone(manifest.defaultData);
              events.onHello?.(manifest);
            }
            this.presence[index] = manifest.defaultPresence;
            this.send();
            if (manifest.countsVisits) this.boxes[index].visit();
          },
          onEdit: (mutate) => changed(() => mutate(this.data)),
          onReplace: (data) => changed(() => (this.data = data)),
          onPresence: (presence) => {
            this.presence[index] = presence;
            this.send();
          },
          onRendered: (text) => (this.text[index] = text),
          onError: events.onError,
          onBlocked: events.onBlocked,
          onPaused: events.onPaused,
        }),
    );
  }

  private send() {
    if (!this.manifest) return;
    const attrs = readAttributes(this.manifest.attributes, () => null);
    this.boxes.forEach((box, me) => {
      const everyone = people.map((person, index) => ({
        ...person,
        isMe: index === me,
        presence: this.presence[index],
      }));
      box.send({ data: this.data, everyone, me: everyone[me], attrs });
    });
  }

  press(index: number) {
    this.boxes[index].press();
  }

  remove() {
    this.boxes.forEach((box) => box.remove());
  }
}

/** "yours" means the checks can't tell, so the maker tries it by hand. It doesn't block publishing. */
export type CheckState = "waiting" | "passed" | "failed" | "yours";
export interface Check {
  id: string;
  label: string;
  state: CheckState;
  detail?: string;
}

const MaxKilobytes = 40;
const TagPattern = /^[a-z][a-z0-9]*(-[a-z0-9]+)+$/;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function runChecks(
  host: HTMLElement,
  source: string,
  report: (checks: Check[]) => void,
  signal: AbortSignal,
): Promise<{ checks: Check[]; manifest: BoxManifest | null }> {
  const checks: Check[] = [
    { id: "runs", label: "It runs", state: "waiting" },
    { id: "name", label: "Its tag is under your handle", state: "waiting" },
    {
      id: "network",
      label: "It doesn't reach outside its box",
      state: "waiting",
    },
    {
      id: "settles",
      label: "It rests when nobody touches it",
      state: "waiting",
    },
    {
      id: "syncs",
      label: "A change reaches the other visitor",
      state: "waiting",
    },
    { id: "size", label: `It's under ${MaxKilobytes} KB`, state: "waiting" },
  ];
  const settle = (id: string, result: boolean | "yours", detail?: string) => {
    const check = checks.find((candidate) => candidate.id === id)!;
    check.state = result === "yours" ? result : result ? "passed" : "failed";
    check.detail = detail;
    if (!signal.aborted) report(checks.map((item) => ({ ...item })));
  };

  const kilobytes = new Blob([source]).size / 1024;
  settle("size", kilobytes < MaxKilobytes, `${kilobytes.toFixed(1)} KB`);

  let error = "";
  let blocked = "";
  let paused = false;
  const slots = [document.createElement("div"), document.createElement("div")];
  host.replaceChildren(...slots);
  const tryout = new Tryout(slots, source, {
    onError: (message) => (error ||= message),
    onBlocked: (what) => (blocked ||= what),
    onPaused: () => (paused = true),
  });

  const started = Date.now();
  while (!tryout.manifest && !error && Date.now() - started < 4000) {
    await wait(50);
  }
  await wait(300);
  const { manifest } = tryout;

  if (!manifest || error) {
    settle("runs", false, error || "It never loaded.");
    for (const id of ["name", "network", "settles", "syncs"]) {
      settle(id, false, "Fix the first one to check this.");
    }
  } else {
    settle("runs", true);
    const { tag } = manifest;
    if (!TagPattern.test(tag ?? "")) {
      settle("name", false, "A tag is your handle, a dash, then a name.");
    } else if (!tag.startsWith("you-")) {
      settle(
        "name",
        false,
        `Start it with your handle, like you-${tag.split("-").slice(1).join("-")}.`,
      );
    } else {
      settle("name", true, `<${tag}>`);
    }

    // Left alone for a moment. Anything it saves now, it saved by itself.
    const before = tryout.edits;
    await wait(1600);
    const unprompted = tryout.edits - before;
    settle(
      "settles",
      unprompted < 3 && !paused,
      unprompted < 3 && !paused
        ? undefined
        : `It saved ${tryout.edits} times in two seconds with nobody touching it.`,
    );

    // A visit counter has already saved by now. Everything else gets a press.
    const settled = tryout.edits;
    tryout.press(0);
    for (let tries = 0; tries < 20 && tryout.edits === settled; tries++) {
      await wait(100);
    }
    settle(
      "syncs",
      tryout.edits > 0 || "yours",
      tryout.edits > 0 ? undefined : "Try it in the windows above.",
    );
    settle(
      "network",
      !blocked,
      blocked ? `It tried to reach ${blocked}. The box stopped it.` : undefined,
    );
  }

  tryout.remove();
  host.replaceChildren();
  return { checks, manifest };
}
