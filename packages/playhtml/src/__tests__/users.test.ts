// ABOUTME: Verifies user identity persistence and transport-backed discovery.
// ABOUTME: Covers cursor-disabled peers, identity updates, and multi-tab deduplication.

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  PLAYER_IDENTITY_STORAGE_KEY,
  type PlayerIdentity,
} from "@playhtml/common";
import { createUsersAPI, selectAllColors } from "../users";
import { createFakePresenceTransport } from "./presence-test-utils";

function makeIdentity(
  publicKey: string,
  color = "#123456",
  name?: string,
): PlayerIdentity {
  return { publicKey, name, playerStyle: { colorPalette: [color] } };
}

function makeUsers(identity = makeIdentity("self")) {
  const transport = createFakePresenceTransport();
  const users = createUsersAPI(identity, {
    getIdentityPeers: () => transport.peers.getPeers(),
    onIdentityPeersChange: (callback) =>
      transport.peers.subscribe("identity", callback),
  });
  return { users, transport };
}

describe("users", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("always includes self when cursors are disabled", () => {
    const { users } = makeUsers(makeIdentity("self", "#abcdef", "Me"));
    expect(users.getAll()).toEqual([
      { pid: "self", name: "Me", color: "#abcdef", isMe: true },
    ]);
  });

  it("discovers identity-only peers and notifies on remote identity changes", () => {
    const { users, transport } = makeUsers();
    const snapshots: string[][] = [];
    users.onChange((next) =>
      snapshots.push(next.map((user) => `${user.pid}:${user.name}`)),
    );

    transport.emit({
      type: "presence-sync",
      peers: { tab1: { identity: makeIdentity("remote", "#00ff00", "Alice") } },
    });
    transport.emit({
      type: "presence-changes",
      updates: {
        tab1: { identity: makeIdentity("remote", "#00ff00", "Alicia") },
      },
      removes: {},
    });

    expect(snapshots.at(-1)).toEqual(["remote:Alicia", "self:undefined"]);
  });

  it("deduplicates multiple tabs by public key", () => {
    const { users, transport } = makeUsers();
    transport.emit({
      type: "presence-sync",
      peers: {
        tab1: { identity: makeIdentity("remote", "#00ff00", "Alice") },
        tab2: { identity: makeIdentity("remote", "#00ff00", "Alice") },
      },
    });
    expect(users.getAll().filter((user) => user.pid === "remote")).toHaveLength(
      1,
    );
  });

  it("refreshes existing subscribers when another subscribes after a room change", () => {
    let peers = new Map([["remote", { identity: makeIdentity("remote") }]]);
    let changed = () => {};
    const users = createUsersAPI(makeIdentity("self"), {
      getIdentityPeers: () => peers,
      onIdentityPeersChange: (callback) => {
        changed = callback;
        return () => {};
      },
    });
    const first = vi.fn();
    users.onChange(first);
    peers = new Map();
    users.onChange(vi.fn());
    changed();
    expect(
      first.mock.lastCall?.[0].map((user: { pid: string }) => user.pid),
    ).toEqual(["self"]);
  });

  it("selects the same multi-tab identity regardless of snapshot order", () => {
    const { users, transport } = makeUsers();
    const first = { identity: makeIdentity("remote", "#00ff00", "First") };
    const last = { identity: makeIdentity("remote", "#0000ff", "Last") };
    transport.emit({ type: "presence-sync", peers: { a: first, z: last } });
    const expected = users.getAll();
    transport.emit({ type: "presence-sync", peers: { z: last, a: first } });
    expect(users.getAll()).toEqual(expected);
  });

  it("persists and emits self identity mutations", () => {
    const { users } = makeUsers();
    const changes = vi.fn();
    users.onSelfChange(changes);
    users.me.name = "Spencer";
    users.me.color = "#fedcba";
    expect(changes).toHaveBeenCalledTimes(2);
    expect(users.getIdentity()).toMatchObject({
      name: "Spencer",
      playerStyle: { colorPalette: ["#fedcba"] },
    });
    expect(
      JSON.parse(localStorage.getItem(PLAYER_IDENTITY_STORAGE_KEY)!),
    ).toEqual(users.getIdentity());
  });

  it("trims names and caps them at 32 characters", () => {
    const { users } = makeUsers();
    users.me.name = "  Spencer  ";
    expect(users.me.name).toBe("Spencer");
    users.me.name = "x".repeat(40);
    expect(users.me.name).toBe("x".repeat(32));
    expect(users.getIdentity().name).toBe("x".repeat(32));
    users.me.name = "   ";
    expect(users.me.name).toBeUndefined();
  });

  it("caps long names from peers and older saved identities", () => {
    const { users, transport } = makeUsers(
      makeIdentity("self", "#123456", ` ${"a".repeat(50)}`),
    );
    transport.emit({
      type: "presence-sync",
      peers: {
        tab1: { identity: makeIdentity("remote", "#00ff00", "b".repeat(50)) },
      },
    });
    const byPid = new Map(users.getAll().map((user) => [user.pid, user]));
    expect(byPid.get("self")?.name).toBe("a".repeat(32));
    expect(byPid.get("remote")?.name).toBe("b".repeat(32));
  });

  it("rejects colors that aren't valid CSS colors", () => {
    const supports = vi.fn((_property: string, value: string) =>
      ["tomato", "oklch(70% 0.1 200)"].includes(value),
    );
    vi.stubGlobal("CSS", { supports });
    try {
      const { users } = makeUsers();
      expect(() => {
        users.me.color = "banana";
      }).toThrow(/not a valid color/);
      expect(() => {
        users.me.color = "inherit";
      }).toThrow(/not a valid color/);
      expect(users.me.color).toBe("#123456");
      users.me.color = "tomato";
      expect(users.me.color).toBe("tomato");
      users.me.color = " oklch(70% 0.1 200) ";
      expect(users.getIdentity().playerStyle.colorPalette[0]).toBe(
        "oklch(70% 0.1 200)",
      );
      users.me.color = "hsla(0, 100%, 50%, 0.5)";
      expect(users.me.color).toBe("#ff000080");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("onChange fires on self mutation", () => {
    const { users } = makeUsers(makeIdentity("local-key"));

    const seen: Array<Array<{ pid: string; name?: string }>> = [];
    users.onChange((all) => seen.push(all));
    const before = seen.length;

    users.me.name = "spencer";

    expect(seen.length).toBeGreaterThan(before);
    expect(seen.at(-1)!.find((user) => user.pid === "local-key")?.name).toBe(
      "spencer",
    );
  });

  it("notifies onChange when the full self identity changes", () => {
    const { users } = makeUsers(makeIdentity("local-key"));
    const listener = vi.fn();
    users.onChange(listener);
    listener.mockClear();

    users.adoptIdentity({
      ...makeIdentity("local-key"),
      playerStyle: {
        colorPalette: ["#111111"],
        cursorStyle: "crosshair",
      },
    });

    expect(listener).toHaveBeenCalledOnce();
  });

  it("does not notify onChange when only cursor position changes", () => {
    const transport = createFakePresenceTransport();
    const remoteIdentity = makeIdentity("remote-key", "#abcdef");
    let cursorPresences = new Map([
      [
        "remote-key",
        {
          cursor: { x: 0, y: 0, pointer: "mouse" },
          playerIdentity: remoteIdentity,
        },
      ],
    ]);
    let notifyCursorPresences = () => {};
    const users = createUsersAPI(makeIdentity("local-key"), {
      getIdentityPeers: () => transport.peers.getPeers(),
      onIdentityPeersChange: (callback) =>
        transport.peers.subscribe("identity", callback),
      getCursorPresences: () => cursorPresences,
      onCursorPresencesChange(callback) {
        notifyCursorPresences = () => callback(cursorPresences);
        return () => {};
      },
    });
    const listener = vi.fn();
    users.onChange(listener);
    listener.mockClear();

    cursorPresences = new Map([
      [
        "remote-key",
        {
          cursor: { x: 10, y: 20, pointer: "mouse" },
          playerIdentity: remoteIdentity,
        },
      ],
    ]);
    notifyCursorPresences();

    expect(listener).not.toHaveBeenCalled();

    cursorPresences = new Map([
      [
        "remote-key",
        {
          cursor: { x: 10, y: 20, pointer: "mouse" },
          playerIdentity: makeIdentity("remote-key", "#fedcba"),
        },
      ],
    ]);
    notifyCursorPresences();

    expect(listener).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ pid: "remote-key", color: "#fedcba" }),
      ]),
    );
  });

  it("isolates throwing onChange subscribers during self mutation", () => {
    const { users } = makeUsers(makeIdentity("local-key"));
    const callbackError = new Error("onChange failed");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    let throwOnNotification = false;
    users.onChange(() => {
      if (throwOnNotification) throw callbackError;
    });
    const laterSubscriber = vi.fn();
    users.onChange(laterSubscriber);
    laterSubscriber.mockClear();
    throwOnNotification = true;

    expect(() => {
      users.me.name = "spencer";
    }).not.toThrow();

    expect(users.me.name).toBe("spencer");
    expect(laterSubscriber).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ pid: "local-key", name: "spencer" }),
      ]),
    );
    expect(consoleError).toHaveBeenCalledWith(
      "[playhtml] users change subscriber threw:",
      callbackError,
    );
  });

  it("isolates throwing onSelfChange subscribers during self mutation", () => {
    const { users } = makeUsers(makeIdentity("local-key"));
    const callbackError = new Error("onSelfChange failed");
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    users.onSelfChange(() => {
      throw callbackError;
    });
    const laterSubscriber = vi.fn();
    users.onSelfChange(laterSubscriber);

    expect(() => {
      users.me.name = "spencer";
    }).not.toThrow();

    expect(users.me.name).toBe("spencer");
    expect(laterSubscriber).toHaveBeenCalledWith(users.getIdentity());
    expect(consoleError).toHaveBeenCalledWith(
      "[playhtml] users self-change subscriber threw:",
      callbackError,
    );
  });

  it("selects unique primary colors in user order", () => {
    expect(
      selectAllColors([
        { pid: "a", color: "#111111", isMe: true },
        { pid: "b", color: "#222222", isMe: false },
        { pid: "c", color: "#111111", isMe: false },
      ]),
    ).toEqual(["#111111", "#222222"]);
  });
});

describe("users colors", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("reports older hsl and rgb colors as hex", () => {
    const { users, transport } = makeUsers(
      makeIdentity("self", "hsl(0, 100%, 50%)"),
    );
    expect(users.me.color).toBe("#ff0000");

    transport.emit({
      type: "presence-sync",
      peers: { tab1: { identity: makeIdentity("remote", "rgb(0, 128, 255)") } },
    });
    const colors = Object.fromEntries(
      users.getAll().map((user) => [user.pid, user.color]),
    );
    expect(colors).toEqual({ self: "#ff0000", remote: "#0080ff" });
  });

  describe("changes saved by another tab", () => {
    function saveFromAnotherTab(identity: PlayerIdentity) {
      const newValue = JSON.stringify(identity);
      localStorage.setItem(PLAYER_IDENTITY_STORAGE_KEY, newValue);
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: PLAYER_IDENTITY_STORAGE_KEY,
          newValue,
        }),
      );
    }

    it("takes the new name and color and keeps them on the next save", () => {
      const { users } = makeUsers(makeIdentity("self", "#111111"));
      const onSelfChange = vi.fn();
      users.onSelfChange(onSelfChange);

      saveFromAnotherTab(makeIdentity("self", "#222222", "Ana"));
      expect(users.me.name).toBe("Ana");
      expect(users.me.color).toBe("#222222");
      expect(onSelfChange).toHaveBeenCalledTimes(1);

      users.me.color = "#333333";
      expect(
        JSON.parse(localStorage.getItem(PLAYER_IDENTITY_STORAGE_KEY)!).name,
      ).toBe("Ana");
      users.destroy();
    });

    it("ignores a different person and changes after destroy", () => {
      const { users } = makeUsers(makeIdentity("self", "#111111", "Me"));
      saveFromAnotherTab(makeIdentity("other", "#222222", "Ana"));
      expect(users.me.name).toBe("Me");
      users.destroy();
      saveFromAnotherTab(makeIdentity("self", "#222222", "Ana"));
      expect(users.me.name).toBe("Me");
    });
  });
});
