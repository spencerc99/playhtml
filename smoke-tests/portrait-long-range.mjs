// ABOUTME: Checks that the portrait page loads a date range too large for one browser message.
// ABOUTME: Seeds the built extension with months of cursor movement, opens the range, and times it.

// Build first with `VITE_WORKER_URL=http://127.0.0.1:18787 bun run build-extension`.
//
//   node smoke-tests/portrait-long-range.mjs
//   EVENTS=1000000 SHOTS_DIR=/tmp/shots node smoke-tests/portrait-long-range.mjs

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const EVENTS = Number(process.env.EVENTS ?? 150_000);
const DAYS = Number(process.env.DAYS ?? 90);
const POINTS_PER_VISIT = Number(process.env.POINTS_PER_VISIT ?? 40);
const { SHOTS_DIR } = process.env;

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath =
  process.env.EXT_PATH ?? resolve(workspace, "extension/dist/chrome-mv3");
const profile = await mkdtemp(resolve(tmpdir(), "wwo-portrait-range-"));

const context = await chromium.launchPersistentContext(profile, {
  ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
    : { channel: "chromium" }),
  headless: true,
  viewport: { width: 1280, height: 800 },
  deviceScaleFactor: SHOTS_DIR ? 2 : 1,
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  ],
});

try {
  const isExtensionWorker = (sw) => sw.url().startsWith("chrome-extension://");
  const worker =
    context.serviceWorkers().find(isExtensionWorker) ??
    (await context.waitForEvent("serviceworker", {
      predicate: isExtensionWorker,
    }));
  const id = new URL(worker.url()).host;

  const seedStart = Date.now();
  const { bytes, distancePx } = await worker.evaluate(
    async ({ EVENTS, DAYS, POINTS_PER_VISIT }) => {
      while (
        !(await indexedDB.databases()).some(
          (db) => db.name === "collection_events_db" && db.version >= 16,
        )
      ) {
        await new Promise((done) => setTimeout(done, 100));
      }
      const db = await new Promise((done, fail) => {
        const request = indexedDB.open("collection_events_db");
        request.onsuccess = () => done(request.result);
        request.onerror = () => fail(request.error);
      });
      const pid = `pk_${"a1b2c3d4e5".repeat(13)}`;
      const dayMs = 24 * 60 * 60 * 1000;
      const visits = Math.ceil(EVENTS / POINTS_PER_VISIT);
      const start = Date.now() - DAYS * dayMs;
      const visitMs = ((DAYS - 1) * dayMs) / visits;
      let bytes = 0;
      let distancePx = 0;
      let previous = null;
      const makeEvent = (index) => {
        const visit = Math.floor(index / POINTS_PER_VISIT);
        const step = index % POINTS_PER_VISIT;
        const along = step / POINTS_PER_VISIT;
        const path = `/articles/${visit % 3000}/a-page-with-an-ordinary-address`;
        const host = `site-${visit % 200}.example`;
        return {
          id: crypto.randomUUID(),
          type: "cursor",
          ts: Math.floor(start + visit * visitMs + step * 60),
          data: {
            x: 0.1 + (visit % 23) / 40 + along * 0.3,
            y: 0.15 + (visit % 17) / 30 + Math.sin(along * 6 + visit) * 0.08,
            scrollX: 0,
            scrollY: 0,
            event: "move",
            cursor: "default",
            t: "main > p:nth-child(2)",
          },
          meta: {
            pid,
            sid: `sid_${"0123456789".repeat(3)}_${Math.floor(visit / 20)}`,
            url: `https://${host}${path}`,
            vw: 1280,
            vh: 800,
            tz: "Australia/Hobart",
          },
          domain: host,
          normalizedUrl: `https://${host}${path}`,
          uploadState: "uploaded",
          uploaded: true,
        };
      };
      for (let from = 0; from < EVENTS; from += 5000) {
        await new Promise((done, fail) => {
          const transaction = db.transaction("events", "readwrite", {
            durability: "relaxed",
          });
          const store = transaction.objectStore("events");
          for (let i = from; i < Math.min(EVENTS, from + 5000); i++) {
            const event = makeEvent(i);
            if (from === 0) bytes += JSON.stringify(event).length;
            if (i % POINTS_PER_VISIT > 0) {
              const dx = (event.data.x - previous.data.x) * event.meta.vw;
              const dy = (event.data.y - previous.data.y) * event.meta.vh;
              distancePx += Math.sqrt(dx * dx + dy * dy);
            }
            previous = event;
            store.put(event);
          }
          transaction.oncomplete = done;
          transaction.onerror = () => fail(transaction.error);
        });
      }
      // The seeded events skip the totals, so mark those as already built.
      await new Promise((done, fail) => {
        const transaction = db.transaction("domain_stats", "readwrite");
        const stats = transaction.objectStore("domain_stats");
        for (const key of [
          "__stats_backfill_state__",
          "__days_backfill_state__",
        ])
          stats.put({ key, state: "complete" });
        transaction.oncomplete = done;
        transaction.onerror = () => fail(transaction.error);
      });
      db.close();
      return {
        bytes: (bytes / Math.min(EVENTS, 5000)) * EVENTS,
        distancePx,
      };
    },
    { EVENTS, DAYS, POINTS_PER_VISIT },
  );
  const megabytes = Math.round(bytes / 1024 / 1024);
  console.log(
    `seeded ${EVENTS} events, ${megabytes} MB, in ${Date.now() - seedStart} ms`,
  );
  assert(megabytes > 64, `${megabytes} MB fits in one message; raise EVENTS`);

  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("crash", () => problems.push("the page crashed"));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  const shot = async (name) => {
    if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/${name}.png` });
  };
  await page.goto(`chrome-extension://${id}/portrait.html`);

  // Pick the range as a person would: the first day, then the last.
  await page.getByRole("button", { name: "\u25BC" }).click({ timeout: 60_000 });
  const days = page.locator("[data-day]");
  const allDays = (
    await days.evaluateAll((cells) => cells.map((cell) => cell.dataset.day))
  ).sort();
  await page.locator(`[data-day="${allDays[0]}"]`).click();
  await page.waitForTimeout(300);
  const started = Date.now();
  await page.locator(`[data-day="${allDays.at(-1)}"]`).click();
  const status = page.getByRole("status");
  await status.waitFor({ timeout: 5_000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await shot("loading");
  const seenProgress = new Set();
  while (await status.count()) {
    seenProgress.add(await status.textContent().catch(() => ""));
    await page.waitForTimeout(250);
    if (problems.length > 0 || Date.now() - started > 600_000) break;
  }
  const loadedMs = Date.now() - started;
  // Two frames after the trails are handed over, the canvas is moving.
  await page
    .waitForFunction(
      () => document.querySelector(".trails-svg path[d]"),
      null,
      { timeout: 120_000 },
    )
    .catch(() => problems.push("no trail was drawn"));
  const drawnMs = Date.now() - started;
  await page.waitForTimeout(8_000);
  await shot("loaded");

  const measured = await page.evaluate(async () => {
    const start = performance.now();
    let frames = 0;
    while (performance.now() - start < 3000) {
      await new Promise((done) => requestAnimationFrame(done));
      frames++;
    }
    return {
      fps: Math.round(frames / 3),
      heapMB: Math.round(performance.memory.usedJSHeapSize / 1024 / 1024),
      nodes: document.querySelectorAll("*").length,
    };
  });
  const card = await page.evaluate(() => document.body.innerText);
  console.log({
    range: `${allDays[0]} to ${allDays.at(-1)}`,
    loadedMs,
    drawnMs,
    ...measured,
    progress: [...seenProgress].length,
  });
  const metres = (distancePx * 0.311) / 1000;
  const expected =
    metres < 1000
      ? `${metres.toFixed(1)} m`
      : `${(metres / 1000).toFixed(2)} km`;
  console.log(
    `cursor distance: expected ${expected}, card has it: ${card.includes(expected)}`,
  );
  if (problems.length)
    console.log(
      "problems:",
      problems.map((p) => p.slice(0, 300)),
    );
  assert.deepEqual(problems, []);
  assert(card.includes(expected), `the card should say ${expected}:\n${card}`);
  console.log("the whole range loaded");
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
