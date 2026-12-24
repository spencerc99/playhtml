// ABOUTME: Tests following someone between Wikipedia articles.
// ABOUTME: Covers where the follower goes next and when a follow counts as lost.
// @vitest-environment-options {"url":"https://en.wikipedia.org/wiki/Cat"}

import type { PresenceAPI } from "@playhtml/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FollowManager } from "../features/FollowManager";
import {
  findFollowDestination,
  isSameArticle,
} from "../features/followDestination";

const WIKI = "https://en.wikipedia.org/wiki/";
const lobbyPage = (name: string) => ({
  url: WIKI + name,
  title: name,
  color: "#4a9a8a",
  visible: true,
});

function find(signals: Partial<Parameters<typeof findFollowDestination>[0]>) {
  return findFollowDestination({
    target: undefined,
    lobbyPage: null,
    lastNav: null,
    herePaths: [WIKI + "Cat"],
    ...signals,
  });
}

function here(fields: object = {}) {
  return { cursor: null, isMe: false, ...fields } as any;
}

describe("findFollowDestination", () => {
  it("follows a clicked link while the person is still on the page", () => {
    const navigatingTo = { url: WIKI + "Dog", title: "dogs" };
    expect(find({ target: here({ navigatingTo }) })).toEqual(navigatingTo);
  });

  it("finds someone who left without clicking a link through the lobby", () => {
    expect(find({ lobbyPage: lobbyPage("Dog") })?.url).toBe(WIKI + "Dog");
  });

  it("prefers the page they are on now over the link they clicked", () => {
    const lastNav = { url: WIKI + "Dog", title: "dogs" };
    expect(find({ lastNav })?.url).toBe(WIKI + "Dog");
    expect(find({ lastNav, lobbyPage: lobbyPage("Sun") })?.url).toBe(
      WIKI + "Sun",
    );
  });

  it("follows to a new tab only once this one is out of focus", () => {
    const page = lobbyPage("Dog");
    expect(find({ target: here(), lobbyPage: page })).toBeNull();
    expect(find({ target: here({ focused: true }), lobbyPage: page })).toBeNull();
    expect(
      find({ target: here({ focused: false }), lobbyPage: page })?.url,
    ).toBe(WIKI + "Dog");
  });

  it("stays put for sections of this page and the link that led here", () => {
    const navigatingTo = { url: WIKI + "Cat#Senses", title: "Senses" };
    expect(find({ target: here({ navigatingTo }) })).toBeNull();
    expect(
      find({
        lobbyPage: lobbyPage("Felis_catus"),
        herePaths: [WIKI + "Cat", WIKI + "Felis_catus"],
      }),
    ).toBeNull();
  });

  it("never opens an address outside this Wikipedia", () => {
    for (const url of [
      "https://example.com/wiki/Dog",
      "javascript:alert(1)//wiki/Dog",
      "https://en.wikipedia.org/w/index.php",
      42 as unknown as string,
    ]) {
      const navigatingTo = { url, title: "Dog" };
      expect(find({ target: here({ navigatingTo }) })).toBeNull();
    }
  });
});

describe("isSameArticle", () => {
  it("ignores sections and percent-encoding", () => {
    expect(isSameArticle(WIKI + "Caf%C3%A9#History", WIKI + "Café")).toBe(true);
    expect(isSameArticle(WIKI + "Cat", WIKI + "Dog")).toBe(false);
  });
});

function fakePresence(views: Map<string, any>) {
  return {
    setMyPresence: vi.fn(),
    getPresences: () => views,
    onPresenceChange: vi.fn(() => () => {}),
    getMyIdentity: () => ({ publicKey: "me" }),
  } as unknown as PresenceAPI & { setMyPresence: ReturnType<typeof vi.fn> };
}

describe("FollowManager", () => {
  let manager: FollowManager;
  let room: Map<string, any>;
  let lobby: Map<string, any>;
  let presence: ReturnType<typeof fakePresence>;

  const lastFollowing = () =>
    presence.setMyPresence.mock.calls
      .filter(([channel]) => channel === "following")
      .at(-1)?.[1];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("scrollTo", vi.fn());
    room = new Map();
    lobby = new Map();
    presence = fakePresence(room);
    sessionStorage.setItem(
      "playhtml-follow-target",
      JSON.stringify({ publicKey: "ada", color: "#4a9a8a", url: WIKI + "Cat" }),
    );
    manager = new FollowManager(presence, fakePresence(lobby));
  });

  afterEach(() => {
    manager.destroy();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    sessionStorage.clear();
  });

  it("keeps the follow while the other person's page is still loading", () => {
    manager.init();
    expect(lastFollowing()).toBe("ada");
    vi.advanceTimersByTime(10_000);
    room.set("ada", here());
    vi.advanceTimersByTime(60_000);
    expect(lastFollowing()).toBe("ada");
  });

  it("gives up on someone who never turns up", () => {
    manager.init();
    vi.advanceTimersByTime(16_000);
    expect(lastFollowing()).toBeNull();
  });

  it("waits longer while they are elsewhere on Wikipedia", () => {
    lobby.set("ada", { online: true });
    manager.init();
    vi.advanceTimersByTime(30_000);
    expect(lastFollowing()).toBe("ada");
    vi.advanceTimersByTime(40_000);
    expect(lastFollowing()).toBeNull();
  });

  it.each([
    ["without clicking a link", undefined],
    ["by clicking a link", { url: WIKI + "Dog", title: "Dog" }],
  ])(
    "cancels the countdown when they left %s and then leave that article",
    (_how, navigatingTo) => {
      const countdown = () => (manager as any).pendingNav?.url ?? null;
      room.set("ada", here({ navigatingTo }));
      manager.init();
      vi.advanceTimersByTime(200);

      room.delete("ada");
      lobby.set("ada", { online: true, page: lobbyPage("Dog") });
      vi.advanceTimersByTime(1000);
      expect(countdown()).toBe(WIKI + "Dog");

      lobby.set("ada", { online: true });
      vi.advanceTimersByTime(200);
      expect(countdown()).toBeNull();
      expect(lastFollowing()).toBe("ada");

      lobby.set("ada", { online: true, page: lobbyPage("Sun") });
      vi.advanceTimersByTime(200);
      expect(countdown()).toBe(WIKI + "Sun");
    },
  );

  it("keeps counting down to a clicked link while their next page loads", () => {
    const navigatingTo = { url: WIKI + "Dog", title: "Dog" };
    room.set("ada", here({ navigatingTo }));
    manager.init();
    vi.advanceTimersByTime(200);
    room.delete("ada");
    vi.advanceTimersByTime(1500);
    expect((manager as any).pendingNav?.url).toBe(WIKI + "Dog");
  });

  it("tells the new room who it follows after a redirect changes rooms", () => {
    room.set("ada", here());
    manager.init();
    presence.setMyPresence.mockClear();
    document.dispatchEvent(new CustomEvent("playhtml:navigated"));
    expect(lastFollowing()).toBe("ada");
  });

  it("sees a new follower right away", () => {
    sessionStorage.clear();
    manager.init();
    expect(manager.hasFollowers()).toBe(false);
    room.set("ada", here({ following: "me" }));
    expect(manager.hasFollowers()).toBe(true);
  });
});
