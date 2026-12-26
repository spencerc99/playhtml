// ABOUTME: Tests the URL cleaning shared by the live stream and GET /events/recent.
// ABOUTME: Covers dropped query strings, fragments, and credentials, kept page ids and search words, and favicons.

import { describe, expect, it } from "vitest";
import { sanitizePublicFaviconUrl, sanitizePublicUrl } from "../lib/publicUrl";

describe("sanitizePublicUrl", () => {
  it.each([
    ["https://example.com/reset?token=abc#frag", "https://example.com/reset"],
    ["https://user:pass@example.com/", "https://example.com/"],
    [
      "https://www.google.com/search?q=private+thing",
      "https://www.google.com/search?q=private+thing",
    ],
    [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&si=share",
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://m.youtube.com/watch?v=dQw4w9WgXcQ",
    ],
    [
      "https://notyoutube.com/watch?v=dQw4w9WgXcQ",
      "https://notyoutube.com/watch",
    ],
    [
      "https://www.youtube.com/results?search_query=lofi+beats&sp=EgIQAQ",
      "https://www.youtube.com/results?search_query=lofi+beats",
    ],
    [
      "https://podcasts.apple.com/us/podcast/show/id123?i=1000654321",
      "https://podcasts.apple.com/us/podcast/show/id123?i=1000654321",
    ],
    [
      "https://www.google.com/search?q=cats&sca_esv=abc&ei=xyz&oq=cat",
      "https://www.google.com/search?q=cats",
    ],
    [
      "https://www.google.co.uk/search?q=tea",
      "https://www.google.co.uk/search?q=tea",
    ],
    [
      "https://www.google.com/url?q=https://example.com/",
      "https://www.google.com/url",
    ],
    [
      "https://www.bing.com/search?q=weather&form=QBLH",
      "https://www.bing.com/search?q=weather",
    ],
    ["https://duckduckgo.com/?q=maps&ia=web", "https://duckduckgo.com/?q=maps"],
    [
      "https://search.yahoo.com/search?p=news&fr=yfp",
      "https://search.yahoo.com/search?p=news",
    ],
    ["https://kagi.com/search?q=rust", "https://kagi.com/search?q=rust"],
    ["https://notgoogle.com/search?q=cats", "https://notgoogle.com/search"],
    [
      "https://www.google.com/search?q=https%3A%2F%2Fbank.example%2Freset%3Ftoken%3Dabc",
      "https://www.google.com/search",
    ],
    [
      "https://www.google.com/search?q=pasted0key0AbCdEfGh1jKlMnOpQrStUvWx9z",
      "https://www.google.com/search",
    ],
    [
      "https://accounts.google.com/o/oauth2/auth?client_id=1&state=s&code=c",
      "https://accounts.google.com/o/oauth2/auth",
    ],
    [
      "https://www.youtube.com/embed/x?v=dQw4w9WgXcQ",
      "https://www.youtube.com/embed/x",
    ],
    [
      "https://www.youtube.com/watch?v=not-an-id-secret-token",
      "https://www.youtube.com/watch",
    ],
  ])("cleans %s", (input, expected) => {
    expect(sanitizePublicUrl(input)).toBe(expected);
  });

  it("keeps only the parameters the declared canonical carries with the same value", () => {
    expect(
      sanitizePublicUrl(
        "https://news.ycombinator.com/item?id=42&token=secret&p=2",
        "https://news.ycombinator.com/item?id=42",
      ),
    ).toBe("https://news.ycombinator.com/item?id=42");
    expect(
      sanitizePublicUrl(
        "https://shop.example/product?variant=7",
        "https://shop.example/product?variant=8",
      ),
    ).toBe("https://shop.example/product");
    expect(sanitizePublicUrl("https://example.com/a?x=1", "not a url")).toBe(
      "https://example.com/a",
    );
  });

  it("keeps nothing from a canonical for another page", () => {
    expect(
      sanitizePublicUrl(
        "https://news.ycombinator.com/user?id=42",
        "https://news.ycombinator.com/item?id=42",
      ),
    ).toBe("https://news.ycombinator.com/user");
    expect(
      sanitizePublicUrl(
        "https://a.example/item?id=42",
        "https://b.example/item?id=42",
      ),
    ).toBe("https://a.example/item");
    expect(
      sanitizePublicUrl(
        "https://www.example.com/item/?id=42",
        "https://example.com/item?id=42",
      ),
    ).toBe("https://www.example.com/item/?id=42");
  });

  it("keeps search words a canonical carries", () => {
    expect(
      sanitizePublicUrl(
        "https://sfbay.craigslist.org/search/sss?query=bike&cat=sss",
        "https://sfbay.craigslist.org/search/sss?cat=sss&query=bike",
      ),
    ).toBe("https://sfbay.craigslist.org/search/sss?query=bike&cat=sss");
  });

  it("never keeps personal details, even when the canonical repeats them", () => {
    expect(
      sanitizePublicUrl(
        "https://shop.example/s?query=bike&contact=jane%40example.com",
        "https://shop.example/s?query=bike&contact=jane%40example.com",
      ),
    ).toBe("https://shop.example/s?query=bike");
  });

  it("never keeps a secret, even when the canonical repeats it", () => {
    expect(
      sanitizePublicUrl(
        "https://app.example/welcome?id=5&session_id=abc&code=xyz",
        "https://app.example/welcome?id=5&session_id=abc&code=xyz",
      ),
    ).toBe("https://app.example/welcome?id=5");
    expect(
      sanitizePublicUrl(
        "https://site.example/go?next=https%3A%2F%2Fbank.example%2Freset%3Ftoken%3Dabc",
        "https://site.example/go?next=https%3A%2F%2Fbank.example%2Freset%3Ftoken%3Dabc",
      ),
    ).toBe("https://site.example/go");
  });

  it.each([
    "https://www.google.com/search?q=jane.doe%40gmail.com+password+hunter2",
    "https://www.google.com/search?q=jane.doe%40gmail.com",
    "https://www.google.com/search?q=call+415-555-0123",
    "https://www.bing.com/search?q=(415)+555-0123",
    "https://duckduckgo.com/?q=ssn+123-45-6789",
    "https://www.google.com/search?q=my+bank+password+is+hunter2",
    "https://www.youtube.com/results?search_query=jane%40example.com",
  ])("drops search words that reveal a person: %s", (input) => {
    expect(new URL(sanitizePublicUrl(input) ?? "").search).toBe("");
  });

  it("keeps ids that look like phone numbers", () => {
    expect(
      sanitizePublicUrl(
        "https://podcasts.apple.com/us/podcast/x/id1?i=4155550123",
      ),
    ).toBe("https://podcasts.apple.com/us/podcast/x/id1?i=4155550123");
  });

  it("returns undefined for non-strings and unparseable URLs", () => {
    expect(sanitizePublicUrl(undefined)).toBeUndefined();
    expect(sanitizePublicUrl(42)).toBeUndefined();
    expect(sanitizePublicUrl("not a url")).toBeUndefined();
  });
});

describe("sanitizePublicFaviconUrl", () => {
  it.each([
    [
      "https://www.notion.so/image/https%3A%2F%2Fexample.com%2Ficon.png?table=block&id=abc&width=32",
      "https://www.notion.so/image/https%3A%2F%2Fexample.com%2Ficon.png?table=block&id=abc&width=32",
    ],
    [
      "https://cdn.example.com/favicon.ico?v=3#frag",
      "https://cdn.example.com/favicon.ico?v=3",
    ],
    [
      "https://user:pass@cdn.example.com/favicon.ico?v=3",
      "https://cdn.example.com/favicon.ico?v=3",
    ],
    [
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><path fill='#f00'/></svg>",
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><path fill='#f00'/></svg>",
    ],
    [
      "https://cdn.example.com/icon.png?width=32&dd-nonce=abc&v=1",
      "https://cdn.example.com/icon.png?width=32&v=1",
    ],
    [
      "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&url=http://example.com&size=16",
      "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&url=http://example.com&size=16",
    ],
    [
      "https://t2.gstatic.com/faviconV2?url=https://example.com/login%3Ftoken%3Dabc&size=16",
      "https://t2.gstatic.com/faviconV2?size=16",
    ],
  ])("keeps the query string of %s, bar secrets", (input, expected) => {
    expect(sanitizePublicFaviconUrl(input)).toBe(expected);
  });

  it("drops a signed icon link whole, since it cannot load without its signature", () => {
    expect(
      sanitizePublicFaviconUrl(
        "https://bucket.s3.amazonaws.com/icon.png?AWSAccessKeyId=AKIA&Expires=1&Signature=abc",
      ),
    ).toBeUndefined();
    expect(
      sanitizePublicFaviconUrl("https://cdn.example.com/icon.png?sign=abc&t=1"),
    ).toBeUndefined();
  });

  it("returns undefined for non-strings and unparseable URLs", () => {
    expect(sanitizePublicFaviconUrl(null)).toBeUndefined();
    expect(sanitizePublicFaviconUrl("not a url")).toBeUndefined();
  });
});
