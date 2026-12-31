// ABOUTME: Tests that the ref helper writes and clears the inert attribute the collage sheet's styles read.
// ABOUTME: The website's React version ignores a boolean inert prop, so the attribute is set by hand.

import { expect, it } from "vitest";
import { inertWhen } from "../entrypoints/scraps/inertWhen";

it("keeps the inert attribute in step with the condition", () => {
  const face = document.createElement("section");
  inertWhen(true)(face);
  expect(face.hasAttribute("inert")).toBe(true);
  inertWhen(true)(face);
  expect(face.hasAttribute("inert")).toBe(true);
  inertWhen(false)(face);
  expect(face.hasAttribute("inert")).toBe(false);
  expect(() => inertWhen(true)(null)).not.toThrow();
});
