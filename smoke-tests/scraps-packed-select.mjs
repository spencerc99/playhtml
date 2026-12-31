// ABOUTME: Verifies selecting and deleting packed scraps by dragging, in isolated Chromium with the built extension.
// ABOUTME: Collects scraps by browsing, drags across the packed field, deletes the selection, and reloads.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidence = process.env.PACKED_SELECT_EVIDENCE_DIR || "/tmp/packed-select";
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(resolve(tmpdir(), "wwo-packed-select-"));
const extension = resolve(workspace, "extension/dist/chrome-mv3");

const FILLS = [
  "#f0c77c",
  "#aecfd3",
  "#c4724e",
  "#4a9a8a",
  "#d9b8d0",
  "#7a8f3c",
];
const SIZES = [
  [600, 400],
  [400, 600],
  [500, 500],
  [800, 300],
];
const PHOTOS = 10;
// The history is filled out to this many copies of the browsed photos, enough
// that the field packs more than one chunk and a drag has to scroll.
const HISTORY = 400;

function photo(index) {
  const [width, height] = SIZES[index % SIZES.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${FILLS[index % FILLS.length]}"/><circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 3}" fill="${FILLS[(index + 2) % FILLS.length]}"/><text x="24" y="60" font-size="44" font-family="sans-serif" fill="#fffdf9">${index}</text></svg>`;
}

const server = createServer((request, response) => {
  const match = request.url.match(/^\/photo\/(\d+)\.svg/);
  if (match) {
    response.setHeader("content-type", "image/svg+xml");
    response.end(photo(Number(match[1])));
    return;
  }
  if (request.url === "/favicon.ico") {
    response.writeHead(404);
    response.end();
    return;
  }
  response.setHeader("content-type", "text/html");
  response.end(`<!doctype html><title>moss notes</title>
<style>body{margin:40px}img{width:300px;margin:6px}</style>
<h1>Field notes from moss</h1>
${Array.from({ length: PHOTOS }, (_, n) => `<img alt="moss ${n}" src="/photo/${n}.svg">`).join("\n")}`);
});
await new Promise((ok, bad) => {
  server.once("error", bad);
  server.listen(0, "127.0.0.1", ok);
});
const origin = `http://127.0.0.1:${server.address().port}`;

let context;
const pageErrors = [];
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : { channel: "chromium" }),
    headless: true,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return url.protocol === "chrome-extension:" || url.hostname === "127.0.0.1"
      ? route.continue()
      : route.abort("blockedbyclient");
  });
  await context.routeWebSocket("**/*", (socket) => socket.close());
  context.on("page", (page) =>
    page.on("pageerror", (error) => pageErrors.push(error.message)),
  );
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  const extensionOrigin = `chrome-extension://${new URL(worker.url()).host}`;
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

  const stored = () =>
    worker.evaluate(async () => {
      const db = await new Promise((ok) => {
        const request = indexedDB.open("collection_events_db");
        request.onsuccess = () => ok(request.result);
      });
      const rows = await new Promise((ok) => {
        const request = db
          .transaction("events")
          .objectStore("events")
          .index("type")
          .getAll("element");
        request.onsuccess = () => ok(request.result);
      });
      db.close();
      return rows;
    });

  // Browse so the real collector gathers the first photos.
  const visit = await context.newPage();
  await visit.goto(`${origin}/moss`, { waitUntil: "load" });
  await visit.waitForTimeout(1000);
  for (let step = 0; step < 4; step += 1) {
    await visit.mouse.wheel(0, 500);
    await visit.waitForTimeout(400);
  }
  let rows = [];
  for (let wait = 0; wait < 30 && rows.length < 4; wait += 1) {
    await visit.waitForTimeout(500);
    rows = await stored();
  }
  await visit.close();
  const photos = rows.filter((row) => row.data?.kind === "image");
  console.log(JSON.stringify({ browsed: rows.length, photos: photos.length }));
  assert.ok(photos.length >= 3, "browsing collected too few photos");

  // Fill in a longer history from those records.
  await worker.evaluate(
    async ({ photos, copies }) => {
      const db = await new Promise((ok) => {
        const request = indexedDB.open("collection_events_db");
        request.onsuccess = () => ok(request.result);
      });
      const tx = db.transaction("events", "readwrite");
      for (let copy = 1; copy <= copies; copy += 1) {
        for (const [index, row] of photos.entries()) {
          const next = structuredClone(row);
          next.id = `${row.id}-${copy}`;
          next.ts = row.ts - copy * 60_000;
          // A multiple of a hundred keeps each copy's shape the original's.
          next.data.src = row.data.src.replace(
            /photo\/(\d+)/,
            (_, n) => `photo/${copy * 100 + Number(n)}`,
          );
          // The page folds pictures with one fingerprint into one scrap.
          if (next.data.contentHash) {
            next.data.contentHash = (copy * 100 + index)
              .toString(16)
              .padStart(next.data.contentHash.length, "0");
          }
          tx.objectStore("events").put(next);
        }
      }
      await new Promise((ok, bad) => {
        tx.oncomplete = ok;
        tx.onerror = () => bad(tx.error);
      });
      db.close();
    },
    { photos, copies: Math.ceil(HISTORY / photos.length) },
  );
  const total = (await stored()).length;

  const page = await context.newPage();
  await page.goto(`${extensionOrigin}/scraps.html`);
  const tiles = page.locator(".scrap-collage__tile");
  const selected = page.locator(".scrap-collage__tile--selected");
  const hint = page.locator(".scrap-collage__selection-hint");
  const scroller = page.locator(".scrap-collage__scroll");
  const view = (name) =>
    page
      .locator('[aria-label="Scrap view"]')
      .getByRole("button", { name, exact: true });
  await tiles.first().waitFor({ state: "visible", timeout: 30000 });
  await view("packed").click();
  // Dragging is offered once the whole archive has loaded.
  await page.locator(".scrap-collage__scroll--selectable").waitFor();
  await page.waitForTimeout(1000);

  const keys = (locator) =>
    locator.evaluateAll((all) =>
      all.map((tile) => tile.getAttribute("data-scrap-key")).sort(),
    );
  const box = await scroller.boundingBox();
  const from = { x: box.x + 2, y: box.y + 2 };
  const to = { x: box.x + 520, y: box.y + 330 };

  // A drag selects exactly the scraps its rectangle touches, as they are drawn:
  // ask the browser what sits at a grid of points under it.
  await page.mouse.move(2, 2);
  const under = await page.evaluate(
    ({ from, to }) => {
      const found = new Set();
      for (let x = from.x; x <= to.x; x += 2) {
        for (let y = from.y; y <= to.y; y += 2) {
          for (const element of document.elementsFromPoint(x, y)) {
            const tile = element.closest("[data-scrap-key]");
            if (tile) found.add(tile.getAttribute("data-scrap-key"));
          }
        }
      }
      return [...found].sort();
    },
    { from, to },
  );
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.locator(".scrap-collage__marquee").waitFor();
  await page.screenshot({ path: `${evidence}/1-dragging.png` });
  await page.mouse.up();
  assert.ok(under.length > 2, "the drag covered too few scraps to mean much");
  assert.deepEqual(await keys(selected), under);
  assert.equal(await hint.textContent(), `${under.length} selected`);
  assert.equal(
    await page.getByRole("dialog").count(),
    0,
    "a drag opened a scrap",
  );

  // While scraps are selected, a click takes one out and puts it back.
  await selected.first().click();
  assert.equal(await selected.count(), under.length - 1);
  await page.keyboard.press("Escape");
  assert.equal(await selected.count(), 0);

  // A drag that starts on a scrap selects it, and shift adds to a selection.
  const tileBox = await tiles.first().boundingBox();
  await page.mouse.move(tileBox.x + 10, tileBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(tileBox.x + 30, tileBox.y + 30, { steps: 4 });
  await page.mouse.up();
  const small = await selected.count();
  assert.ok(small >= 1);
  await page.keyboard.down("Shift");
  const otherBox = await page
    .locator(".scrap-collage__tile:not(.scrap-collage__tile--selected)")
    .first()
    .boundingBox();
  await page.mouse.move(otherBox.x + 10, otherBox.y + 10);
  await page.mouse.down();
  await page.mouse.move(otherBox.x + 30, otherBox.y + 30, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  assert.ok((await selected.count()) > small, "shift did not add to it");

  // Changing views lets go of the selection.
  await view("archive").click();
  assert.equal(await hint.count(), 0);
  await view("packed").click();
  await page.waitForTimeout(800);
  assert.equal(await selected.count(), 0);

  // Held against the bottom edge, a drag scrolls and keeps selecting past the
  // scraps on screen and past the first packed chunk.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 20, box.y + box.height - 4, {
    steps: 8,
  });
  await page.waitForFunction(
    () =>
      parseInt(
        document.querySelector(".scrap-collage__selection-hint")?.textContent,
      ) > 200,
    null,
    { timeout: 20000 },
  );
  await page.screenshot({ path: `${evidence}/2-scrolled-drag.png` });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForTimeout(500);

  // Deleting a selection removes those scraps for good and closes the gaps.
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  const doomed = await keys(selected);
  assert.deepEqual(doomed, under);
  await page.mouse.move(box.x + box.width - 5, box.y + 5);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${evidence}/3-selected.png` });
  await page
    .getByRole("button", { name: `delete these ${doomed.length}` })
    .click();
  await page.getByRole("button", { name: "delete", exact: true }).click();
  await hint.waitFor({ state: "detached" });
  await page.waitForTimeout(1000);
  assert.ok((await keys(tiles)).every((key) => !doomed.includes(key)));
  await page.screenshot({ path: `${evidence}/4-deleted.png` });
  await page.reload();
  await tiles.first().waitFor({ state: "visible", timeout: 30000 });
  await page.waitForTimeout(1000);
  assert.ok((await keys(tiles)).every((key) => !doomed.includes(key)));
  const left = (await stored()).length;
  assert.equal(left, total - doomed.length, "wrong number of records left");
  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ total, deleted: doomed.length, left }));
  console.log("ok");
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
