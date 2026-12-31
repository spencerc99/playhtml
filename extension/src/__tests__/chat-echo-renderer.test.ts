// ABOUTME: Tests for chat-echo-renderer — bubble lifecycle, dedupe per pid, 3s expiry.
// ABOUTME: Bubbles live inside the renderer's shadow root; tests query via the host element.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ChatEchoRenderer } from "../features/chat-echo-renderer";

function makeFakeCursorClient(positions: Record<string, { x: number; y: number }>) {
  return {
    getCursorPresences: () => {
      const m = new Map();
      for (const [pid, pos] of Object.entries(positions)) {
        m.set(pid, {
          cursor: { x: pos.x, y: pos.y, pointer: "mouse" },
          playerIdentity: { publicKey: pid },
        });
      }
      return m;
    },
  };
}

function clearBody(): void {
  while (document.body.firstChild) {
    document.body.removeChild(document.body.firstChild);
  }
}

function queryBubbles(): NodeListOf<Element> {
  const host = document.getElementById("wewere-chat-echo-host");
  if (!host) return document.querySelectorAll("__never__");
  const shadow = (host as HTMLElement & { shadowRoot: ShadowRoot | null }).shadowRoot;
  if (!shadow) {
    return host.querySelectorAll("[data-chat-echo]");
  }
  return shadow.querySelectorAll("[data-chat-echo]");
}

describe("ChatEchoRenderer", () => {
  let renderer: ChatEchoRenderer;

  beforeEach(() => {
    vi.useFakeTimers();
    clearBody();
  });

  afterEach(() => {
    renderer?.destroy();
    vi.useRealTimers();
  });

  it("creates a bubble for an echo and removes it after 3s", () => {
    const cursorClient = makeFakeCursorClient({ "peer-1": { x: 100, y: 100 } });
    renderer = new ChatEchoRenderer(cursorClient, () => false);
    renderer.setEcho("peer-1", "hello", "#4a9a8a", "Ada");
    expect(queryBubbles().length).toBe(1);
    vi.advanceTimersByTime(3100);
    vi.runOnlyPendingTimers();
    expect(queryBubbles().length).toBe(0);
  });

  it("replaces a prior echo for the same pid (resets timer)", () => {
    const cursorClient = makeFakeCursorClient({ "peer-1": { x: 100, y: 100 } });
    renderer = new ChatEchoRenderer(cursorClient, () => false);
    renderer.setEcho("peer-1", "first", "#4a9a8a", "Ada");
    vi.advanceTimersByTime(2000);
    renderer.setEcho("peer-1", "second", "#4a9a8a", "Ada");
    const bubbles = queryBubbles();
    expect(bubbles.length).toBe(1);
    expect(bubbles[0].textContent).toBe("second");
    vi.advanceTimersByTime(2000);
    vi.runOnlyPendingTimers();
    expect(queryBubbles().length).toBe(1);
    vi.advanceTimersByTime(1100);
    vi.runOnlyPendingTimers();
    expect(queryBubbles().length).toBe(0);
  });

  it("shows a message from someone without a cursor in the corner, then expires it", () => {
    renderer = new ChatEchoRenderer(makeFakeCursorClient({}), () => true);
    renderer.setEcho("still-peer", "hello", "#c4724e", "Ada");
    const [bubble] = queryBubbles();
    expect(bubble.closest(".corner")).not.toBeNull();
    expect((bubble as HTMLElement).dataset.name).toBe("Ada");
    vi.advanceTimersByTime(3100);
    vi.runOnlyPendingTimers();
    expect(queryBubbles().length).toBe(0);
  });

  it("moves a bubble to the corner when the sender's cursor goes away, and back", () => {
    const positions: Record<string, { x: number; y: number }> = {
      "peer-1": { x: 100, y: 100 },
    };
    renderer = new ChatEchoRenderer(
      makeFakeCursorClient(positions),
      () => true,
    );
    renderer.setEcho("peer-1", "hello", "#c4724e", "Ada");
    expect(queryBubbles()[0].closest(".layer")).not.toBeNull();
    delete positions["peer-1"];
    vi.advanceTimersByTime(100);
    expect(queryBubbles()[0].closest(".corner")).not.toBeNull();
    positions["peer-1"] = { x: 40, y: 50 };
    vi.advanceTimersByTime(100);
    expect(queryBubbles()[0].closest(".layer")).not.toBeNull();
  });

  it("reads the cursors once per frame however many bubbles are showing", () => {
    const cursorClient = makeFakeCursorClient({
      "peer-1": { x: 100, y: 100 },
      "peer-2": { x: 200, y: 200 },
    });
    renderer = new ChatEchoRenderer(cursorClient, () => true);
    renderer.setEcho("peer-1", "hello", "#c4724e", "Ada");
    renderer.setEcho("peer-2", "hi", "#4a9a8a", "Ben");
    renderer.setEcho("still-peer", "hey", "#c4724e", "Cam");
    const read = vi.spyOn(cursorClient, "getCursorPresences");
    vi.advanceTimersToNextFrame();
    expect(read).toHaveBeenCalledOnce();
  });

  it("shows nothing without a cursor when the corner is not allowed", () => {
    const cursorClient = makeFakeCursorClient({});
    renderer = new ChatEchoRenderer(cursorClient, () => false);
    renderer.setEcho("missing-peer", "hello", "#c4724e", "Ada");
    expect(queryBubbles().length).toBe(0);
  });

  it("destroy removes the shadow host from the document", () => {
    const cursorClient = makeFakeCursorClient({ "peer-1": { x: 100, y: 100 } });
    renderer = new ChatEchoRenderer(cursorClient, () => false);
    renderer.setEcho("peer-1", "hi", "#000", "Ada");
    expect(document.getElementById("wewere-chat-echo-host")).not.toBeNull();
    renderer.destroy();
    expect(document.getElementById("wewere-chat-echo-host")).toBeNull();
  });
});
