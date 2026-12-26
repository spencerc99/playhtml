// @vitest-environment jsdom
// ABOUTME: Tests that the session portrait covers the whole page, not just the panel that opens it.
// ABOUTME: The corner panel's stacking order would otherwise leave the walk's buttons on top.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

vi.mock("@movement/components/MovementCanvas", () => ({
  MovementCanvas: () => null,
}));
vi.mock("../portraitData", () => ({ fetchPortraitEvents: async () => [] }));

import { PortraitOverlay } from "../PortraitOverlay";

it("mounts on the body, outside the admin panel", async () => {
  const panel = document.createElement("div");
  document.body.append(panel);
  const root = createRoot(panel);
  await act(async () =>
    root.render(<PortraitOverlay pids={[]} onClose={() => {}} />),
  );

  const overlay = document.querySelector(".portrait-overlay");
  expect(overlay?.parentElement).toBe(document.body);
  await act(async () => root.unmount());
});
