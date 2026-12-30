// ABOUTME: Tests how gallery submission issues are read, cleaned up and written into PR text.
// ABOUTME: Covers hostile input too, since anyone can open one of these issues.

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildEntry,
  cleanText,
  parsePublicLink,
  parseSubmission,
  prBody,
  slugFor,
} from "./gallery-submission.mjs";

const issue = (body, title = "Gallery: https://garden.example") => ({
  number: 12,
  title,
  body,
  created_at: "2026-12-28T00:00:00Z",
});

test("reads the form's lines and keeps added words as the description", () => {
  assert.deepEqual(
    parseSubmission(
      issue(
        "A garden for math.\r\n\r\nLink: https://www.garden.example\r\nMade by: Ana Stark\r\n\r\nAdded from playhtml.fun/gallery.\r\n",
      ),
    ),
    {
      href: "https://www.garden.example/",
      author: "Ana Stark",
      description: "A garden for math.",
      addedAt: "2026-12-28T00:00:00Z",
    },
  );
});

test("leaves the credit out when no name was given", () => {
  const { author, description } = parseSubmission(
    issue(
      "Link: https://garden.example\nMade by: (not given)\n\nAdded from playhtml.fun/gallery.",
    ),
  );
  assert.equal(author, "");
  assert.equal(description, "");
});

test("falls back to the link in the title", () => {
  assert.equal(parseSubmission(issue(null)).href, "https://garden.example/");
});

test("only accepts links to public websites", () => {
  for (const link of [
    "javascript:alert(1)",
    "file:///etc/passwd",
    "http://localhost:3000",
    "http://127.0.0.1",
    "http://2130706433",
    "http://[::1]/",
    "http://printer.local",
    "https://user:pass@garden.example",
    "not a link",
  ]) {
    assert.equal(parsePublicLink(link), null, link);
  }
  assert.throws(() => parseSubmission(issue("Link: http://localhost")));
});

test("flattens and shortens submitted text", () => {
  assert.equal(cleanText("a\n\n b\u202e\tc", 20), "a b c");
  assert.equal(cleanText("x".repeat(30), 10), `${"x".repeat(9)}…`);
});

test("names files from the address only", () => {
  assert.equal(slugFor("https://www.graphing.place/"), "graphing-place");
  assert.equal(
    slugFor("https://a.example/../../My%20Page/?q=1"),
    "a-example-my-20page",
  );
});

test("prefers the submitter's description over the page's", () => {
  const submission = {
    href: "https://garden.example/",
    author: "",
    description: "",
    addedAt: "2026-12-28T00:00:00Z",
  };
  assert.deepEqual(buildEntry(submission, { description: "From the page" }), {
    title: "garden.example",
    description: "From the page",
    href: "https://garden.example/",
    addedAt: "2026-12-28T00:00:00Z",
  });
  assert.equal(
    buildEntry({ ...submission, description: "Mine" }, { description: "x" })
      .description,
    "Mine",
  );
});

test("keeps submitted text inside the PR's code block", () => {
  const entry = buildEntry(
    parseSubmission(
      issue("```\nCloses #1 @someone\n```\nLink: https://garden.example"),
    ),
    { title: "```" },
  );
  const text = prBody({ issueNumber: 12, slug: "garden-example", entry });
  const [before, block, after] = text.split(/^```(?:json)?$/m);
  assert.match(block, /Closes #1 @someone/);
  assert.doesNotMatch(before + after, /@someone|#1\b(?!2)/);
  assert.match(after, /Closes #12/);
});
