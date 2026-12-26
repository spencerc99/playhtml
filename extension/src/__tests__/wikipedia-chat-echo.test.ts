// ABOUTME: Tests the Wikipedia chat echo de-duplication and follower link-click filter.
// ABOUTME: Echoes show each message once; only plain left clicks are delayed for followers.

import { describe, expect, it } from "vitest";
import {
  createChatEchoTracker,
  isPlainPrimaryClick,
} from "../custom-sites/wikipedia";

function chatPresence(id: string, text: string) {
  return { chat: { id, text, ts: 1 } };
}

/** A tracker in a room where only these people were here before each update. */
function trackerWith(...pids: string[]) {
  return createChatEchoTracker((pid) => pids.includes(pid));
}

describe("createChatEchoTracker", () => {
  it("does not echo messages that people already held when they appeared", () => {
    const here = new Set<string>();
    const take = createChatEchoTracker((pid) => here.has(pid));
    const holding = new Map([["peer-a", chatPresence("m1", "hello")]]);
    expect(take(holding)).toEqual([]);
    here.add("peer-a");
    expect(take(holding)).toEqual([]);
    expect(
      take(new Map([["peer-a", chatPresence("m2", "live")]])),
    ).toHaveLength(1);
  });

  it("echoes a new message once even when later batches still carry it", () => {
    const take = trackerWith("peer-a", "peer-b");
    const batch = new Map([["peer-b", chatPresence("m2", "hi there")]]);
    expect(take(batch).map(({ pid, text }) => ({ pid, text }))).toEqual([
      { pid: "peer-b", text: "hi there" },
    ]);

    const nextBatch = new Map([
      ["peer-a", chatPresence("m3", "new from a")],
      ["peer-b", chatPresence("m2", "hi there")],
    ]);
    expect(take(nextBatch).map(({ pid, text }) => ({ pid, text }))).toEqual([
      { pid: "peer-a", text: "new from a" },
    ]);
  });

  it("does not echo an earlier message again when a peer's presence goes back to it", () => {
    const take = trackerWith("peer-a");
    const one = (id: string, text: string) =>
      take(new Map([["peer-a", chatPresence(id, text)]])).map(
        ({ text }) => text,
      );

    expect(one("m1", "first")).toEqual(["first"]);
    expect(one("m2", "second")).toEqual(["second"]);
    expect(one("m1", "first")).toEqual([]);
  });

  it("ignores malformed chat presence", () => {
    const take = trackerWith("peer-a");
    expect(
      take(new Map<string, unknown>([["peer-a", { chat: { text: "no id" } }]])),
    ).toEqual([]);
  });
});

describe("isPlainPrimaryClick", () => {
  const plain = {
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
  };

  it("accepts a plain left click", () => {
    expect(isPlainPrimaryClick(plain)).toBe(true);
  });

  it("leaves modified and non-primary clicks to the browser", () => {
    expect(isPlainPrimaryClick({ ...plain, metaKey: true })).toBe(false);
    expect(isPlainPrimaryClick({ ...plain, ctrlKey: true })).toBe(false);
    expect(isPlainPrimaryClick({ ...plain, shiftKey: true })).toBe(false);
    expect(isPlainPrimaryClick({ ...plain, altKey: true })).toBe(false);
    expect(isPlainPrimaryClick({ ...plain, button: 1 })).toBe(false);
  });
});
