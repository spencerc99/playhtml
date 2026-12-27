// ABOUTME: Verifies that incoming play events reach every registered listener.
// ABOUTME: A listener that throws is logged and does not stop the others; a reset drops them.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { playhtml, resetPlayHTML } from "../index";

describe("play event fan-out", () => {
  beforeEach(async () => {
    try { await resetPlayHTML(); } catch {}
    document.body.innerHTML = "";
    (globalThis as any).PLAYHTML_TEST_PROVIDERS = [];
    delete (window as any).playhtml;
    delete document.documentElement.dataset.playhtml;
  });

  it("delivers an event to later listeners when an earlier one throws", async () => {
    const providers = (globalThis as any).PLAYHTML_TEST_PROVIDERS as any[];
    await playhtml.init({ host: "http://localhost:1999" } as any);
    const provider = providers[providers.length - 1];
    expect(provider).toBeTruthy();

    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const received: unknown[] = [];
    const throwingId = playhtml.registerPlayEventListener("confetti", {
      onEvent: () => {
        throw new Error("listener failed");
      },
    });
    const receivingId = playhtml.registerPlayEventListener("confetti", {
      onEvent: (payload: unknown) => received.push(payload),
    });

    provider.emit(
      "custom-message",
      JSON.stringify({ type: "confetti", eventPayload: { color: "red" } }),
    );

    expect(received).toEqual([{ color: "red" }]);
    expect(errorSpy).toHaveBeenCalledWith(
      '[playhtml] "confetti" event listener callback threw:',
      expect.objectContaining({ message: "listener failed" }),
    );
    playhtml.removePlayEventListener("confetti", throwingId);
    playhtml.removePlayEventListener("confetti", receivingId);
    errorSpy.mockRestore();
  });

  it("still delivers to the next listener when a listener removes itself", async () => {
    const providers = (globalThis as any).PLAYHTML_TEST_PROVIDERS as any[];
    await playhtml.init({ host: "http://localhost:1999" } as any);
    const provider = providers[providers.length - 1];

    const calls: string[] = [];
    const firstId = playhtml.registerPlayEventListener("confetti", {
      onEvent: () => {
        calls.push("first");
        playhtml.removePlayEventListener("confetti", firstId);
      },
    });
    playhtml.registerPlayEventListener("confetti", {
      onEvent: () => calls.push("second"),
    });

    const send = () =>
      provider.emit(
        "custom-message",
        JSON.stringify({ type: "confetti", eventPayload: {} }),
      );
    send();
    send();

    expect(calls).toEqual(["first", "second", "second"]);
  });

  it("does not keep listeners from before a reset", async () => {
    const providers = (globalThis as any).PLAYHTML_TEST_PROVIDERS as any[];
    const calls: unknown[] = [];
    const events = {
      confetti: {
        type: "confetti",
        onEvent: (payload: unknown) => calls.push(payload),
      },
    };

    await playhtml.init({ host: "http://localhost:1999", events } as any);
    await resetPlayHTML();
    await playhtml.init({ host: "http://localhost:1999", events } as any);
    const provider = providers[providers.length - 1];

    provider.emit(
      "custom-message",
      JSON.stringify({ type: "confetti", eventPayload: { n: 1 } }),
    );

    expect(calls).toEqual([{ n: 1 }]);
  });

  it("drops an event dispatched while the socket is reconnecting", async () => {
    const providers = (globalThis as any).PLAYHTML_TEST_PROVIDERS as any[];
    playhtml.registerPlayEventListener("confetti", { onEvent: () => {} });
    // Before init there is no connection to send on.
    expect(() => playhtml.dispatchPlayEvent({ type: "confetti" })).not.toThrow();

    await playhtml.init({ host: "http://localhost:1999" } as any);
    const provider = providers[providers.length - 1];
    provider.sendMessage = vi.fn(() => {
      if (!provider.wsconnected) throw new Error("Still in CONNECTING state.");
    });

    provider.wsconnected = false;
    expect(() => playhtml.dispatchPlayEvent({ type: "confetti" })).not.toThrow();
    provider.wsconnected = true;
    playhtml.dispatchPlayEvent({ type: "confetti" });
    expect(provider.sendMessage).toHaveBeenCalledTimes(1);
  });
});
