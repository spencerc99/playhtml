// ABOUTME: Tests reading the page's own <link rel="canonical"> for navigation snapshots.
// ABOUTME: Only same-host http(s) canonicals with a query string are reported; otherwise an explicit empty one.

import { afterEach, describe, expect, it } from "vitest";
import {
  getCurrentPageMetadata,
  getDeclaredCanonicalUrl,
} from "../utils/pageMetadata";

function declareCanonical(href: string): void {
  const link = document.createElement("link");
  link.rel = "canonical";
  link.setAttribute("href", href);
  document.head.appendChild(link);
}

afterEach(() => {
  document.head.querySelectorAll('link[rel="canonical"]').forEach((link) => link.remove());
});

describe("getDeclaredCanonicalUrl", () => {
  const page = "https://www.youtube.com/watch?v=abc&t=42&si=share";

  it("reports a same-host canonical with a query string", () => {
    declareCanonical("https://www.youtube.com/watch?v=abc");
    expect(getDeclaredCanonicalUrl(page)).toBe("https://www.youtube.com/watch?v=abc");
  });

  it("resolves a relative canonical and treats www as the same host", () => {
    declareCanonical("/item?id=42");
    expect(getDeclaredCanonicalUrl("https://news.example/item?id=42&x=1")).toBe(
      "https://news.example/item?id=42",
    );
    document.head.querySelector('link[rel="canonical"]')!.remove();
    declareCanonical("https://youtube.com/watch?v=abc");
    expect(getDeclaredCanonicalUrl(page)).toBe("https://youtube.com/watch?v=abc");
  });

  it.each([
    ["no canonical", null],
    ["a canonical without a query string", "https://www.youtube.com/watch"],
    ["a canonical on another host", "https://elsewhere.example/watch?v=abc"],
    ["a non-web canonical", "javascript:void(0)?v=abc"],
  ])("reports nothing for %s", (_label, href) => {
    if (href) declareCanonical(href);
    expect(getDeclaredCanonicalUrl(page)).toBe("");
  });

  it("drops credentials and the fragment", () => {
    declareCanonical("https://u:p@www.youtube.com/watch?v=abc#t=1");
    expect(getDeclaredCanonicalUrl(page)).toBe("https://www.youtube.com/watch?v=abc");
  });

  it("adds the canonical to the snapshot, or an empty one when there is none", () => {
    expect(getCurrentPageMetadata(page).declared_canonical_url).toBe("");
    declareCanonical("https://www.youtube.com/watch?v=abc");
    expect(getCurrentPageMetadata(page).declared_canonical_url).toBe(
      "https://www.youtube.com/watch?v=abc",
    );
  });
});
