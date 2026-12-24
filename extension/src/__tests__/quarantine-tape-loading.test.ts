// ABOUTME: Covers the time before the worker answers with a page's strips.
// ABOUTME: Starting must not wait for it, and strips laid meanwhile must survive the answer.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Strip } from "../features/social/quarantine-tape/types";

const api = vi.hoisted(() => ({
  getVerdict: vi.fn(),
  postStrip: vi.fn(),
  postRip: vi.fn(),
}));
vi.mock("../features/social/quarantine-tape/quarantine-api", () => api);

import { QuarantineTapeManager } from "../features/social/quarantine-tape/QuarantineTapeManager";

function strip(id: string): Strip {
  return {
    id,
    type: "slop",
    a: { wall: "top", t: 0.2 },
    b: { wall: "bottom", t: 0.8 },
    seed: 1,
    createdBy: "them",
    createdAt: "2026-01-01",
    rips: [],
    ripsRequired: null,
  };
}

/** Lay one strip from the top edge to the bottom edge. */
function layStrip(manager: QuarantineTapeManager) {
  manager.setEquipped("slop");
  for (const clientY of [2, window.innerHeight - 2]) {
    document.body.dispatchEvent(
      new MouseEvent("click", { bubbles: true, clientX: 300, clientY }),
    );
  }
}

describe("quarantine tape while the worker is answering", () => {
  let answer: (strips: Strip[]) => void;
  let manager: QuarantineTapeManager;
  let stop: () => void;
  const ids = () =>
    (Reflect.get(manager, "strips") as Strip[]).map((s) => s.id);

  beforeEach(() => {
    // jsdom has no CSS.escape, which drawing a strip needs.
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    api.getVerdict.mockReset().mockReturnValue(
      new Promise<Strip[]>((resolve) => {
        answer = resolve;
      }),
    );
    api.postStrip.mockReset().mockResolvedValue(strip("mine"));
    manager = new QuarantineTapeManager("me");
    stop = manager.init();
  });

  afterEach(() => {
    stop();
    vi.unstubAllGlobals();
  });

  it("starts without waiting and keeps a strip laid in the meantime", async () => {
    layStrip(manager);
    await vi.waitFor(() => expect(ids()).toEqual(["mine"]));

    answer([strip("theirs")]);

    await vi.waitFor(() => expect(ids()).toEqual(["theirs", "mine"]));
  });

  it("shows a strip once when the answer already includes it", async () => {
    let saved: (s: Strip) => void;
    api.postStrip.mockReturnValue(
      new Promise<Strip>((resolve) => {
        saved = resolve;
      }),
    );
    layStrip(manager);
    answer([strip("mine")]);
    await vi.waitFor(() => expect(ids()).toContain("mine"));
    saved!(strip("mine"));

    await vi.waitFor(() => expect(ids()).toEqual(["mine"]));
  });

  it("shows the new page's strips when the address changes without loading", async () => {
    answer([strip("home")]);
    await vi.waitFor(() => expect(ids()).toEqual(["home"]));
    api.getVerdict.mockResolvedValue([strip("other")]);

    window.history.pushState({}, "", "/other#top");
    manager.handlePageChange();
    expect(ids()).toEqual([]);

    await vi.waitFor(() => expect(ids()).toEqual(["other"]));
    expect(api.getVerdict).toHaveBeenLastCalledWith(
      expect.stringMatching(/\/other$/),
    );
    window.history.pushState({}, "", "/");
  });
});
