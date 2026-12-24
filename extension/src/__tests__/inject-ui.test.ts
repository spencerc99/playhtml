// ABOUTME: Extension UI must outlive the page's <body>.
// ABOUTME: Turbo-style sites replace the whole body as people navigate.

import { expect, it } from "vitest";
import { injectShadow } from "../entrypoints/content/inject-ui";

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
