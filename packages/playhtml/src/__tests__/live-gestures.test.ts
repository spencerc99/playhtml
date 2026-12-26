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

/** What a friend sends after pulling the plant `moved` px since they grabbed it. */
const showRemote = (
  by: string,
  step: number,
  moved: number,
  { holding = 1, from = 0, others }: any = {},
) =>
  receive({
    type: "presence-changes",
    updates: {
      [by]: {
        [LIVE_GESTURE_CHANNEL]: {
          at: Date.now(),
          held: {
            "can-move:plant": [
              holding,
              { x: from },
              [step, { x: moved }],
              ...(others ? [others] : []),
            ],
          },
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
    ).toEqual({ "can-move:plant": [1, { x: 0 }, [30, { x: 30 }]] });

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

  it("adds up everyone's movement when several people drag it", async () => {
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    showRemote("friend", 1, -20);
    expect(plant.style.transform).toBe("translate(-8px, 0px)");
    mouse("mousemove", document, 15);
    expect(plant.style.transform).toBe("translate(-5px, 0px)");
    showRemote("friend", 2, -30);
    showRemote("third", 1, 100);
    expect(plant.style.transform).toBe("translate(85px, 0px)");
    expect(writes).toBe(0);
  });

  it("adds up movement inside can-move-bounds too", async () => {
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
    showRemote("friend", 1, 40);
    mouse("mousemove", document, 110);
    expect(plant.style.transform).toBe("translate(150px, 0px)");
  });

  it("keeps a pull that undoes mine exactly", () => {
    mouse("mousedown", plant, 0);
    showRemote("friend", 1, 5);
    mouse("mousemove", document, 7);
    expect(plant.style.transform).toBe("translate(12px, 0px)");
    showRemote("friend", 2, -2);
    expect(plant.style.transform).toBe("translate(5px, 0px)");
  });

  it("keeps my pull after I let go while a friend still drags", async () => {
    const socket = getPresenceSocketForRoom(playhtml.roomId);
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    showRemote("friend", 1, 3);
    mouse("mouseup", document, 12);
    await flush();
    expect(saved()).toEqual({ x: 15, y: 0 });
    // Still sending it, because the friend hasn't passed it on yet.
    expect(
      (sentChannelUpdates(socket, LIVE_GESTURE_CHANNEL).at(-1) as any).held[
        "can-move:plant"
      ][0],
    ).toBe(0);

    const { connectionId } = socket as any;
    const me = String((socket as any).id ?? connectionId ?? "").slice(0, 8);
    showRemote("friend", 2, 8, { others: { [me]: [1, { x: 12 }] } });
    expect(sentMessages(socket).at(-1)).toMatchObject({
      type: "presence-clear",
    });
    expect(plant.style.transform).toBe("translate(20px, 0px)");
  });

  it("passes on a friend's pull after they let go", async () => {
    const socket = getPresenceSocketForRoom(playhtml.roomId);
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    showRemote("friend", 4, 30, { holding: 0 });
    await new Promise((r) => setTimeout(r, LIVE_GESTURE_INTERVAL_MS * 1.5));
    expect(
      (sentChannelUpdates(socket, LIVE_GESTURE_CHANNEL).at(-1) as any).held[
        "can-move:plant"
      ][3],
    ).toEqual({ friend: [4, { x: 30 }] });
    endRemote("friend");
    expect(plant.style.transform).toBe("translate(42px, 0px)");
    mouse("mouseup", document, 12);
    await flush();
    expect(saved()).toEqual({ x: 42, y: 0 });
  });

  it("saves the combined result when both let go at the same moment", async () => {
    mouse("mousedown", plant, 0);
    mouse("mousemove", document, 12);
    showRemote("friend", 1, 30);
    mouse("mouseup", document, 12);
    showRemote("friend", 2, 40, { holding: 0 });
    await flush();
    expect(saved()).toEqual({ x: 52, y: 0 });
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
  /** People on one element whose messages arrive only when `sync` runs. */
  function makePeople(ids: string[]) {
    const people = ids.map((id) => {
      const transport = Object.assign(createFakePresenceTransport(), {
        connectionId: id,
      });
      const saves: unknown[] = [];
      const client: LiveGestureClient = new LiveGestureClient({
        transport: transport as any,
        onChange: () => {},
        onLetGoTogether: (key) => saves.push(client.getFields(key)),
      });
      return { id, transport, client, saves };
    });
    const sync = () => {
      for (const from of people) {
        const values = from.transport.updates.splice(0);
        const cleared = from.transport.clears.splice(0).length > 0;
        for (const to of people) {
          if (to === from) continue;
          for (const { channel, value } of values) {
            to.transport.emit({
              type: "presence-changes",
              updates: { [from.id]: { [channel]: value } },
              removes: {},
            } as any);
          }
          if (cleared) {
            to.transport.emit({
              type: "presence-changes",
              updates: {},
              removes: { [from.id]: [LIVE_GESTURE_CHANNEL] },
            } as any);
          }
        }
      }
    };
    return { people, sync };
  }

  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("ends up the same for everyone, whatever order people pull and let go", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let round = 0; round < 60; round += 1) {
      const { people, sync } = makePeople(["m", "a", "z"]);
      const total = { x: 1 };
      people[0].client.update("k", { x: 0 }, { x: 1 });
      sync();
      for (let turn = 0; turn < 40; turn += 1) {
        const person = people[Math.floor(random() * people.length)];
        // The first person always holds on, so this stays one long tug.
        if (random() < 0.15 && person !== people[0]) {
          person.client.end("k");
        } else {
          const by = Math.round(random() * 20 - 10);
          const now = (person.client.getFields("k") ?? { x: 0 }) as any;
          person.client.update("k", now, { x: now.x + by });
          total.x += by;
        }
        vi.advanceTimersByTime(LIVE_GESTURE_INTERVAL_MS);
        if (random() < 0.6) sync();
      }
      for (let i = 0; i < 6; i += 1) {
        vi.advanceTimersByTime(LIVE_GESTURE_INTERVAL_MS);
        sync();
      }
      for (const { client } of people) {
        expect(client.getFields("k")).toEqual(total);
      }
      for (const { client } of people) client.destroy();
    }
  });

  it("saves one shared result when everyone lets go together", () => {
    const { people, sync } = makePeople(["a", "m", "z"]);
    people.forEach(({ client }, i) =>
      client.update("k", { x: 0 }, { x: 10 ** i }),
    );
    sync();
    people.forEach(({ client }, i) => {
      const now = client.getFields("k") as any;
      client.update("k", now, { x: now.x + 10 ** i });
      client.end("k");
    });
    for (let i = 0; i < 6; i += 1) {
      vi.advanceTimersByTime(LIVE_GESTURE_INTERVAL_MS);
      sync();
    }
    for (const { client, saves } of people) {
      expect(saves.at(-1)).toEqual({ x: 222 });
      expect(client.getFields("k")).toBeUndefined();
      client.destroy();
    }
  });

  it("uses the latest value for fields that aren't numbers", () => {
    const { people, sync } = makePeople(["a", "z"]);
    const [a, z] = people;
    a.client.update("k", { mood: "ok", x: 0 }, { mood: "glad", x: 1 });
    sync();
    z.client.update("k", { mood: "glad", x: 1 }, { mood: "sad", x: 3 });
    sync();
    for (const { client } of people) {
      expect(client.getFields("k")).toEqual({ mood: "sad", x: 3 });
      client.destroy();
    }
  });

  it("refuses data too big to show live", () => {
    const transport = Object.assign(createFakePresenceTransport(), {
      connectionId: "m",
    });
    const client = new LiveGestureClient({
      transport: transport as any,
      onChange: () => {},
      onLetGoTogether: () => {},
    });
    const big = { text: "x".repeat(4_000) };
    expect(client.update("k", { text: "" }, big)).toBe(false);
    expect(transport.updates).toEqual([]);
    client.destroy();
  });
});
