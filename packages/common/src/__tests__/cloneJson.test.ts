// ABOUTME: Tests for cloneJson, the fast copy used for JSON room data.
// ABOUTME: Checks that copies are deep, equal to the source and safe for odd keys and non-JSON values.
import { describe, expect, it } from "vitest";
import { cloneJson } from "../objectUtils";

describe("cloneJson", () => {
  it("returns a deep copy that shares nothing with the source", () => {
    const source = {
      text: "a",
      count: 2,
      on: true,
      none: null,
      list: [1, { nested: ["x"] }],
      map: { inner: { value: 1 } },
    };
    const copy = cloneJson(source);

    expect(copy).toEqual(source);
    expect(copy).not.toBe(source);
    expect(copy.list).not.toBe(source.list);
    expect(copy.list[1]).not.toBe(source.list[1]);
    expect(copy.map.inner).not.toBe(source.map.inner);
  });

  it("returns primitives unchanged", () => {
    expect(cloneJson(3)).toBe(3);
    expect(cloneJson("a")).toBe("a");
    expect(cloneJson(null)).toBe(null);
    expect(cloneJson(undefined)).toBe(undefined);
  });

  it("copies a key named __proto__ as data", () => {
    const source = JSON.parse('{"__proto__": {"polluted": true}, "kept": 1}');
    const copy = cloneJson(source);

    expect(Object.keys(copy).sort()).toEqual(["__proto__", "kept"]);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  it("keeps values that are not plain JSON intact", () => {
    const when = new Date(5);
    const copy = cloneJson({ when });

    expect(copy.when).toBeInstanceOf(Date);
    expect(copy.when.getTime()).toBe(5);
    expect(copy.when).not.toBe(when);
  });
});
