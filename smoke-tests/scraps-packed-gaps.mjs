// ABOUTME: Checks that the packed scraps view leaves no holes where pictures no longer load.
// ABOUTME: Seeds the built extension with a history full of dead image links and measures bare paper while scrolling.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extension = resolve(
  process.env.SCRAPS_EXTENSION_DIR ||
    resolve(workspace, "extension/dist/chrome-mv3"),
);
const evidence = resolve(
  process.env.PACKED_GAPS_EVIDENCE_DIR || "/tmp/scraps-packed-gaps",
);
const measureOnly = process.env.PACKED_GAPS_MEASURE === "1";
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(resolve(tmpdir(), "wwo-packed-gaps-"));

const SCRAPS = 700;
/** The largest bare square allowed on screen, in pixels. */
const LARGEST_HOLE = 160;

const FILLS = [
  "#f0c77c",
  "#aecfd3",
  "#c4724e",
  "#4a9a8a",
  "#d9b8d0",
  "#7a8f3c",
];
const SIZES = [
  [1200, 800],
  [600, 900],
  [900, 900],
  [1600, 700],
  [420, 300],
];

/**
 * Newest first, in runs from one page. Every third page is one whose pictures
 * are gone, the way a private page's signed image links expire, leaving only
 * its buttons and headings.
 */
function history() {
  const events = [];
  for (let page = 0; events.length < SCRAPS; page += 1) {
    const gone = page % 3 === 1;
    const domain = gone ? "review.example" : "gallery.example";
    const add = (data) => {
      const n = events.length;
      events.push({
        id: `scrap-${n}`,
        type: "element",
        ts: Date.UTC(2026, 9, 1) - n * 60_000,
        domain,
        meta: {
          url: `https://${domain}/page/${page}`,
          pid: "fixture",
          sid: "session",
          vw: 1440,
          vh: 900,
          tz: "UTC",
        },
        data: { pageTitle: `Page ${page}`, ...data },
      });
    };
    for (let index = 0; index < 9 + (page % 5) * 3; index += 1) {
      const n = events.length;
      const [naturalWidth, naturalHeight] = SIZES[n % SIZES.length];
      add({
        kind: "image",
        src: `https://images.example/${gone ? "gone" : "photo"}/${n}/${naturalWidth}x${naturalHeight}.svg`,
        naturalWidth,
        naturalHeight,
      });
    }
    add({
      kind: "heading",
      level: 2,
      text: `Notes from page ${page}`,
      styles: { fontSize: "28px", color: "#222222", fontFamily: "sans-serif" },
    });
    add({
      kind: "button",
      text: gone ? "Close pull request" : `Keep page ${page}`,
      styles: {
        fontSize: "15px",
        color: "#ffffff",
        backgroundColor: "#24292f",
        fontFamily: "sans-serif",
        paddingLeft: "16px",
        paddingRight: "16px",
        paddingTop: "8px",
        paddingBottom: "8px",
        borderRadius: "6px",
      },
    });
  }
  return events;
}

let context;
const pageErrors = [];
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : { channel: "chromium" }),
    headless: true,
    viewport: { width: 1632, height: 845 },
    deviceScaleFactor: Number(process.env.PACKED_GAPS_SCALE || 1),
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
  });
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["chrome-extension:", "blob:", "data:"].includes(url.protocol)) {
      return route.continue();
    }
    const photo = url.pathname.match(/^\/photo\/(\d+)\/(\d+)x(\d+)\.svg$/);
    if (url.hostname !== "images.example" || !photo) {
      // A dead link takes a moment to answer, as it would over the network.
      await new Promise((ok) => setTimeout(ok, 150));
      return route.fulfill({ status: 404, body: "" }).catch(() => {});
    }
    const [, n, width, height] = photo.map(Number);
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${FILLS[n % FILLS.length]}"/><circle cx="50%" cy="50%" r="${Math.min(width, height) / 3}" fill="${FILLS[(n + 2) % FILLS.length]}"/></svg>`,
    });
  });
  await context.routeWebSocket("**/*", (socket) => socket.close());
  context.on("page", (page) =>
    page.on("pageerror", (error) => pageErrors.push(error.message)),
  );
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  const origin = `chrome-extension://${new URL(worker.url()).host}`;
  await worker.evaluate(() =>
    chrome.storage.local.set({
      onboarding_complete: "true",
      wwoFeatureAccess: {
        features: { SCRAPS: { stage: "beta", available: true } },
        checkedAt: Date.now(),
      },
      wwoFeatureOverrides: { SCRAPS: true, SCRAP_COLLAGES: false },
    }),
  );
  const seeder = await context.newPage();
  await seeder.goto(`${origin}/options.html`);
  await seeder.evaluate(async (events) => {
    const db = await new Promise((ok, bad) => {
      const request = indexedDB.open("collection_events_db");
      request.onsuccess = () => ok(request.result);
      request.onerror = () => bad(request.error);
    });
    const write = db.transaction("events", "readwrite");
    for (const event of events) write.objectStore("events").put(event);
    await new Promise((ok, bad) => {
      write.oncomplete = ok;
      write.onerror = () => bad(write.error);
    });
    db.close();
    localStorage.setItem("scraps-drift-layout", "packed");
  }, history());

  const page = await context.newPage();
  await seeder.close();
  const scroller = page.locator(".scrap-collage__scroll");
  const tiles = page.locator(".scrap-collage__tile--packed");

  /** Where each scrap is laid out in the field, ignoring any glide under way. */
  const placed = () =>
    tiles.evaluateAll((all) =>
      all.map((tile) => ({
        key: tile.dataset.scrapKey,
        x: Number.parseFloat(tile.style.left),
        y: Number.parseFloat(tile.style.top),
        width: Number.parseFloat(tile.style.width),
        height: Number.parseFloat(tile.style.height),
        tilt: Number.parseFloat(
          tile.style.getPropertyValue("--scrap-rotation"),
        ),
      })),
    );

  /** The largest bare square on screen, and how much of the screen is covered. */
  const bareness = async () => {
    const view = await scroller.evaluate((element) => ({
      top: element.scrollTop,
      width: element.clientWidth,
      height: element.clientHeight,
      end: element.scrollHeight - 160,
    }));
    const cell = 6;
    const columns = Math.floor(view.width / cell);
    const rows = Math.floor(Math.min(view.height, view.end - view.top) / cell);
    const taken = new Uint8Array(columns * rows);
    for (const scrap of await placed()) {
      const turn = (Math.abs(scrap.tilt) * Math.PI) / 180;
      const width =
        scrap.width * Math.cos(turn) + scrap.height * Math.sin(turn);
      const height =
        scrap.width * Math.sin(turn) + scrap.height * Math.cos(turn);
      const left = scrap.x + (scrap.width - width) / 2;
      const top = scrap.y + (scrap.height - height) / 2 - view.top;
      for (
        let row = Math.max(0, Math.floor(top / cell));
        row < Math.min(rows, Math.ceil((top + height) / cell));
        row += 1
      ) {
        for (
          let column = Math.max(0, Math.floor(left / cell));
          column < Math.min(columns, Math.ceil((left + width) / cell));
          column += 1
        ) {
          taken[row * columns + column] = 1;
        }
      }
    }
    const run = new Uint16Array(columns * rows);
    let largest = 0;
    let covered = 0;
    for (let row = 0; row < rows; row += 1) {
      for (let column = 0; column < columns; column += 1) {
        const at = row * columns + column;
        if (taken[at]) {
          covered += 1;
          continue;
        }
        run[at] =
          row === 0 || column === 0
            ? 1
            : 1 +
              Math.min(run[at - 1], run[at - columns], run[at - columns - 1]);
        largest = Math.max(largest, run[at]);
      }
    }
    return {
      covered: Number((covered / (columns * rows)).toFixed(2)),
      largestHole: largest * cell,
    };
  };

  const checkOverlap = (scraps) => {
    for (let i = 0; i < scraps.length; i += 1) {
      for (let j = i + 1; j < scraps.length; j += 1) {
        const [a, b] = [scraps[i], scraps[j]];
        assert.ok(
          a.x >= b.x + b.width ||
            b.x >= a.x + a.width ||
            a.y >= b.y + b.height ||
            b.y >= a.y + a.height,
          `${a.key} and ${b.key} overlap`,
        );
      }
    }
  };

  for (const grouping of ["none", "site"]) {
    await page.goto(`${origin}/scraps.html`);
    await page.evaluate(
      (value) => localStorage.setItem("scraps-archive-group", value),
      grouping,
    );
    await page.reload();
    await tiles.first().waitFor({ state: "visible", timeout: 30_000 });
    // What the reader first sees, before the dead links have answered.
    const opening = await placed();
    const screen = await scroller.evaluate((element) => element.clientHeight);
    await page.waitForTimeout(1500);
    const settled = await placed();
    const movedWithin = (before, after, top) => {
      const now = new Map(after.map((scrap) => [scrap.key, scrap]));
      return before.filter((scrap) => {
        const next = now.get(scrap.key);
        return (
          scrap.y < top + screen &&
          scrap.y + scrap.height > top &&
          next &&
          (next.x !== scrap.x || next.y !== scrap.y)
        );
      }).length;
    };
    const movedAtOpening = movedWithin(opening, settled, 0);
    let movedWhileScrolling = 0;
    const report = [];
    for (let step = 0; step < 14; step += 1) {
      checkOverlap(await placed());
      const measured = await bareness();
      report.push(measured);
      if ([0, 3, 9].includes(step)) {
        await page.screenshot({ path: `${evidence}/${grouping}-${step}.png` });
      }
      const atEnd = await scroller.evaluate((element) => {
        const before = element.scrollTop;
        element.scrollTop += element.clientHeight * 0.8;
        return element.scrollTop === before;
      });
      if (atEnd) break;
      // Long enough to draw the new stretch, too soon for its links to answer.
      await page.waitForTimeout(60);
      const arriving = await placed();
      await page.waitForTimeout(900);
      movedWhileScrolling += movedWithin(
        arriving,
        await placed(),
        await scroller.evaluate((element) => element.scrollTop),
      );
    }
    console.log(
      JSON.stringify({
        grouping,
        movedAtOpening,
        movedWhileScrolling,
        covered: report.map((entry) => entry.covered),
        largestHole: report.map((entry) => entry.largestHole),
      }),
    );
    if (measureOnly) continue;
    assert.equal(
      movedWhileScrolling,
      0,
      "scraps on screen moved while scrolling",
    );
    for (const entry of report) {
      assert.ok(
        entry.largestHole <= LARGEST_HOLE,
        `packed field has a ${entry.largestHole}px hole`,
      );
    }
  }
  assert.deepEqual(pageErrors, []);
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
