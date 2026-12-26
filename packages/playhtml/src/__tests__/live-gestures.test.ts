// ABOUTME: Verifies drags are shown live but saved once, when the person lets go.
// ABOUTME: Covers several people dragging at once, pages closing mid-drag, and drags that end without a save.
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

const showRemote = (by: string, x: number) =>
  receive({
    type: "presence-changes",
    updates: {
      [by]: {
        [LIVE_GESTURE_CHANNEL]: { "can-move:plant": { x } },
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
    expect(sentChannelUpdates(socket, LIVE_GESTURE_CHANNEL).at(-1)).toEqual({
      "can-move:plant": { x: 30 },
    });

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

  it("pulls back and forth when two people drag it", async () => {
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    showRemote("friend", -20);
    expect(plant.style.transform).toBe("translate(-20px, 0px)");
    // My next step starts from where the friend pulled it.
    mouse("mousemove", document, 15);
    expect(plant.style.transform).toBe("translate(-17px, 0px)");
    showRemote("friend", -30);
    expect(plant.style.transform).toBe("translate(-30px, 0px)");
    expect(writes).toBe(0);

    mouse("mouseup", document, 15);
    await flush();
    expect(saved()).toEqual({ x: -30, y: 0 });
    expect(plant.style.transform).toBe("translate(-30px, 0px)");
  });

  it("ignores an old step that is sent again", () => {
    showRemote("friend", 5);
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 7);
    showRemote("friend", 5);
    expect(plant.style.transform).toBe("translate(12px, 0px)");
  });

  it("pulls from the newest step inside can-move-bounds too", async () => {
    const box = document.createElement("div");
    box.id = "box";
    const size = { clientWidth: 1000, clientHeight: 1000 };
    for (const [name, value] of Object.entries(size)) {
      Object.defineProperty(box, name, { value });
    }
    document.body.append(box);
    plant.setAttribute("can-move-bounds", "box");
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 100);
    showRemote("friend", 40);
    mouse("mousemove", document, 110);
    expect(plant.style.transform).toBe("translate(50px, 0px)");
  });

  it("keeps other people's changes to fields the drag didn't touch", async () => {
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    elementHandlers
      .get("can-move")!
      .get("plant")!
      .onChange({ x: 0, y: 40 } as any);
    await flush();
    expect(plant.style.transform).toBe("translate(12px, 40px)");
    mouse("mouseup", document, 12);
    expect(saved()).toEqual({ x: 12, y: 40 });
  });

  it("holds the released position until its save arrives", async () => {
    showRemote("friend", 50);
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
    showRemote("friend", 50);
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
  it("takes turns between two people whose steps arrive together", () => {
    const shown: unknown[] = [];
    const transport = Object.assign(createFakePresenceTransport(), {
      connectionId: "m",
    });
    const client = new LiveGestureClient({
      transport: transport as any,
      onChange: (_key, fields) => shown.push(fields?.x),
    });
    for (let step = 1; step <= 4; step += 1) {
      const pull = (x: number) => ({
        [LIVE_GESTURE_CHANNEL]: { k: { x } },
      });
      transport.emit({
        type: "presence-changes",
        updates: { a: pull(-step), z: pull(step) },
        removes: {},
      } as any);
    }
    expect(shown).toEqual([-1, 2, -3, 4]);
    client.destroy();
  });

  it("shares the sending pace between people dragging the same element", () => {
    vi.useFakeTimers();
    const transport = Object.assign(createFakePresenceTransport(), {
      connectionId: "m",
    });
    const client = new LiveGestureClient({
      transport: transport as any,
      onChange: () => {},
    });
    const sentInOneSecond = () => {
      const before = transport.updates.length;
      for (let ms = 0; ms < 1_000; ms += 10) {
        client.update("k", { x: 0 }, { x: ms + 1 });
        vi.advanceTimersByTime(10);
      }
      return transport.updates.length - before;
    };
    const alone = sentInOneSecond();
    expect(alone).toBeGreaterThanOrEqual(19);
    transport.emit({
      type: "presence-changes",
      updates: { friend: { [LIVE_GESTURE_CHANNEL]: { k: { x: 5 } } } },
      removes: {},
    } as any);
    expect(sentInOneSecond()).toBeLessThanOrEqual(alone / 2 + 1);
    client.destroy();
    vi.useRealTimers();
  });

  it("refuses data too big to show live", () => {
    const transport = Object.assign(createFakePresenceTransport(), {
      connectionId: "m",
    });
    const client = new LiveGestureClient({
      transport: transport as any,
      onChange: () => {},
    });
    const big = { text: "x".repeat(4_000) };
    expect(client.update("k", { text: "" }, big)).toBe(false);
    expect(transport.updates).toEqual([]);
    client.destroy();
  });
});
