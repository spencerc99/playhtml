// ABOUTME: Walks a list of Wikipedia articles and records where their text, links and pictures sit.
// ABOUTME: Writes the town the crowd lives in, plus a picture of each page for the viewer.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { mirrorBrowserArgs, startMirror } from "./mirror.ts";
import type { TextBlock, Town, TownPage } from "./town.ts";

/** Closely linked, and pleasant to get lost in. */
const DEFAULT_PAGES = [
  "Octopus",
  "Cuttlefish",
  "Squid",
  "Whale",
  "Jellyfish",
  "Bioluminescence",
  "Firefly",
  "Moth",
  "Camouflage",
  "Color",
  "Rainbow",
  "Moon",
  "Tide",
  "Aristotle",
  "Dream",
  "Sleep",
];

const { values } = parseArgs({
  options: {
    pages: { type: "string" },
    out: { type: "string", default: ".crowd" },
    width: { type: "string", default: "1280" },
    height: { type: "string", default: "800" },
    depth: { type: "string", default: "6500" },
    port: { type: "string", default: "8443" },
  },
});

const slugs = values.pages?.split(",") ?? DEFAULT_PAGES;
const width = Number(values.width);
const viewportHeight = Number(values.height);
const depth = Number(values.depth);
const pictures = path.join(values.out, "pages");
mkdirSync(pictures, { recursive: true });

const mirror = await startMirror({
  port: Number(values.port),
  syncPort: 1,
  cacheDir: path.join(values.out, "cache"),
});
const browser = await chromium.launch({
  executablePath: process.env.CROWD_CHROMIUM,
  args: mirrorBrowserArgs(Number(values.port)),
});
const page = await browser.newPage({
  viewport: { width, height: viewportHeight },
  ignoreHTTPSErrors: true,
});
const town: Town = {
  origin: "https://en.wikipedia.org",
  width,
  viewportHeight,
  pages: {},
};

for (const slug of slugs) {
  await page.goto(`${town.origin}/wiki/${slug}`, {
    waitUntil: "load",
    timeout: 90_000,
  });
  // Pictures load as they come near the window, and change the layout below them.
  await page.evaluate(async (depth) => {
    for (const image of document.images) image.loading = "eager";
    const near = [...document.images].filter(
      (image) => image.getBoundingClientRect().top < depth,
    );
    await Promise.race([
      Promise.all(near.map((image) => image.decode().catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 45_000)),
    ]);
  }, depth);
  const layout = await page.evaluate(
    ({ wanted, depth }) => {
      const root = document.querySelector("#mw-content-text .mw-parser-output");
      if (!root) throw new Error("no article here");
      const box = (rect: DOMRect) => ({
        x: Math.round(rect.x + scrollX),
        y: Math.round(rect.y + scrollY),
        w: Math.round(rect.width),
        h: Math.round(rect.height),
      });
      const articleRoot = document.querySelector("#mw-content-text")!;
      const textPathOf = (element: Element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();
        while (node && (node.textContent ?? "").length < 40)
          node = walker.nextNode();
        if (!node) return undefined;
        const steps: number[] = [];
        for (let at: Node = node; at !== articleRoot; at = at.parentNode!) {
          steps.unshift(
            Array.prototype.indexOf.call(at.parentNode!.childNodes, at),
          );
        }
        return { path: steps, length: node.textContent!.length };
      };
      /** A paragraph's box runs underneath pictures beside it; its lines stop short of them. */
      const lineBox = (element: Element, rect: DOMRect) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()].filter(
          (line) => line.y < rect.y + 110,
        );
        const right = Math.max(rect.x + 60, ...lines.map((line) => line.right));
        return box(
          new DOMRect(
            rect.x,
            rect.y,
            Math.min(rect.width, right - rect.x),
            rect.height,
          ),
        );
      };
      const blocks: TextBlock[] = [];
      for (const element of root.querySelectorAll<HTMLElement>(
        "p, h2, h3, img",
      )) {
        if (element.closest(".navbox, .reflist, .hatnote, .sidebar")) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width < 60 || rect.height < 12 || rect.y + scrollY > depth)
          continue;
        const text = (element.innerText ?? "")
          .replace(/\[\w+\]/g, "")
          .replace(/\s+/g, " ")
          .trim();
        if (element.tagName === "IMG")
          blocks.push({
            kind: "picture",
            text: element.getAttribute("alt") ?? "",
            ...box(rect),
          });
        else if (text && element.tagName === "P") {
          blocks.push({
            kind: "text",
            text: text.slice(0, 420),
            ...lineBox(element, rect),
            textPath: textPathOf(element),
          });
        } else if (text)
          blocks.push({
            kind: "heading",
            text: text.slice(0, 420),
            ...box(rect),
          });
      }
      const links: Array<{
        to: string;
        text: string;
        x: number;
        y: number;
        w: number;
        h: number;
      }> = [];
      for (const anchor of root.querySelectorAll<HTMLAnchorElement>(
        "p a[href], .thumbcaption a[href], figcaption a[href], li a[href]",
      )) {
        const url = new URL(anchor.href);
        const to = decodeURIComponent(url.pathname.replace(/^\/wiki\//, ""));
        if (url.host !== location.host || !wanted.includes(to) || url.hash)
          continue;
        const rect = anchor.getClientRects()[0];
        if (!rect || rect.width < 4 || rect.y + scrollY > depth) continue;
        links.push({ to, text: anchor.innerText.trim(), ...box(rect) });
      }
      return {
        title: document.querySelector("h1")?.textContent?.trim() ?? "",
        height: Math.min(depth, document.documentElement.scrollHeight),
        blocks: blocks.sort((a, b) => a.y - b.y),
        links,
      };
    },
    { wanted: slugs.filter((other) => other !== slug), depth },
  );
  town.pages[slug] = { slug, ...layout } satisfies TownPage;
  await page.screenshot({
    path: path.join(pictures, `${slug}.jpg`),
    type: "jpeg",
    quality: 62,
    fullPage: true,
    timeout: 90_000,
    clip: { x: 0, y: 0, width, height: layout.height },
  });
  console.log(
    slug.padEnd(18),
    `${layout.blocks.length} blocks`,
    `${layout.links.length} links`,
    [...new Set(layout.links.map((link) => link.to))].join(" "),
  );
}

writeFileSync(path.join(values.out, "town.json"), JSON.stringify(town));
await browser.close();
mirror.close();
process.exit(0);
