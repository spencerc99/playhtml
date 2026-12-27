// ABOUTME: Tests for the Wikipedia presence count pill and portal target selection.
// ABOUTME: Verifies domain-lobby pages only advertise useful live destinations.

import type { PresenceAPI, PlayerIdentity } from "@playhtml/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PresenceCountPill } from "../features/PresenceCountPill";

function setLocation(href: string) {
  const url = new URL(href);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      href: url.href,
      pathname: url.pathname,
      origin: url.origin,
      hostname: url.hostname,
      hash: url.hash,
    },
  });
}

function identity(publicKey: string): PlayerIdentity {
  return {
    publicKey,
    playerStyle: { colorPalette: ["#4a9a8a"] },
  } as PlayerIdentity;
}

function presenceApi(myKey: string, presences: Map<string, any>): PresenceAPI {
  return {
    setMyPresence: vi.fn(),
    getPresences: () => presences,
    onPresenceChange: vi.fn(() => () => {}),
    getMyIdentity: () => identity(myKey),
  };
}

describe("PresenceCountPill", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
    setLocation("https://en.wikipedia.org/wiki/Current");
  });

  it("does not show the jump portal for stale lobby pages", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-30T12:00:00Z"));
    setLocation("https://en.wikipedia.org/wiki/Current");

    const pagePresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
      ]),
    );
    const lobbyPresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
        [
          "peer",
          {
            isMe: false,
            playerIdentity: identity("peer"),
            online: true,
            page: {
              url: "https://en.wikipedia.org/wiki/Stale",
              title: "Stale",
              visible: true,
              lastSeenAt: Date.now() - 200_000,
            },
          },
        ],
      ]),
    );

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    expect(
      document.querySelector('button[title="jump to someone"]'),
    ).toBeNull();

    pill.destroy();
  });

  it("does not show the jump portal for fresh hidden lobby pages", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-30T12:00:00Z"));
    setLocation("https://en.wikipedia.org/wiki/Current");

    const pagePresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
      ]),
    );
    const lobbyPresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
        [
          "peer",
          {
            isMe: false,
            playerIdentity: identity("peer"),
            online: true,
            page: {
              url: "https://en.wikipedia.org/wiki/Hidden",
              title: "Hidden",
              visible: false,
              lastSeenAt: Date.now(),
            },
          },
        ],
      ]),
    );

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    expect(
      document.querySelector('button[title="jump to someone"]'),
    ).toBeNull();

    pill.destroy();
  });

  it("does not show the jump portal for Wikipedia media views", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-30T12:00:00Z"));
    setLocation("https://en.wikipedia.org/wiki/Current");

    const pagePresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
      ]),
    );
    const lobbyPresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
        [
          "peer",
          {
            isMe: false,
            playerIdentity: identity("peer"),
            online: true,
            page: {
              url: "https://en.wikipedia.org/wiki/Octopus#/media/File:Octopus.jpg",
              title: "Octopus",
              visible: true,
              lastSeenAt: Date.now(),
            },
          },
        ],
      ]),
    );

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    expect(
      document.querySelector('button[title="jump to someone"]'),
    ).toBeNull();

    pill.destroy();
  });

  it("jumps to a fresh lobby page instead of a stale one", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-30T12:00:00Z"));
    vi.spyOn(Math, "random").mockReturnValue(0);
    setLocation("https://en.wikipedia.org/wiki/Current");

    const pagePresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
      ]),
    );
    const lobbyPresence = presenceApi(
      "me",
      new Map([
        ["me", { isMe: true, playerIdentity: identity("me") }],
        [
          "stale-peer",
          {
            isMe: false,
            playerIdentity: identity("stale-peer"),
            online: true,
            page: {
              url: "https://en.wikipedia.org/wiki/Stale",
              title: "Stale",
              visible: true,
              lastSeenAt: Date.now() - 200_000,
            },
          },
        ],
        [
          "fresh-peer",
          {
            isMe: false,
            playerIdentity: identity("fresh-peer"),
            online: true,
            page: {
              url: "https://en.wikipedia.org/wiki/Fresh",
              title: "Fresh",
              visible: true,
              lastSeenAt: Date.now(),
            },
          },
        ],
      ]),
    );

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    document
      .querySelector<HTMLButtonElement>('button[title="jump to someone"]')
      ?.click();

    expect(window.location.href).toBe("https://en.wikipedia.org/wiki/Fresh");

    pill.destroy();
  });

  it("does not count someone elsewhere when they are already on this page", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-30T12:00:00Z"));
    setLocation("https://en.wikipedia.org/wiki/Current");

    const pagePresence = presenceApi("me", new Map([
      ["me", { isMe: true, playerIdentity: identity("me") }],
      ["peer", { isMe: false, playerIdentity: identity("peer") }],
    ]));
    const lobbyPresence = presenceApi("me", new Map([
      ["me", { isMe: true, playerIdentity: identity("me") }],
      ["peer", {
        isMe: false,
        playerIdentity: identity("peer"),
        online: true,
        page: {
          url: "https://en.wikipedia.org/wiki/Elsewhere",
          title: "Elsewhere",
          visible: true,
          lastSeenAt: Date.now(),
        },
      }],
    ]));

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    expect(document.body.textContent).toContain("2 here");
    expect(document.body.textContent).not.toContain("elsewhere");

    pill.destroy();
  });

  it("counts each connected lobby identity once without requiring a page payload", () => {
    setLocation("https://en.wikipedia.org/wiki/Current");
    const pagePresence = presenceApi("me", new Map([
      ["me", { isMe: true, playerIdentity: identity("me") }],
      ["peer-here", { isMe: false, playerIdentity: identity("peer-here") }],
    ]));
    const lobbyPresence = presenceApi("me", new Map([
      ["me", { isMe: true, playerIdentity: identity("me") }],
      ["peer-here", { isMe: false, playerIdentity: identity("peer-here"), online: true }],
      ["peer-a", { isMe: false, playerIdentity: identity("peer-a"), online: true }],
      ["peer-b-connection", { isMe: false, online: true }],
    ]));

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    expect(document.body.textContent).toContain("2 here");
    expect(document.body.textContent).toContain("2 elsewhere");

    pill.destroy();
  });

  it("repaints a person's dot when they change their color", () => {
    vi.useFakeTimers();
    setLocation("https://en.wikipedia.org/wiki/Current");
    const peer = identity("peer");
    const page = new Map([
      ["me", { isMe: true, playerIdentity: identity("me") }],
      ["peer", { isMe: false, playerIdentity: peer }],
    ]);
    const pill = new PresenceCountPill(
      presenceApi("me", page),
      presenceApi("me", new Map()),
    );
    pill.init();
    const dot = () =>
      [...document.querySelectorAll<HTMLElement>("span")].find(
        (span) => span.style.width === "6px",
      )?.style.background;
    expect(dot()).toBe("rgb(74, 154, 138)");

    peer.playerStyle.colorPalette[0] = "#1144ff";
    vi.advanceTimersByTime(1000);

    expect(dot()).toBe("rgb(17, 68, 255)");
    pill.destroy();
  });

  it("does not count an identity after its stamped online presence expires", () => {
    setLocation("https://en.wikipedia.org/wiki/Current");
    const pagePresence = presenceApi("me", new Map([
      ["me", { isMe: true, playerIdentity: identity("me") }],
    ]));
    const lobbyPresence = presenceApi("me", new Map([
      ["me", { isMe: true, playerIdentity: identity("me"), online: true }],
      ["ghost", { isMe: false, playerIdentity: identity("ghost") }],
    ]));

    const pill = new PresenceCountPill(pagePresence, lobbyPresence);
    pill.init();

    expect(document.body.textContent).not.toContain("elsewhere");

    pill.destroy();
  });
});
