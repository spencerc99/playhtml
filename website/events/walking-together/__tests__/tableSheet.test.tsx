// @vitest-environment jsdom
// ABOUTME: Tests the table's shared title, size and paper: reading old rooms, and writing changes once they settle.
// ABOUTME: Covers rooms from before the size could change, and shapes captured at another size.
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLLAGE_FORMATS,
  DEFAULT_PAPER,
} from "@extension/entrypoints/scraps/collageFormats";
import { templatePointsFromCursors } from "../collage/pieces";
import { TABLE_FRAME } from "../collage/studioBridge";
import { TABLE_SIZES, paperOf, sizeOf } from "../collage/tableSheet";
import { useSettled } from "../collage/useSettled";

describe("sizeOf", () => {
  it("keeps the table's own shape for a room with no size", () => {
    expect(sizeOf(undefined)).toMatchObject(TABLE_FRAME);
    expect(sizeOf({ pieces: {} })).toMatchObject(TABLE_FRAME);
  });

  it("falls back to the table for a size it does not know", () => {
    expect(sizeOf({ size: "poster" }).name).toBe("table");
  });

  it("offers every size the studio does, at the same measurements", () => {
    for (const format of Object.values(COLLAGE_FORMATS)) {
      expect(TABLE_SIZES).toContainEqual(format);
      expect(sizeOf({ size: format.name })).toEqual(format);
    }
  });
});

describe("paperOf", () => {
  it("uses the usual paper for a room with none, or one it cannot read", () => {
    expect(paperOf({})).toEqual(DEFAULT_PAPER);
    expect(paperOf({ paperColor: "url(x)" })).toEqual(DEFAULT_PAPER);
  });

  it("reads the color and the grain on their own", () => {
    expect(paperOf({ paperColor: "#c9a678" })).toEqual({
      color: "#c9a678",
      grain: DEFAULT_PAPER.grain,
    });
    expect(paperOf({ paperGrain: false })).toEqual({
      color: DEFAULT_PAPER.color,
      grain: false,
    });
  });
});

describe("templatePointsFromCursors at another size", () => {
  it("stores the shape against the table's own frame", () => {
    const { width, height } = COLLAGE_FORMATS.square;
    const points = templatePointsFromCursors(
      [{ key: "a", x: 50, y: 100, color: "#000" }],
      { left: 0, top: 0, width: 100, height: 100 },
      undefined,
      { x: width / TABLE_FRAME.width, y: height / TABLE_FRAME.height },
    );
    expect(points.a.x * TABLE_FRAME.width).toBeCloseTo(width / 2);
    expect(points.a.y * TABLE_FRAME.height).toBeCloseTo(height);
  });
});

describe("useSettled", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("shows each change at once and writes only the last", () => {
    const write = vi.fn();
    const { result } = renderHook(() => useSettled("", write));
    act(() => result.current[1]("a"));
    act(() => result.current[1]("ab"));
    expect(result.current[0]).toBe("ab");
    expect(write).not.toHaveBeenCalled();
    act(() => void vi.runAllTimers());
    expect(write.mock.calls).toEqual([["ab"]]);
  });

  it("follows other people's changes once nothing is waiting", () => {
    const { result, rerender } = renderHook(
      ({ shared }) => useSettled(shared, () => {}),
      { initialProps: { shared: "one" } },
    );
    rerender({ shared: "two" });
    expect(result.current[0]).toBe("two");
  });

  it("writes a waiting change when it unmounts", () => {
    const write = vi.fn();
    const { result, unmount } = renderHook(() => useSettled("", write));
    act(() => result.current[1]("a"));
    unmount();
    expect(write.mock.calls).toEqual([["a"]]);
  });
});
