// ABOUTME: Verifies the scraps page's drift export end to end in isolated Chromium with the built extension.
// ABOUTME: Collects real scraps by browsing, exports the pile and packed drift, and checks the saved JPEGs and the packing.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidence = process.env.DRIFT_EXPORT_EVIDENCE_DIR || "/tmp/drift-export";
await mkdir(evidence, { recursive: true });
const profile = await mkdtemp(resolve(tmpdir(), "wwo-drift-export-"));
const extension = resolve(workspace, "extension/dist/chrome-mv3");

const FILLS = [
  "#f0c77c",
  "#aecfd3",
  "#c4724e",
  "#4a9a8a",
  "#d9b8d0",
  "#7a8f3c",
  "#2b2724",
  "#e8dcc8",
];
const SIZES = [
  [600, 400],
  [400, 600],
  [500, 500],
  [800, 300],
];
const PAGES = ["moss", "harbor", "kiln", "ledger", "orchard", "signal"];
// Enough photos that the packed view runs past one screen and has to pack
// more of the history as it scrolls.
const PHOTOS_PER_PAGE = 30;

function photo(index) {
  const [width, height] = SIZES[index % SIZES.length];
  const fill = FILLS[index % FILLS.length];
  const ink = FILLS[(index + 3) % FILLS.length];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${fill}"/><circle cx="${width / 2}" cy="${height / 2}" r="${Math.min(width, height) / 3}" fill="${ink}"/><text x="24" y="60" font-size="44" font-family="sans-serif" fill="#fffdf9">${index}</text></svg>`;
}

function pageMarkup(slug, pageIndex) {
  const photos = Array.from({ length: PHOTOS_PER_PAGE }, (_, n) => n)
    .map(
      (n) =>
        `<img class="photo" alt="${slug} ${n}" src="/photo/${pageIndex * PHOTOS_PER_PAGE + n}.svg">`,
    )
    .join("\n");
  return `<!doctype html><html><head><title>${slug} notes</title>
<style>
body{margin:40px;font:20px sans-serif;background:#fff}
img.photo{width:300px;display:inline-block;margin:6px}
button.pill{width:200px;height:52px;margin:24px 0;background:#3d3833;color:#fffdf9;
  border:0;border-radius:999px;font-size:17px;font-weight:600}
</style></head><body>
<h1>Field notes from ${slug}</h1>
${photos}
<button class="pill" type="button">Keep ${slug}</button>
</body></html>`;
}

const server = createServer((request, response) => {
  const path = request.url.split("?")[0];
  const match = path.match(/^\/photo\/(\d+)\.svg$/);
  if (match) {
    response.setHeader("content-type", "image/svg+xml");
    response.end(photo(Number(match[1])));
    return;
  }
  if (path === "/favicon.ico") {
    response.writeHead(404);
    response.end();
    return;
  }
  const slug = path.slice(1);
  const pageIndex = PAGES.indexOf(slug);
  response.setHeader("content-type", "text/html");
  response.end(pageMarkup(slug, Math.max(0, pageIndex)));
});
await new Promise((ok, bad) => {
  server.once("error", bad);
  server.listen(0, "127.0.0.1", ok);
});
const origin = `http://127.0.0.1:${server.address().port}`;

/** The width and height a baseline or progressive JPEG declares in its frame header. */
function jpegSize(bytes) {
  assert.equal(bytes[0], 0xff);
  assert.equal(bytes[1], 0xd8, "export is not a JPEG");
  let at = 2;
  while (at < bytes.length) {
    const marker = bytes[at + 1];
    const length = bytes.readUInt16BE(at + 2);
    if (marker >= 0xc0 && marker <= 0xc2) {
      return {
        height: bytes.readUInt16BE(at + 5),
        width: bytes.readUInt16BE(at + 7),
      };
    }
    at += 2 + length;
  }
  throw new Error("JPEG has no frame header");
}

let context;
const pageErrors = [];
try {
  context = await chromium.launchPersistentContext(profile, {
    channel: process.env.PLAYWRIGHT_CHROMIUM_PATH ? undefined : "chromium",
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : {}),
    headless: true,
    acceptDownloads: true,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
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
  // Scraps only, as a beta tester has them; the collage studio stays off, so
  // the export works without it.
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      onboarding_complete: "true",
      wwoFeatureAccess: {
        features: { SCRAPS: { stage: "beta", available: true } },
        checkedAt: Date.now(),
      },
      wwoFeatureOverrides: { SCRAPS: true, SCRAP_COLLAGES: false },
    });
  });

  // Browse so the real collectors gather images, headings and buttons.
  for (const slug of PAGES) {
    const visit = await context.newPage();
    for (let attempt = 0; ; attempt += 1) {
      try {
        await visit.goto(`${origin}/${slug}`, { waitUntil: "load" });
        break;
      } catch (error) {
        if (attempt >= 4) throw error;
        await visit.waitForTimeout(500);
      }
    }
    await visit.waitForTimeout(1500);
    // Read down the page so every photo passes through the window.
    for (let step = 0; step < 6; step += 1) {
      await visit.mouse.wheel(0, 500);
      await visit.waitForTimeout(400);
    }
    await visit.hover("button.pill");
    await visit.waitForTimeout(1500);
    await visit.mouse.wheel(0, 600);
    await visit.waitForTimeout(2000);
    await visit.close();
  }
  await new Promise((r) => setTimeout(r, 2500));

  const counts = await worker.evaluate(async () => {
    const response = await new Promise((ok) => {
      const request = indexedDB.open("collection_events_db");
      request.onsuccess = () => ok(request.result);
    });
    const rows = await new Promise((ok) => {
      const r = response
        .transaction("events")
        .objectStore("events")
        .index("type")
        .getAll("element");
      r.onsuccess = () => ok(r.result);
    });
    response.close();
    const byKind = {};
    for (const row of rows) {
      byKind[row.data?.kind] = (byKind[row.data?.kind] ?? 0) + 1;
    }
    return byKind;
  });
  console.log(JSON.stringify({ collected: counts }));
  assert.ok((counts.image ?? 0) >= 12, "browsing collected too few images");
  const collected = Object.values(counts).reduce((sum, n) => sum + n, 0);

  // The image host goes away: the export has to draw from the copies the
  // extension kept, as it would days later.
  server.closeAllConnections();
  await context.route(`${origin}/photo/**`, (route) => route.abort("failed"));

  const page = await context.newPage();
  await page.goto(`${extensionOrigin}/scraps.html`);
  const tiles = page.locator(".scrap-collage__tile");
  await tiles.first().waitFor({ state: "visible", timeout: 30000 });
  await page.waitForTimeout(2500);
  const exportButton = page.getByRole("button", {
    name: "Save picture",
  });
  await exportButton.waitFor({ state: "visible" });
  // The panel plus the toolbar floating over it, with room for a tooltip.
  const controlsShot = async (path) => {
    const box = await page
      .locator('[aria-label="Scrap controls"]')
      .boundingBox();
    const top = Math.max(0, box.y - 90);
    await page.screenshot({
      path,
      clip: {
        x: box.x - 16,
        y: top,
        width: box.width + 32,
        height: box.y + box.height + 12 - top,
      },
    });
  };
  await page.screenshot({ path: `${evidence}/1-drift-with-export.png` });
  await controlsShot(`${evidence}/2-controls.png`);
  await exportButton.hover();
  await page.waitForTimeout(300);
  await controlsShot(`${evidence}/2b-save-hover.png`);

  // Hidden controls keep shuffle and save in one pill with the way back.
  await page.getByRole("button", { name: "Hide controls" }).click();
  await page.getByRole("button", { name: "Show controls" }).waitFor();
  await exportButton.waitFor({ state: "visible" });
  const shown = async () =>
    (
      await tiles.evaluateAll((all) => all.map((tile) => tile.dataset.scrapKey))
    ).join(",");
  const beforeShuffle = await shown();
  await page.getByRole("button", { name: "Shuffle" }).click();
  await page.waitForTimeout(1200);
  assert.notEqual(
    await shown(),
    beforeShuffle,
    "shuffle while hidden did nothing",
  );
  await page.evaluate(() => document.activeElement?.blur());
  await page.mouse.move(10, 10);
  await page.waitForTimeout(400);
  await controlsShot(`${evidence}/2c-hidden.png`);
  await page.getByRole("button", { name: "Show controls" }).click();
  await page.getByRole("button", { name: "Hide controls" }).waitFor();

  // Archive view has no export: it is a list, not an arrangement.
  await page.getByRole("button", { name: "archive", exact: true }).click();
  assert.equal(
    await page.getByRole("button", { name: "Save picture" }).count(),
    0,
  );
  await page.getByRole("button", { name: "drift", exact: true }).click();
  await exportButton.waitFor({ state: "visible" });
  await page.waitForTimeout(1500);

  const onScreen = await tiles.count();
  const downloadPromise = page.waitForEvent("download", { timeout: 60000 });
  await exportButton.click();
  const download = await downloadPromise;
  const name = download.suggestedFilename();
  const saved = `${evidence}/3-${name}`;
  await download.saveAs(saved);
  await page
    .getByRole("button", { name: "Save picture" })
    .waitFor({ state: "visible" });
  const bytes = await readFile(saved);
  const size = jpegSize(bytes);
  console.log(JSON.stringify({ onScreen, name, bytes: bytes.length, ...size }));
  assert.match(
    name,
    /^we were online - internet scraps - \d{4}-\d{2}-\d{2}\.jpg$/,
  );
  assert.ok(Math.max(size.width, size.height) <= 3000, "export over 3000px");
  assert.ok(size.width > size.height, "drift export should be landscape here");

  // A cold reload exports again.
  await page.reload();
  await tiles.first().waitFor({ state: "visible", timeout: 30000 });
  await page.waitForTimeout(1500);
  const again = page.waitForEvent("download", { timeout: 60000 });
  await page.getByRole("button", { name: "Save picture" }).click();
  const second = await again;
  await second.saveAs(`${evidence}/4-after-reload.jpg`);
  jpegSize(await readFile(`${evidence}/4-after-reload.jpg`));

  // Packed: every scrap at its own size, newest first, side by side, in a
  // field that scrolls back through history.
  await page.getByRole("button", { name: "packed", exact: true }).click();
  await page.waitForTimeout(900);
  const stage = await page
    .locator(".scraps-stage")
    .evaluate((element) => element.getBoundingClientRect().toJSON());
  const scroller = page.locator(".scrap-collage__scroll");
  // Measure each scrap as drawn, tilt included, in field coordinates. The
  // pointer sits off the field so no scrap is lifted by hover.
  await page.mouse.move(2, 2);
  const packedBoxes = () =>
    tiles.evaluateAll((elements) => {
      const field = document.querySelector(".scrap-collage__scroll");
      const origin = field.getBoundingClientRect();
      return elements.map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          key: element.dataset.scrapKey,
          left: rect.left - origin.left + field.scrollLeft,
          top: rect.top - origin.top + field.scrollTop,
          width: rect.width,
          height: rect.height,
          packed: element.classList.contains("scrap-collage__tile--packed"),
        };
      });
    });
  const checkPacking = (boxes) => {
    assert.ok(boxes.length > 0 && boxes.every((box) => box.packed));
    for (const box of boxes) {
      assert.ok(box.left >= -1 && box.top >= -1, "packed scrap off the field");
      assert.ok(
        box.left + box.width <= stage.width + 1,
        "packed scrap past the right edge",
      );
    }
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i];
        const b = boxes[j];
        const overlap =
          a.left < b.left + b.width - 1 &&
          b.left < a.left + a.width - 1 &&
          a.top < b.top + b.height - 1 &&
          b.top < a.top + a.height - 1;
        assert.ok(!overlap, "two packed scraps overlap");
      }
    }
  };
  const firstScreen = await packedBoxes();
  checkPacking(firstScreen);
  // How much of the first screen the scraps cover.
  const covered =
    firstScreen.reduce(
      (sum, box) =>
        sum +
        box.width *
          Math.max(0, Math.min(box.top + box.height, stage.height) - box.top),
      0,
    ) /
    (stage.width * stage.height);
  const firstHeight = await scroller.evaluate(
    (element) => element.scrollHeight,
  );
  assert.ok(firstHeight > stage.height, "packed field does not scroll");
  console.log(
    JSON.stringify({
      packedOnScreen: firstScreen.length,
      covered,
      firstHeight,
    }),
  );
  assert.ok(covered > 0.55, "packed first screen has too much bare paper");
  await page.screenshot({ path: `${evidence}/6-packed.png` });
  await controlsShot(`${evidence}/7-packed-controls.png`);

  // Scrolling to the end packs older scraps until every one has been shown.
  const seen = new Set(firstScreen.map((box) => box.key));
  let lastHeight = 0;
  for (let step = 0; step < 60; step += 1) {
    await scroller.evaluate((element) => {
      element.scrollTop += element.clientHeight * 0.8;
    });
    await page.waitForTimeout(250);
    const boxes = await packedBoxes();
    checkPacking(boxes);
    for (const box of boxes) seen.add(box.key);
    const { top, height, client } = await scroller.evaluate((element) => ({
      top: element.scrollTop,
      height: element.scrollHeight,
      client: element.clientHeight,
    }));
    if (top + client >= height - 2 && height === lastHeight) break;
    lastHeight = height;
  }
  console.log(JSON.stringify({ packedSeen: seen.size, collected, lastHeight }));
  assert.equal(seen.size, collected, "scrolling did not reach every scrap");
  await page.screenshot({ path: `${evidence}/6b-packed-history.png` });
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.waitForTimeout(400);

  // The packed field holds still: no scrap washes in or out on its own.
  const before = await tiles.evaluateAll((elements) =>
    elements.map((element) => element.dataset.scrapKey).sort(),
  );
  await page.mouse.move(5, 5);
  await page.waitForTimeout(6000);
  const after = await tiles.evaluateAll((elements) =>
    elements.map((element) => element.dataset.scrapKey).sort(),
  );
  assert.deepEqual(after, before, "packed field changed on its own");
  assert.equal(
    await page.getByRole("button", { name: "Shuffle" }).count(),
    0,
    "packed field offers a shuffle",
  );

  const packedDownload = page.waitForEvent("download", { timeout: 60000 });
  await page.getByRole("button", { name: "Save picture" }).click();
  const packedFile = await packedDownload;
  await packedFile.saveAs(`${evidence}/8-packed-export.jpg`);
  const packedBytes = await readFile(`${evidence}/8-packed-export.jpg`);
  jpegSize(packedBytes);

  // The choice is kept across a reload.
  await page.reload();
  await tiles.first().waitFor({ state: "visible", timeout: 30000 });
  assert.equal(
    await page
      .getByRole("button", { name: "packed", exact: true })
      .getAttribute("aria-pressed"),
    "true",
  );
  assert.ok(
    await tiles
      .first()
      .evaluate((element) =>
        element.classList.contains("scrap-collage__tile--packed"),
      ),
  );

  // A touch browser only saves from a tap, so the finished picture waits for
  // a second tap rather than a download started after the bake.
  // Headless Chromium has no touch screen to report, so the page is told its
  // pointer is coarse; everything after that is the real save path.
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query) =>
      query === "(pointer: coarse)"
        ? { ...real(query), matches: true, media: query }
        : real(query);
  });
  await page.reload();
  await tiles.first().waitFor({ state: "visible", timeout: 30000 });
  assert.ok(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    "touch emulation did not take",
  );
  let earlyDownload = false;
  const markEarly = () => (earlyDownload = true);
  page.on("download", markEarly);
  await page.getByRole("button", { name: "Save picture" }).click();
  await page
    .locator('button[aria-label="Save picture"][data-tip="tap to save"]')
    .waitFor({ timeout: 60000 });
  await page.mouse.move(10, 10);
  await controlsShot(`${evidence}/10-touch-tap-to-save.png`);
  page.off("download", markEarly);
  assert.equal(earlyDownload, false, "touch export downloaded without a tap");
  const tapped = page.waitForEvent("download", { timeout: 30000 });
  await page.getByRole("button", { name: "Save picture" }).click();
  const tappedFile = await tapped;
  await tappedFile.saveAs(`${evidence}/11-touch-export.jpg`);
  jpegSize(await readFile(`${evidence}/11-touch-export.jpg`));

  // Show the saved picture for the record.
  const viewer = await context.newPage();
  await viewer.setViewportSize({ width: 1440, height: 1000 });
  await viewer.setContent(
    `<body style="margin:0;background:#333;display:flex;align-items:center;justify-content:center;height:100vh"><img style="max-width:96vw;max-height:96vh" src="data:image/jpeg;base64,${bytes.toString("base64")}"></body>`,
  );
  await viewer.waitForTimeout(500);
  await viewer.screenshot({ path: `${evidence}/5-saved-picture.png` });
  await viewer.setContent(
    `<body style="margin:0;background:#333;display:flex;align-items:center;justify-content:center;height:100vh"><img style="max-width:96vw;max-height:96vh" src="data:image/jpeg;base64,${packedBytes.toString("base64")}"></body>`,
  );
  await viewer.waitForTimeout(500);
  await viewer.screenshot({ path: `${evidence}/9-packed-saved-picture.png` });

  assert.deepEqual(pageErrors, []);
  console.log(JSON.stringify({ ok: true, evidence }));
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
