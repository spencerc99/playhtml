// ABOUTME: Verifies drags are shown live but saved once, when the person lets go.
// ABOUTME: Covers takeovers, pages closing mid-drag, and drags that end without a save.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { elementHandlers, playhtml, resetPlayHTML } from "../index";
import { LIVE_GESTURE_INTERVAL_MS, LiveGestureClient } from "../liveGestures";
import { LIVE_GESTURE_CHANNEL } from "../presence-utils";
import {
  createFakePresenceTransport,
  getPresenceSocketForRoom,
  sentChannelUpdates,
  sentMessages,
} from "./presence-test-utils";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function mouse(type: string, target: EventTarget, clientX: number) {
  target.dispatchEvent(
    new MouseEvent(type, {
      clientX,
      clientY: 0,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function receive(message: object) {
  const socket = getPresenceSocketForRoom(playhtml.roomId) as any;
  socket.receive(message);
}

const showRemote = (by: string, hold: number, x: number) =>
  receive({
    type: "presence-changes",
    updates: {
      [by]: {
        [LIVE_GESTURE_CHANNEL]: {
          at: Date.now(),
          held: { "can-move:plant": [hold, { x, y: 0 }] },
        },
      },
    },
    removes: {},
  });

const endRemote = (by: string) =>
  receive({
    type: "presence-changes",
    updates: {},
    removes: { [by]: [LIVE_GESTURE_CHANNEL] },
  });

const saved = () =>
  JSON.parse(JSON.stringify(playhtml.syncedStore["can-move"]!.plant));

describe("saving a drag on release", () => {
  let plant: HTMLElement;
  let writes: number;

  beforeEach(async () => {
    await resetPlayHTML();
    document.body.innerHTML = `<div id="plant" can-move></div>`;
    plant = document.getElementById("plant")!;
    await playhtml.init({ cursors: { enabled: false } });
    const handler = elementHandlers.get("can-move")!.get("plant")!;
    handler.setData({ x: 0, y: 0 } as any);
    await flush();
    writes = 0;
    const save = handler.onChange;
    handler.onChange = (data) => {
      writes += 1;
      save(data);
    };
  });

  afterEach(async () => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    await resetPlayHTML();
  });

  it("shows each step but saves only the last", async () => {
    mouse("mousedown", plant, 0);
    for (let x = 1; x <= 30; x += 1) mouse("mousemove", document, x);
    expect(plant.style.transform).toBe("translate(30px, 0px)");
    expect(writes).toBe(0);
    expect(saved()).toEqual({ x: 0, y: 0 });

    await new Promise((r) => setTimeout(r, LIVE_GESTURE_INTERVAL_MS * 1.5));
    const socket = getPresenceSocketForRoom(playhtml.roomId);
    expect(
      (sentChannelUpdates(socket, LIVE_GESTURE_CHANNEL).at(-1) as any).held,
    ).toEqual({ "can-move:plant": [1, { x: 30, y: 0 }] });

    mouse("mouseup", document, 30);
    await flush();
    expect(writes).toBe(1);
    expect(saved()).toEqual({ x: 30, y: 0 });
    expect(sentMessages(socket).at(-1)).toMatchObject({
      type: "presence-clear",
      channel: LIVE_GESTURE_CHANNEL,
    });
  });

  it("saves an unfinished drag when the page closes", () => {
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    window.dispatchEvent(new Event("pagehide"));
    expect(saved()).toEqual({ x: 12, y: 0 });
  });

  it("stops my drag, unsaved, when someone else takes the element", async () => {
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    showRemote("friend", 2, 50);
    expect(plant.style.transform).toBe("translate(50px, 0px)");

    mouse("mousemove", document, 20);
    mouse("mouseup", document, 20);
    await flush();
    expect(writes).toBe(0);
    expect(plant.style.transform).toBe("translate(50px, 0px)");
  });

  it("takes an element someone else is dragging by using a higher hold", () => {
    showRemote("friend", 4, 50);
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 5);
    expect(plant.style.transform).toBe("translate(55px, 0px)");
    showRemote("friend", 4, 60);
    expect(plant.style.transform).toBe("translate(55px, 0px)");
  });

  it("holds the released position until its save arrives", async () => {
    showRemote("friend", 1, 50);
    endRemote("friend");
    expect(plant.style.transform).toBe("translate(50px, 0px)");
    elementHandlers
      .get("can-move")!
      .get("plant")!
      .setData({ x: 52, y: 0 } as any);
    await flush();
    expect(plant.style.transform).toBe("translate(52px, 0px)");
  });

  it("goes back to the saved position when a drag ends without a save", () => {
    vi.useFakeTimers();
    showRemote("friend", 1, 50);
    endRemote("friend");
    vi.advanceTimersByTime(1_000);
    expect(plant.style.transform).toBe("translate(0px, 0px)");
  });

  it("keeps saving every step for a custom drag that doesn't opt in", async () => {
    for (const saveOnRelease of [undefined, true]) {
      const id = `dial-${saveOnRelease}`;
      const el = document.createElement("div");
      el.id = id;
      document.body.append(el);
      const seen: number[] = [];
      playhtml.register(el, {
        defaultData: { clicks: 0 },
        saveOnRelease,
        onDrag: (_e, { setData }) =>
          setData((draft) => {
            draft.clicks += 1;
          }),
        update: ({ data }) => void seen.push(data.clicks),
      });
      await flush();
      const read = () => (playhtml.syncedStore["can-play"] as any)[id].clicks;
      mouse("mousedown", el, 0);
      for (let i = 0; i < 3; i += 1) mouse("mousemove", document, i);
      expect(read()).toBe(saveOnRelease ? 0 : 3);
      mouse("mouseup", document, 0);
      expect(read()).toBe(3);
    }
  });
});

describe("LiveGestureClient", () => {
  it("agrees on one holder when two people grab at the same moment", () => {
    const changes: Array<string | undefined> = [];
    const transport = Object.assign(createFakePresenceTransport(), {
      connectionId: "m",
    });
    const client = new LiveGestureClient({
      transport: transport as any,
      onChange: (_key, gesture) => changes.push(gesture?.by),
    });
    const send = (by: string) =>
      transport.emit({
        type: "presence-changes",
        updates: {
          [by]: {
            [LIVE_GESTURE_CHANNEL]: { at: Date.now(), held: { k: [1, {}] } },
          },
        },
        removes: {},
      });
    client.update("k", {});
    send("a");
    expect(client.isTakenFromMe("k")).toBe(false);
    send("z");
    expect(client.isTakenFromMe("k")).toBe(true);
    expect(changes).toEqual(["a", "z"]);
    client.destroy();
  });

  it("refuses data too big to show live", () => {
    const transport = Object.assign(createFakePresenceTransport(), {
      connectionId: "m",
    });
    const client = new LiveGestureClient({
      transport: transport as any,
      onChange: () => {},
    });
    expect(client.update("k", { text: "x".repeat(4_000) })).toBe(false);
    expect(transport.updates).toEqual([]);
    client.destroy();
  });
});
