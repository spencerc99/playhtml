// ABOUTME: Bottles stay beside their text when a panel inside the page scrolls.
// ABOUTME: Scroll events do not bubble, so the window only sees these while capturing.

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { BottleOverlay } from "../components/BottleOverlay";

vi.mock("webextension-polyfill", () => ({ default: {} }));
vi.mock("../components/MessageBottle", () => ({
  MessageBottle: () => createElement("i", null),
}));

it("moves a bottle with the panel its text scrolls in", async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML =
    "<main><p id='essay'>An essay.</p></main><div></div>";
  let top = 300;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(300, top, 400, 50),
  );
  const root = createRoot(document.querySelector("div")!);
  act(() =>
    root.render(
      createElement(BottleOverlay, {
        bottles: [
          {
            id: "b1",
            anchor: { selector: "#essay", offsetX: 0, offsetY: 0 },
            isEmpty: true,
            canReply: true,
          },
        ],
        canSeal: () => true,
        onSeal: vi.fn(),
        onOpened: vi.fn(),
        onClosed: vi.fn(),
        onDismissPlaced: vi.fn(),
        onAnchorLost: vi.fn(),
        portalContainer: null,
      }),
    ),
  );
  const slot = () => document.querySelector("i")!.parentElement!.style.top;
  expect(slot()).toBe("300px");

  top = 100;
  await act(async () => {
    document.querySelector("main")!.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  expect(slot()).toBe("100px");
  act(() => root.unmount());
  vi.restoreAllMocks();
});
