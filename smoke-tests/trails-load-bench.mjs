// ABOUTME: Measures how long the page trails overlay takes to load with a large local history.
// ABOUTME: Seeds the extension's IndexedDB with many events on one site, then times open, reopen and revisit.

// Build first with `VITE_WORKER_URL=http://127.0.0.1:18787 bun run build-extension`.
//
//   node smoke-tests/trails-load-bench.mjs                      # seed, then time
//   PAGE_EVENTS=150000 SITE_EVENTS=150000 CURSOR_EVERY=200 ...  # a page read by scrolling
//   MAX_OPEN_MS=2000 ...                                        # exit 1 if any open is slower

import { createServer } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const PORT = 18787;
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
// EXT_PATH and PROFILE let a run reuse an earlier run's history: seed with
// SEED_ONLY=1, then time a fresh start of the same profile with SKIP_SEED=1
// (WAIT_FILL=1 first waits for the background fill of the trails lookup).
const extensionPath =
  process.env.EXT_PATH ?? resolve(workspace, "extension/dist/chrome-mv3");
const profile =
  process.env.PROFILE ?? (await mkdtemp(resolve(tmpdir(), "wwo-trails-bench-")));
const origin = `http://127.0.0.1:${PORT}`;
const PAGE_PATH = "/wiki/Trail_page";
const OTHER_PAGE_PATH = "/wiki/Other_page";
const PAGE_EVENTS = Number(process.env.PAGE_EVENTS ?? 40000);
const SITE_EVENTS = Number(process.env.SITE_EVENTS ?? 300000);
const OTHER_SITE_EVENTS = Number(process.env.OTHER_SITE_EVENTS ?? 0);
const CURSOR_EVERY = Number(process.env.CURSOR_EVERY ?? 3);

const server = createServer((request, response) => {
  const url = new URL(request.url, origin);
  if (url.pathname.startsWith("/wiki/") || url.pathname === "/") {
    response.writeHead(200, { "content-type": "text/html" });
    return response.end(`<!doctype html><html><head><title>${url.pathname}</title>
      <style>body{font:20px Georgia,serif;margin:80px;background:#fff;color:#34312c}main{max-width:720px}</style>
      </head><body><main><h1>${url.pathname}</h1>
      <p>${"Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(40)}</p>
      </main></body></html>`);
  }
  response.writeHead(204, { "access-control-allow-origin": "*" });
  response.end();
});
await new Promise((done) => server.listen(PORT, "127.0.0.1", done));

const context = await chromium.launchPersistentContext(profile, {
  ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
    : { channel: "chromium" }),
  headless: true,
  viewport: { width: 1100, height: 760 },
  args: [
    `--disable-extensions-except=${extensionPath}`,
    `--load-extension=${extensionPath}`,
    "--disable-background-networking",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  ],
});
await context.routeWebSocket("**/*", (socket) => socket.close());
const isExtensionWorker = (sw) => sw.url().startsWith("chrome-extension://");
const worker =
  context.serviceWorkers().find(isExtensionWorker) ??
  (await context.waitForEvent("serviceworker", { predicate: isExtensionWorker }));
await worker.evaluate(async () => {
  while (!globalThis.chrome?.storage?.local) {
    await new Promise((done) => setTimeout(done, 100));
  }
});
worker.on("console", (m) => {
  if (/error|Error/.test(m.text())) console.log("[sw]", m.text().slice(0, 300));
});

console.log("running", await worker.evaluate(() => chrome.runtime.getManifest().version));
// Let the extension create (or upgrade) its database before seeding or timing.
const upgradeStart = Date.now();
await worker.evaluate(async (minVersion) => {
  while (true) {
    const dbs = await indexedDB.databases();
    if (dbs.some((db) => db.name === "collection_events_db" && db.version >= minVersion)) break;
    await new Promise((done) => setTimeout(done, 50));
  }
}, Number(process.env.MIN_DB_VERSION ?? 15));
if (!process.env.SKIP_SEED) await new Promise((d) => setTimeout(d, 3000));
console.log(
  "database:",
  JSON.stringify(await worker.evaluate(() => indexedDB.databases())),
  `(waited ${Date.now() - upgradeStart}ms)`,
);

if (process.env.SKIP_SEED) {
  // Same as after seeding: the seeded history has no stats aggregates.
  await worker.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("collection_events_db");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    await new Promise((res, rej) => {
      const tx = db.transaction("domain_stats", "readwrite");
      tx.objectStore("domain_stats").put({ key: "__stats_backfill_state__", state: "complete" });
      tx.objectStore("domain_stats").put({ key: "__days_backfill_state__", state: "complete" });
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  });
}

if (process.env.WAIT_FILL) {
  // Time the background fill of the trails lookup (event_keys) after an upgrade.
  const fillStart = Date.now();
  await worker.evaluate(async () => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("collection_events_db");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    while (true) {
      const state = await new Promise((res) => {
        const r = db.transaction("event_keys").objectStore("event_keys").get("__event_keys_backfill__");
        r.onsuccess = () => res(r.result?.state);
      });
      if (state === "complete") break;
      await new Promise((d) => setTimeout(d, 250));
    }
    db.close();
  });
  console.log(`event_keys filled in ${Date.now() - fillStart}ms`);
}

const seedStart = Date.now();
const seeded = process.env.SKIP_SEED ? "skipped" : await worker.evaluate(
  async ({ origin, PAGE_PATH, PAGE_EVENTS, SITE_EVENTS, OTHER_SITE_EVENTS, CURSOR_EVERY }) => {
    const db = await new Promise((res, rej) => {
      const r = indexedDB.open("collection_events_db");
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    const version = db.version;
    const indexes = [...db.transaction("events").objectStore("events").indexNames];
    const host = new URL(origin).host;
    const domain = new URL(origin).hostname;
    const types = ["cursor", "cursor", "cursor", "cursor", "cursor", "cursor", "viewport", "keyboard", "navigation"];
    const start = Date.now() - 120 * 24 * 3600 * 1000;
    let n = 0;
    // A page read mostly by scrolling: each visit of VISIT events has one
    // cursor stroke of VISIT / CURSOR_EVERY moves, the rest scrolls.
    const VISIT = 40 * CURSOR_EVERY;
    const PAGE_MIX = Array.from({ length: VISIT }, (_, i) =>
      i < VISIT / CURSOR_EVERY ? "cursor" : "viewport",
    );
    function makeEvent(path, i, total, d = domain, h = host, mix = types) {
      const type = mix[i % mix.length];
      const session = Math.floor(i / mix.length);
      const step = i % mix.length;
      const stroke = mix === types ? null : step / (mix.length / CURSOR_EVERY);
      return {
        id: crypto.randomUUID(),
        type,
        // A visit's events are 50ms apart, so its cursor stroke plays as one trail.
        ts:
          stroke === null
            ? start + Math.floor((i / total) * 119 * 24 * 3600 * 1000)
            : start +
              Math.floor((session / Math.ceil(total / mix.length)) * 119 * 24 * 3600 * 1000) +
              step * 50,
        data:
          type === "cursor" && stroke !== null
            ? {
                // One smooth stroke across the visible article per visit.
                x: 0.08 + stroke * 0.62 + (session % 7) * 0.01,
                y: 0.25 + ((session * 37) % 50) / 100 + Math.sin(stroke * 6 + session) * 0.06,
                scrollX: 0,
                scrollY: 0,
                event: "move",
                cursor: "default",
                t: "main > p",
              }
          : type === "cursor"
            ? { x: Math.random(), y: Math.random(), scrollX: 0, scrollY: Math.floor(Math.random() * 3000), event: "move", cursor: "default", t: "main > p:nth-child(2)" }
            : type === "viewport"
              ? { event: "scroll", scrollX: 0, scrollY: Math.floor(Math.random() * 3000) }
              : type === "keyboard"
                ? { t: "input#search", sequence: [{ type: "insert", text: "abc", position: 0 }] }
                : { event: "focus", visible_duration: 1000 },
        meta: { pid: "pk_bench", sid: `sid_${path}_${session}`, url: `http://${h}${path}`, vw: 1100, vh: 760, tz: "UTC" },
        domain: d,
        normalizedUrl: `https://${h}${path.toLowerCase()}`,
        uploadState: "uploaded",
        uploaded: true,
      };
    }
    async function put(batch) {
      await new Promise((res, rej) => {
        const tx = db.transaction("events", "readwrite");
        const s = tx.objectStore("events");
        for (const e of batch) s.put(e);
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    }
    let batch = [];
    for (let i = 0; i < PAGE_EVENTS; i++) {
      batch.push(makeEvent(PAGE_PATH, i, PAGE_EVENTS, domain, host, PAGE_MIX));
      if (batch.length === 5000) { await put(batch); n += batch.length; batch = []; }
    }
    for (let i = 0; i < SITE_EVENTS; i++) {
      batch.push(makeEvent(`/wiki/Article_${i % 2000}`, i, SITE_EVENTS));
      if (batch.length === 5000) { await put(batch); n += batch.length; batch = []; }
    }
    for (let i = 0; i < OTHER_SITE_EVENTS; i++) {
      batch.push(makeEvent(`/page_${i % 500}`, i, OTHER_SITE_EVENTS, "other.example", "other.example"));
      if (batch.length === 5000) { await put(batch); n += batch.length; batch = []; }
    }
    if (batch.length) { await put(batch); n += batch.length; }
    // The seeded events went straight into the events store, like history
    // stored before the trails lookup (event_keys) existed: mark the lookup
    // unfilled so the next start fills it, as after an update.
    // Seeded history skips the stats aggregates; mark them built so the
    // overlay's stats card does not rebuild them from every seeded event.
    await new Promise((res, rej) => {
      const tx = db.transaction("domain_stats", "readwrite");
      tx.objectStore("domain_stats").put({ key: "__stats_backfill_state__", state: "complete" });
      tx.objectStore("domain_stats").put({ key: "__days_backfill_state__", state: "complete" });
      tx.oncomplete = res;
      tx.onerror = () => rej(tx.error);
    });
    if (db.objectStoreNames.contains("event_keys")) {
      await new Promise((res, rej) => {
        const tx = db.transaction("event_keys", "readwrite");
        tx.objectStore("event_keys").clear();
        tx.objectStore("event_keys").put({ id: "__event_keys_backfill__", state: "running" });
        tx.oncomplete = res;
        tx.onerror = () => rej(tx.error);
      });
    }
    db.close();
    return { n, version, indexes };
  },
  { origin, PAGE_PATH, PAGE_EVENTS, SITE_EVENTS, OTHER_SITE_EVENTS, CURSOR_EVERY },
);
console.log(`seeded ${JSON.stringify(seeded)} in ${Date.now() - seedStart}ms`);

if (process.env.SEED_ONLY) {
  await context.close();
  server.close();
  process.exit(0);
}

const host = (page) => page.locator("#playhtml-historical-overlay-root");

async function timeOverlay(page, label) {
  const t0 = Date.now();
  await page.keyboard.press("Control+Shift+H");
  await host(page).waitFor({ state: "attached", timeout: 60000 });
  const tMount = Date.now() - t0;
  let state = "loading";
  while (Date.now() - t0 < 180000) {
    state = await host(page).getAttribute("data-wwo-trails-state").catch(() => null);
    if (state && state !== "loading") break;
    await page.waitForTimeout(25);
  }
  const ms = Date.now() - t0;
  console.log(`${label}: ${state} after ${ms}ms (mounted ${tMount}ms)`);
  if (state !== "ready" || (process.env.MAX_OPEN_MS && ms > Number(process.env.MAX_OPEN_MS))) {
    process.exitCode = 1;
  }
  return ms;
}

async function closeOverlay(page) {
  await page.keyboard.press("Control+Shift+H");
  await host(page).waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
}

async function wiggle(page, n = 120) {
  for (let i = 0; i < n; i++) {
    await page.mouse.move(100 + (i * 7) % 900, 100 + (i * 13) % 600);
    await page.waitForTimeout(10);
  }
}

const page = await context.newPage();
await page.goto(`${origin}${PAGE_PATH}`);
await page.waitForTimeout(1500);
await wiggle(page);
await timeOverlay(page, "page view, first open");
await closeOverlay(page);
await wiggle(page);
await timeOverlay(page, "page view, reopen");
await closeOverlay(page);

await page.goto(`${origin}${OTHER_PAGE_PATH}`);
await page.waitForTimeout(1000);
await wiggle(page);
await page.goto(`${origin}${PAGE_PATH}`);
await page.waitForTimeout(1000);
await wiggle(page);
await timeOverlay(page, "page view, revisit");
await closeOverlay(page);

await page.goto(`${origin}/`);
await page.waitForTimeout(1000);
await timeOverlay(page, "site view (root)");
await closeOverlay(page);
await timeOverlay(page, "site view, reopen");
await closeOverlay(page);

if (process.env.SHOTS_DIR) {
  // The same moment in both builds: two seconds after opening trails on the
  // busy page, then once it has had time to play.
  await page.goto(`${origin}${PAGE_PATH}`);
  await page.waitForTimeout(1000);
  await page.keyboard.press("Control+Shift+H");
  await page.waitForTimeout(2000);
  await page.screenshot({ path: `${process.env.SHOTS_DIR}/2s-after-open.png` });
  await page.waitForTimeout(6000);
  await page.screenshot({ path: `${process.env.SHOTS_DIR}/8s-after-open.png` });
  await closeOverlay(page);
}

if (process.env.SHOT) {
  await page.goto(`${origin}${PAGE_PATH}`);
  await page.waitForTimeout(1000);
  await timeOverlay(page, "page view for screenshot");
  // Let the stats card finish too, so the picture shows the settled overlay.
  const cardStart = Date.now();
  while (Date.now() - cardStart < 120000) {
    const text = await host(page).evaluate((el) => el.shadowRoot?.textContent ?? "");
    if (!text.includes("loading...")) break;
    await page.waitForTimeout(250);
  }
  console.log(`stats card settled after ${Date.now() - cardStart}ms more`);
  await page.waitForTimeout(2500);
  await page.screenshot({ path: process.env.SHOT });
}

await context.close();
server.close();
