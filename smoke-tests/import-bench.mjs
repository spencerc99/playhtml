// ABOUTME: Measures how long importing a large export takes, split into events, pictures and stats.
// ABOUTME: Generates a file shaped like a real year of browsing, then checks what was stored.

// Build first with `VITE_WORKER_URL=http://127.0.0.1:18787 bun run build-extension`.
//
//   node smoke-tests/import-bench.mjs                     # 275k events, 1,860 pictures
//   EVENTS=2750000 PICTURES=18600 ...                     # the size of a heavy user's year
//   EXT_PATH=/path/to/other/build FILE=/tmp/x.json.gz ... # compare builds on one file
//   TWICE=1 ...                                           # import the same file again after
//
// Prints one JSON line. `digest` covers every stored event, lookup row, total
// and picture, so two builds that store the same thing print the same digest.

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createGzip } from "node:zlib";
import { chromium } from "@playwright/test";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extension =
  process.env.EXT_PATH ?? resolve(workspace, "extension/dist/chrome-mv3");
const EVENTS = Number(process.env.EVENTS ?? 275_000);
const PICTURES = Number(process.env.PICTURES ?? 1_860);
const file =
  process.env.FILE ??
  resolve(tmpdir(), `wwo-import-bench-${EVENTS}-${PICTURES}.json.gz`);

/** Small seeded generator, so every run imports the same file. */
function seededRandom(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The mix and sizes follow a real export of 2.75 million events: 74% cursor,
 * 14% viewport, 10% navigation, 2% scraps, 40 events a page address, and
 * pictures averaging about 45 KB.
 */
async function writeExport(path) {
  const random = seededRandom(7);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const hex = (length) =>
    Array.from({ length }, () => Math.floor(random() * 16).toString(16)).join(
      "",
    );
  const gzip = createGzip({ level: 6 });
  const out = createWriteStream(path);
  gzip.pipe(out);
  const write = async (text) => {
    if (!gzip.write(text)) await once(gzip, "drain");
  };

  const sites = Array.from(
    { length: Math.max(20, Math.round(EVENTS / 590)) },
    (_, i) => `site${i}.example.com`,
  );
  const pages = Array.from(
    { length: Math.max(50, Math.round(EVENTS / 40)) },
    () => {
      const site = sites[Math.floor(random() ** 3 * sites.length)];
      const path = `/${hex(6)}/${hex(24)}`;
      return {
        site,
        url: `https://www.${site}${path}?ref=${hex(8)}`,
        normalizedUrl: `https://${site}${path}`,
      };
    },
  );
  const pid = `pk_${hex(130)}`;
  const zones = ["America/Los_Angeles", "America/New_York", "Asia/Tokyo"];
  const scraps = Math.round(EVENTS * 0.0177);
  await write(
    `{"version":1,"exportedAt":1787000000000,"packedIn":"Chrome","contents":${JSON.stringify(
      {
        history: EVENTS - scraps,
        scraps,
        collages: 0,
        pictures: PICTURES,
        you: false,
      },
    )},"events":[`,
  );

  const start = Date.UTC(2026, 0, 5);
  const step = (340 * 86_400_000) / EVENTS;
  let page = pages[0];
  let sid = `sid_${hex(36)}`;
  let focused = false;
  let written = 0;
  let scrapsWritten = 0;
  for (let i = 0; i < EVENTS; i++) {
    const ts = Math.floor(start + i * step + random() * step);
    const wantsScrap = Math.floor((i + 1) * (scraps / EVENTS)) > scrapsWritten;
    const roll = random();
    let type;
    let data;
    if (wantsScrap) {
      scrapsWritten++;
      type = "element";
      data =
        random() < 0.52
          ? {
              kind: "image",
              src: `https://cdn.${page.site}/${hex(32)}.jpg`,
              naturalWidth: 1280,
              naturalHeight: 720,
              alt: hex(30),
              pageTitle: `A page about ${hex(20)}`,
            }
          : {
              kind: "heading",
              text: `Heading ${hex(30)}`,
              fontFamily: "Georgia, serif",
              fontSize: "32px",
              fontWeight: "700",
              color: "rgb(20, 20, 20)",
              pageTitle: `A page about ${hex(20)}`,
            };
    } else if (roll < 0.1) {
      type = "navigation";
      if (focused) {
        data = { event: random() < 0.7 ? "blur" : "beforeunload" };
        focused = false;
      } else {
        page = pages[Math.floor(random() ** 2 * pages.length)];
        if (random() < 0.1) sid = `sid_${hex(36)}`;
        focused = true;
        data = {
          event: "focus",
          title: `A page about ${hex(20)}`,
          favicon_url: `https://${page.site}/favicon.ico`,
          referrer: pick(pages).url,
        };
      }
    } else if (roll < 0.24) {
      type = "viewport";
      data = {
        event: "scroll",
        scrollX: 0,
        scrollY: random(),
        quantity: Math.floor(random() * 900),
        duration: Math.floor(random() * 4000),
      };
    } else {
      type = "cursor";
      data = {
        x: random(),
        y: random(),
        event: pick(["move", "move", "move", "move", "cursor_change", "click"]),
        cursor: "pointer",
        t: `body > div.${hex(6)} > main > p:nth-child(${Math.floor(random() * 30)})`,
      };
    }
    const event = {
      id: `${ts.toString(36)}-${hex(12)}`,
      type,
      ts,
      data,
      meta: {
        pid,
        sid,
        url: page.url,
        vw: 1512,
        vh: 861,
        tz: zones[Math.floor(i / (EVENTS / 12)) % 3],
        cursor_color: "#4a9a8a",
      },
      domain: page.site,
      normalizedUrl: page.normalizedUrl,
    };
    await write((written++ ? "," : "") + JSON.stringify(event));
  }
  await write(`],"images":[`);
  const bytes = Buffer.alloc(180_000);
  for (let at = 0; at < bytes.length; at += 4)
    bytes.writeUInt32LE(Math.floor(random() * 4294967296), at);
  for (let i = 0; i < PICTURES; i++) {
    const size = Math.floor(4_000 + random() ** 2 * 125_000);
    const from = Math.floor(random() * (bytes.length - size));
    const picture = Buffer.from(bytes.subarray(from, from + size));
    picture.writeUInt32LE(i, 0);
    await write(
      (i ? "," : "") +
        JSON.stringify({
          hash: createHash("sha256").update(picture).digest("hex"),
          srcs: Array.from(
            { length: random() < 0.15 ? 3 : 1 },
            () => `https://cdn.${pick(sites)}/${hex(32)}.jpg`,
          ),
          form: "full",
          mimeType: "image/webp",
          width: 640,
          height: 480,
          base64: picture.toString("base64"),
        }),
    );
  }
  await write(`],"collages":[],"identity":null}`);
  gzip.end();
  await once(out, "close");
}

if (!existsSync(file)) await writeExport(file);

const server = createServer((request, response) => {
  request.resume();
  response.writeHead(200, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
  });
  response.end('{"inserted":0,"duplicates":0}');
});
const port = Number(process.env.WORKER_PORT ?? 18787);
await new Promise((done) => server.listen(port, "127.0.0.1", done));

const profile = await mkdtemp(resolve(tmpdir(), "wwo-import-bench-profile-"));
const context = await chromium.launchPersistentContext(profile, {
  ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
    ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
    : { channel: "chromium" }),
  headless: true,
  viewport: { width: 1100, height: 860 },
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "--disable-background-networking",
    "--no-proxy-server",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
  ],
});

/** Everything the import stored, as one hash per store. */
async function readStored(page) {
  return page.evaluate(async () => {
    const hex = (buffer) =>
      Array.from(new Uint8Array(buffer), (b) =>
        b.toString(16).padStart(2, "0"),
      ).join("");
    // Property order differs between builds without meaning anything.
    const ordered = (value) => {
      if (Array.isArray(value)) return value.map(ordered);
      if (value instanceof Blob) return { blob: value.size, type: value.type };
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.keys(value)
            .filter((key) => key !== "storedAt" && key !== "uploadState")
            .sort()
            .map((key) => [key, ordered(value[key])]),
        );
      return value;
    };
    const result = {};
    for (const name of ["collection_events_db", "scrap_image_copies_db"]) {
      const db = await new Promise((res, rej) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => res(request.result);
        request.onerror = () => rej(request.error);
      });
      for (const storeName of db.objectStoreNames) {
        let digest = "";
        let count = 0;
        let after = null;
        while (true) {
          const [keys, rows] = await new Promise((res, rej) => {
            const store = db.transaction(storeName).objectStore(storeName);
            const range =
              after === null ? null : IDBKeyRange.lowerBound(after, true);
            const keysRequest = store.getAllKeys(range, 5_000);
            const request = store.getAll(range, 5_000);
            request.onsuccess = () => res([keysRequest.result, request.result]);
            request.onerror = () => rej(request.error);
          });
          if (rows.length === 0) break;
          after = keys[keys.length - 1];
          count += rows.length;
          const text = digest + JSON.stringify(rows.map(ordered));
          digest = hex(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(text),
            ),
          );
        }
        result[storeName] = { count, digest: digest.slice(0, 12) };
      }
      db.close();
    }
    return result;
  });
}

/** Seconds until the trails lookup covers everything imported. */
async function waitForKeys(page) {
  const start = Date.now();
  const filled = () =>
    page.evaluate(async () => {
      const db = await new Promise((res, rej) => {
        const request = indexedDB.open("collection_events_db");
        request.onsuccess = () => res(request.result);
        request.onerror = () => rej(request.error);
      });
      const row = await new Promise((res, rej) => {
        const request = db
          .transaction("event_keys")
          .objectStore("event_keys")
          .get("__event_keys_backfill__");
        request.onsuccess = () => res(request.result);
        request.onerror = () => rej(request.error);
      });
      db.close();
      return row?.state === "complete";
    });
  while (!(await filled())) await new Promise((done) => setTimeout(done, 500));
  return Number(((Date.now() - start) / 1000).toFixed(1));
}

/** Reads the newest cursor trails of a page and the busiest site, as the overlay does. */
async function readTrails(page) {
  return page.evaluate(async () => {
    const ask = async (message) => {
      const start = performance.now();
      const { success, events } = await chrome.runtime.sendMessage({
        ...message,
        options: { type: "cursor", limit: 200 },
      });
      return {
        ms: Math.round(performance.now() - start),
        ids: success ? events.map((event) => event.id).join() : "failed",
      };
    };
    const { stats } = await new Promise((res, rej) => {
      const request = indexedDB.open("collection_events_db");
      request.onerror = () => rej(request.error);
      request.onsuccess = () => {
        const db = request.result;
        const all = db
          .transaction("domain_stats")
          .objectStore("domain_stats")
          .getAll();
        all.onsuccess = () => {
          db.close();
          res({ stats: all.result.filter((row) => row.domain) });
        };
      };
    });
    const busiest = (rows) =>
      rows.sort(
        (a, b) => (b.eventsByType.cursor ?? 0) - (a.eventsByType.cursor ?? 0),
      )[0];
    const site = busiest(stats.filter((row) => !row.key.includes("::"))).domain;
    const url = busiest(
      stats.filter((row) => row.key.includes("::")),
    ).key.split("::")[1];
    return {
      page: await ask({ type: "QUERY_EVENTS_BY_URL", url }),
      site: await ask({ type: "QUERY_EVENTS_BY_DOMAIN", domain: site }),
    };
  });
}

/** Import through Settings, timing each row of the progress card. */
async function importOnce(page) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import data" }).click();
  await (await chooser).setFiles(file);
  const button = page.getByRole("button", { name: "Import", exact: true });
  await button.waitFor();
  await page.evaluate(() => {
    const seen = (window.__importTimes = { start: performance.now() });
    let last = performance.now();
    seen.longestFrame = 0;
    const tick = () => {
      const now = performance.now();
      seen.longestFrame = Math.max(seen.longestFrame, now - last);
      last = now;
      const text = document.body.innerText;
      if (
        !seen.pictures &&
        /Saved pictures[^\n]*\n?[^\n]*[1-9][\d,]* of/.test(text)
      )
        seen.pictures = now;
      if (!seen.stats && /Updating stats/i.test(text)) seen.stats = now;
      const outcome = text.match(
        /Imported [\d,]+ events[^\n]*|Import failed[^\n]*/,
      );
      if (outcome) {
        seen.end = now;
        seen.outcome = outcome[0];
        return;
      }
      setTimeout(tick, 16);
    };
    tick();
  });
  await button.click();
  await page.waitForFunction(() => window.__importTimes.end, null, {
    timeout: 3_600_000,
    polling: 250,
  });
  const t = await page.evaluate(() => window.__importTimes);
  const seconds = (from, to) => Number(((to - from) / 1000).toFixed(2));
  const pictures = t.pictures ?? t.stats;
  return {
    total: seconds(t.start, t.end),
    events: seconds(t.start, pictures),
    pictures: seconds(pictures, t.stats),
    stats: seconds(t.stats, t.end),
    longestFrameMs: Math.round(t.longestFrame),
    outcome: t.outcome,
  };
}

try {
  while (!context.pages().some((p) => p.url().endsWith("/setup.html")))
    await new Promise((done) => setTimeout(done, 100));
  const setup = context.pages().find((p) => p.url().endsWith("/setup.html"));
  const origin = setup.url().replace(/\/setup\.html$/, "");
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("[page]", error.message));
  await page.goto(`${origin}/options.html#your-data`);
  await setup.close();
  const result = { build: extension, ...(await importOnce(page)) };
  const trails = await readTrails(page);
  if (!process.env.SKIP_DIGEST) {
    result.keysFilledAfter = await waitForKeys(page);
    const filled = await readTrails(page);
    result.trailsMs = {
      rightAfter: { page: trails.page.ms, site: trails.site.ms },
      onceFilled: { page: filled.page.ms, site: filled.site.ms },
    };
    result.trailsDigest = createHash("sha256")
      .update(`${filled.page.ids}|${filled.site.ids}`)
      .digest("hex")
      .slice(0, 12);
    result.trailsCount = filled.site.ids.split(",").length;
  }
  if (process.env.TWICE) {
    await page.reload();
    result.again = await importOnce(page);
  }
  if (!process.env.SKIP_DIGEST) result.stored = await readStored(page);
  console.log(JSON.stringify(result));
} finally {
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
