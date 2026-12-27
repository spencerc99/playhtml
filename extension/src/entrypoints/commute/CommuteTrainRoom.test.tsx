// ABOUTME: Verifies riders move to the new train's realtime room when they change trains.
// ABOUTME: Guards against staying connected to the first train of a visit.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  mounts: 0,
  rooms: [] as string[],
}));

vi.mock("@playhtml/react", async () => {
  const { useEffect } = await import("react");
  return {
    PlayProvider: ({
      children,
      initOptions,
      pathname,
    }: {
      children: React.ReactNode;
      initOptions: { room: () => string };
      pathname: string;
    }) => {
      useEffect(() => {
        provider.mounts += 1;
      }, []);
      useEffect(() => {
        provider.rooms.push(initOptions.room());
      }, [pathname]);
      return children;
    },
  };
});

import { CommuteTrainRoom } from "./CommuteTrainRoom";

describe("CommuteTrainRoom", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("switches rooms on the same connection when the train changes", () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    for (const trainId of ["first", "first", "second"]) {
      act(() =>
        root.render(
          <CommuteTrainRoom playerIdentity={null} trainId={trainId}>
            <p>riding</p>
          </CommuteTrainRoom>,
        ),
      );
    }

    expect(provider.mounts).toBe(1);
    expect(provider.rooms).toEqual([
      "wwo-internet-commute-train-first",
      "wwo-internet-commute-train-second",
    ]);
    act(() => root.unmount());
  });
});
