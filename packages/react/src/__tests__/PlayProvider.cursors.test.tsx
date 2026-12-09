// ABOUTME: Tests that configureCursors options survive the lazy cursor load
// ABOUTME: and carry over to cursor clients rebuilt by navigation.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { PlayProvider } from "../PlayProvider";
import playhtml from "../playhtml-singleton";
import { usePlayContext } from "../usePlayContext";

type MockCursorClient = {
  configure: ReturnType<typeof vi.fn>;
  getCursorPresences: () => Map<string, unknown>;
  onCursorPresencesChange: () => () => void;
};

function makeCursorClient(): MockCursorClient {
  return {
    configure: vi.fn(),
    getCursorPresences: () => new Map(),
    onCursorPresencesChange: () => () => {},
  };
}

function setCursorClient(client: MockCursorClient | null) {
  (playhtml as any).cursorClient = client;
}

describe("PlayProvider configureCursors", () => {
  beforeEach(() => {
    setCursorClient(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    delete (playhtml as any).cursorClient;
    vi.restoreAllMocks();
  });

  it("applies options set before cursors load once they load", async () => {
    const onProximityEntered = vi.fn();
    const client = makeCursorClient();
    vi.mocked(playhtml.init).mockImplementationOnce(() => {
      setCursorClient(client);
      (playhtml as any).resolveReady();
      return playhtml.ready as Promise<any>;
    });

    function Configurer() {
      const { configureCursors } = usePlayContext();
      useEffect(() => {
        configureCursors({ onProximityEntered });
      }, [configureCursors]);
      return null;
    }

    render(
      <PlayProvider>
        <Configurer />
      </PlayProvider>,
    );

    await waitFor(() => {
      expect(client.configure).toHaveBeenCalledWith({ onProximityEntered });
    });
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("keeps configureCursors stable across renders", async () => {
    const seen = new Set<unknown>();
    function Reader({ tick }: { tick: number }) {
      const { configureCursors } = usePlayContext();
      seen.add(configureCursors);
      return <span>{tick}</span>;
    }
    const { rerender } = render(
      <PlayProvider>
        <Reader tick={0} />
      </PlayProvider>,
    );
    rerender(
      <PlayProvider>
        <Reader tick={1} />
      </PlayProvider>,
    );
    await waitFor(() => expect(playhtml.init).toHaveBeenCalled());
    expect(seen.size).toBe(1);
  });

  it("applies directly once cursors are loaded, and reapplies to a rebuilt client", async () => {
    const first = makeCursorClient();
    vi.mocked(playhtml.init).mockImplementationOnce(() => {
      setCursorClient(first);
      (playhtml as any).resolveReady();
      return playhtml.ready as Promise<any>;
    });

    let configure: ((o: any) => void) | null = null;
    function Grab() {
      configure = usePlayContext().configureCursors;
      return null;
    }
    render(
      <PlayProvider>
        <Grab />
      </PlayProvider>,
    );
    await waitFor(() => expect(playhtml.init).toHaveBeenCalled());
    await act(async () => {});

    const shouldRenderCursor = () => true;
    act(() => configure!({ shouldRenderCursor, visibilityThreshold: 2 }));
    expect(first.configure).toHaveBeenLastCalledWith({
      shouldRenderCursor,
      visibilityThreshold: 2,
    });

    // A room change builds a new cursor client.
    const second = makeCursorClient();
    setCursorClient(second);
    act(() => {
      document.dispatchEvent(
        new CustomEvent("playhtml:navigated", { detail: { room: "next" } }),
      );
    });
    expect(second.configure).toHaveBeenCalledWith({
      shouldRenderCursor,
      visibilityThreshold: 2,
    });
  });

  it("hands playerIdentity over once, not to rebuilt clients", async () => {
    const identity = {
      publicKey: "k",
      playerStyle: { colorPalette: ["#000"] },
    };
    const first = makeCursorClient();
    vi.mocked(playhtml.init).mockImplementationOnce(() => {
      setCursorClient(first);
      (playhtml as any).resolveReady();
      return playhtml.ready as Promise<any>;
    });
    function Configurer() {
      const { configureCursors } = usePlayContext();
      useEffect(() => {
        configureCursors({ playerIdentity: identity as any });
      }, [configureCursors]);
      return null;
    }
    render(
      <PlayProvider>
        <Configurer />
      </PlayProvider>,
    );
    await waitFor(() =>
      expect(first.configure).toHaveBeenCalledWith({
        playerIdentity: identity,
      }),
    );

    const second = makeCursorClient();
    setCursorClient(second);
    act(() => {
      document.dispatchEvent(new CustomEvent("playhtml:navigated"));
    });
    expect(second.configure).not.toHaveBeenCalled();
  });

  it("warns once when options are set but cursors are not enabled", async () => {
    function Configurer() {
      const { configureCursors } = usePlayContext();
      useEffect(() => {
        configureCursors({ visibilityThreshold: 1 });
      }, [configureCursors]);
      return null;
    }
    render(
      <PlayProvider>
        <Configurer />
      </PlayProvider>,
    );
    await waitFor(() => expect(console.warn).toHaveBeenCalledTimes(1));
    expect(vi.mocked(console.warn).mock.calls[0][0]).toContain(
      "cursors are not enabled",
    );
  });
});
