// ABOUTME: Extension UI must outlive the page's <body>.
// ABOUTME: Turbo-style sites replace the whole body as people navigate.

import { act, useEffect } from "react";
import { expect, it, vi } from "vitest";
import {
  injectShadow,
  injectShadowReact,
} from "../entrypoints/content/inject-ui";

it("keeps injected UI when the page swaps its body", () => {
  const { host } = injectShadow({ hostId: "we-were-online-test" });

  document.body.replaceWith(document.createElement("body"));

  expect(host.isConnected).toBe(true);
  host.remove();
});

it("reads left to right on a right-to-left page", () => {
  const { host } = injectShadow();
  expect(host.dir).toBe("ltr");
  host.remove();
});

it("takes UI off the page at once but unmounts React from a timer", async () => {
  // Firefox drops messages queued while a page is being left, which would leave
  // React unable to render after Back. Timers still run.
  const unmounted = vi.fn();
  const Card = () => {
    useEffect(() => unmounted, []);
    return null;
  };
  let ui!: ReturnType<typeof injectShadowReact>;
  await act(async () => {
    ui = injectShadowReact(Card, {});
  });

  vi.useFakeTimers();
  try {
    ui.destroy();
    expect(ui.host.isConnected).toBe(false);
    expect(unmounted).not.toHaveBeenCalled();
    await act(async () => {
      vi.runAllTimers();
    });
    expect(unmounted).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
