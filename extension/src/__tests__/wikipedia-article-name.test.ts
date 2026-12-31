// ABOUTME: Tests for currentWikipediaArticleName — which pages can be adopted as a chat handle.
// ABOUTME: The main page and namespace pages must return null so "be this page" doesn't appear there.

import { describe, it, expect, afterEach } from "vitest";
import {
  currentWikipediaArticleName,
  isWikiArticleUrl,
} from "../custom-sites/wikipedia";
import { canonicalWikipediaPath } from "../custom-sites/wikipedia-path";

function setLocation(href: string) {
  const url = new URL(href);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      href: url.href,
      pathname: url.pathname,
      origin: url.origin,
      hostname: url.hostname,
    },
  });
}

describe("currentWikipediaArticleName", () => {
  afterEach(() => {
    setLocation("https://en.wikipedia.org/");
  });

  it("returns the title on a real article", () => {
    setLocation("https://en.wikipedia.org/wiki/Octopus");
    expect(currentWikipediaArticleName()).toBe("Octopus");
  });

  it("decodes underscores and percent-encoding", () => {
    setLocation("https://en.wikipedia.org/wiki/Pyotr_Stolypin");
    expect(currentWikipediaArticleName()).toBe("Pyotr Stolypin");
  });

  it("returns null on the main page (/wiki/Main_Page)", () => {
    setLocation("https://en.wikipedia.org/wiki/Main_Page");
    expect(currentWikipediaArticleName()).toBeNull();
  });

  it("returns null on the bare root and /wiki/", () => {
    setLocation("https://en.wikipedia.org/");
    expect(currentWikipediaArticleName()).toBeNull();
    setLocation("https://en.wikipedia.org/wiki/");
    expect(currentWikipediaArticleName()).toBeNull();
  });

  it("returns null on namespace pages (Special:/Talk:)", () => {
    setLocation("https://en.wikipedia.org/wiki/Special:RecentChanges");
    expect(currentWikipediaArticleName()).toBeNull();
    setLocation("https://en.wikipedia.org/wiki/Talk:Octopus");
    expect(currentWikipediaArticleName()).toBeNull();
  });
});

describe("isWikiArticleUrl", () => {
  it("tells a title with a colon from a namespace page", () => {
    const wiki = "https://en.wikipedia.org/wiki/";
    expect(isWikiArticleUrl(`${wiki}Alien:_Covenant`)).toBe(true);
    expect(isWikiArticleUrl(`${wiki}Talk:Octopus`)).toBe(false);
    expect(isWikiArticleUrl(`${wiki}Special:RecentChanges`)).toBe(false);
  });
});

describe("canonicalWikipediaPath", () => {
  it("gives differently escaped links to one article the same path", () => {
    expect(canonicalWikipediaPath("/wiki/Orca_%28film%29")).toBe(
      "/wiki/Orca_(film)",
    );
    expect(canonicalWikipediaPath("/wiki/Schr\u00f6dinger's_cat")).toBe(
      "/wiki/Schr%C3%B6dinger%27s_cat",
    );
  });

  it("leaves Wikipedia's own addresses alone, so rooms keep their data", () => {
    for (const path of [
      "/",
      "/w/index.php",
      "/wiki/AC/DC",
      "/wiki/Alien:_Covenant",
      "/wiki/Washington,_D.C.",
      "/wiki/Orca_(film)",
      "/wiki/Schr%C3%B6dinger%27s_cat",
      "/wiki/Who_Framed_Roger_Rabbit%3F",
      "/wiki/Tom_%26_Jerry",
      "/wiki/C%2B%2B",
      "/wiki/100%",
    ]) {
      expect(canonicalWikipediaPath(path)).toBe(path);
    }
  });
});
