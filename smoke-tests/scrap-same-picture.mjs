// ABOUTME: Verifies that one picture saved as a thumbnail, a preview and an original shows as a single scrap.
// ABOUTME: Drives the built extension through a page that swaps images the way Google Images does, then deletes one.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

// Build first with `bun run build-extension`. Optional settings:
//   SCRAP_PREVIOUS_BUILD      an older chrome-mv3 build to collect with, so its
//                             scraps are matched after an update to this one
//   SCRAP_PHOTO_DIR           six or more photos to use instead of drawn pictures
//   SCRAP_EVIDENCE_DIR        where to save a screenshot
//   PLAYWRIGHT_CHROMIUM_PATH  a Chromium other than Playwright's own
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const build =
  process.env.SCRAP_BUILD || resolve(workspace, "extension/dist/chrome-mv3");
const previousBuild = process.env.SCRAP_PREVIOUS_BUILD;
const photoDir = process.env.SCRAP_PHOTO_DIR;
const evidence = process.env.SCRAP_EVIDENCE_DIR;
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_PATH;

const PICTURES = 6;
/** Results that get clicked, so their preview and original are saved too. */
const OPENED = [0, 1, 2, 3];
/** The result whose original has a black strip and a mark, like a stock photo. */
const STOCK = 1;
/** The result met again, larger, on another site. */
const ELSEWHERE = 4;

const temporary = await mkdtemp(resolve(tmpdir(), "wwo-same-picture-"));
const profile = resolve(temporary, "profile");
// Chromium names an unpacked extension after its path, so an update has to
// replace the files in place to keep what the older build stored.
const installed = resolve(temporary, "extension");

/** Every version of every picture, drawn in a page: thumb, preview and original. */
async function drawPictures() {
  const photos = photoDir
    ? await Promise.all(
        (await readdir(photoDir))
          .filter((name) => /^\.(jpe?g|png|webp)$/i.test(extname(name)))
          .sort()
          .slice(0, PICTURES)
          .map((name) => readFile(resolve(photoDir, name), "base64")),
      )
    : [];
  const browser = await chromium.launch({ executablePath });
  try {
    const page = await browser.newPage();
    const drawn = await page.evaluate(
      async ({ count, photos, stock }) => {
        const load = async (base64) =>
          createImageBitmap(
            await (await fetch(`data:image/jpeg;base64,${base64}`)).blob(),
          );
        const scene = (seed) => {
          const canvas = new OffscreenCanvas(1500, 1000);
          const context = canvas.getContext("2d");
          let state = seed * 9301 + 49297;
          const next = () => (state = (state * 9301 + 49297) % 233280) / 233280;
          const color = () =>
            `hsl(${next() * 360} ${30 + next() * 50}% ${20 + next() * 65}%)`;
          const light = context.createLinearGradient(0, 0, next() * 1500, 1000);
          light.addColorStop(0, color());
          light.addColorStop(1, color());
          context.fillStyle = light;
          context.fillRect(0, 0, 1500, 1000);
          for (let index = 0; index < 40; index++) {
            context.fillStyle = color();
            context.beginPath();
            context.ellipse(
              next() * 1500,
              next() * 1000,
              30 + next() * 170,
              30 + next() * 170,
              next() * 3,
              0,
              7,
            );
            context.fill();
          }
          return canvas;
        };
        const encode = async (canvas, quality) => {
          const jpeg = await canvas.convertToBlob({
            type: "image/jpeg",
            quality,
          });
          return new Promise((done) => {
            const reader = new FileReader();
            reader.onload = () => done(reader.result.split(",")[1]);
            reader.readAsDataURL(jpeg);
          });
        };
        const files = {};
        for (let index = 0; index < count; index++) {
          const full = photos[index]
            ? await load(photos[index])
            : scene(index + 1);
          const sized = async (width, quality, strip = 0) => {
            const height = Math.round((width * full.height) / full.width);
            const canvas = new OffscreenCanvas(
              width,
              Math.round(height * (1 + strip)),
            );
            const context = canvas.getContext("2d");
            context.imageSmoothingQuality = "high";
            context.drawImage(full, 0, 0, width, height);
            if (strip) {
              context.fillStyle = "#fff";
              context.font = `bold ${Math.round(height * strip * 0.7)}px sans-serif`;
              context.fillText("stock", 12, height * (1 + strip * 0.75));
            }
            return encode(canvas, quality);
          };
          files[`thumb/${index}`] = await sized(300, 0.7);
          files[`preview/${index}`] = await sized(550, 0.8);
          files[`original/${index}`] = await sized(
            1400,
            0.9,
            index === stock ? 0.08 : 0,
          );
        }
        return files;
      },
      { count: PICTURES, photos, stock: STOCK },
    );
    return new Map(
      Object.entries(drawn).map(([name, base64]) => [
        name,
        Buffer.from(base64, "base64"),
      ]),
    );
  } finally {
    await browser.close();
  }
}

const pictures = await drawPictures();
const searchPage = `<!doctype html><title>Picture search</title>
<style>body{margin:20px;display:flex;gap:20px;font:16px sans-serif}main{display:grid;grid-template-columns:repeat(3,200px);gap:12px;align-content:start}main img{width:200px}aside img{width:460px}</style>
<main>${Array.from({ length: PICTURES }, (_, index) => `<img src="/thumb/${index}" data-index="${index}" alt="Result ${index}">`).join("")}</main>
<aside><img id="opened" alt=""></aside>
<script>
document.querySelector("main").addEventListener("click", (event) => {
  const index = event.target.dataset.index;
  if (index === undefined) return;
  const opened = document.getElementById("opened");
  opened.alt = event.target.alt;
  opened.src = "/preview/" + index;
  setTimeout(() => { opened.src = "/original/" + index; }, 2500);
});
</script>`;
const server = createServer((request, response) => {
  const picture = pictures.get(request.url.slice(1));
  if (picture) {
    response.setHeader("content-type", "image/jpeg");
    response.end(picture);
  } else if (request.url === "/elsewhere") {
    // A larger version of a result that is only a thumbnail in the search.
    response.setHeader("content-type", "text/html");
    response.end(
      `<!doctype html><title>Another site</title><img src="/preview/${ELSEWHERE}" alt="Elsewhere">`,
    );
  } else if (request.url === "/search") {
    response.setHeader("content-type", "text/html");
    response.end(searchPage);
  } else {
    response.writeHead(404);
    response.end();
  }
});
await new Promise((ready, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", ready);
});
const origin = `http://127.0.0.1:${server.address().port}`;
/** The same server under another name, so it counts as another site. */
const otherOrigin = `http://localhost:${server.address().port}`;

let context;
let worker;
let extensionOrigin;

async function launch(from) {
  await context?.close();
  await rm(installed, { recursive: true, force: true });
  await cp(from, installed, { recursive: true });
  // Chromium would keep running the older build's cached service worker.
  await rm(resolve(profile, "Default/Service Worker"), {
    recursive: true,
    force: true,
  });
  context = await chromium.launchPersistentContext(profile, {
    ...(executablePath ? { executablePath } : { channel: "chromium" }),
    headless: true,
    reducedMotion: "reduce",
    viewport: { width: 1200, height: 850 },
    deviceScaleFactor: evidence ? 2 : 1,
    args: [
      `--disable-extensions-except=${installed}`,
      `--load-extension=${installed}`,
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
  });
  worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  extensionOrigin = `chrome-extension://${new URL(worker.url()).host}`;
}

/** Everything in one of the extension's databases, or nothing if it has no such store. */
function rows(database, store) {
  return worker.evaluate(
    async ([database, store]) => {
      const db = await new Promise((done, reject) => {
        const request = indexedDB.open(database);
        request.onsuccess = () => done(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        if (!db.objectStoreNames.contains(store)) return [];
        return await new Promise((done, reject) => {
          const request = db.transaction(store).objectStore(store).getAll();
          request.onsuccess = () =>
            done(request.result.map((row) => ({ ...row, blob: undefined })));
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    },
    [database, store],
  );
}

const imageScraps = async () =>
  (await rows("collection_events_db", "events")).filter(
    (event) => event.type === "element" && event.data.kind === "image",
  );
const copies = async () =>
  (await rows("scrap_image_copies_db", "copies")).length;

/** Every version on the search page, and the one met on another site. */
const saved = PICTURES + OPENED.length * 2 + 1;
const SCRAPS = PICTURES + 1;

/** Searches, opens some results, and waits until every version is saved and copied. */
async function browse() {
  await worker.evaluate(() =>
    chrome.storage.local.set({
      onboarding_complete: "true",
      wwoFeatureAccess: {
        features: { SCRAPS: { stage: "released", available: true } },
        checkedAt: Date.now(),
      },
      wwoFeatureOverrides: { SCRAPS: true },
      collection_mode_element: "local",
      collection_mode_cursor: "off",
      collection_mode_navigation: "off",
      collection_mode_viewport: "off",
      collection_mode_keyboard: "off",
    }),
  );
  const page = await context.newPage();
  await page.goto(`${origin}/search`);
  await expect
    .poll(async () => (await imageScraps()).length, { timeout: 20_000 })
    .toBe(PICTURES);
  for (const [opened, index] of OPENED.entries()) {
    await page.locator(`main img[data-index="${index}"]`).click();
    await expect
      .poll(async () => (await imageScraps()).length, { timeout: 20_000 })
      .toBe(PICTURES + (opened + 1) * 2);
  }
  await page.goto(`${otherOrigin}/elsewhere`);
  await expect
    .poll(async () => (await imageScraps()).length, { timeout: 20_000 })
    .toBe(saved);
  await expect.poll(copies, { timeout: 20_000 }).toBe(saved);
  await page.close();
}

async function openArchive() {
  const page = await context.newPage();
  await page.goto(`${extensionOrigin}/scraps.html`);
  await page.getByRole("button", { name: "archive", exact: true }).click();
  await expect(page.locator(".scrap-collage__tile").first()).toBeVisible();
  return page;
}

try {
  await launch(previousBuild || build);
  await browse();
  console.log(`saved ${saved} images of ${PICTURES} pictures`);

  if (previousBuild) {
    const before = await openArchive();
    await expect(before.locator(".scrap-collage__tile")).toHaveCount(saved);
    if (evidence) {
      await mkdir(evidence, { recursive: true });
      await before.waitForTimeout(1_000);
      await before.screenshot({ path: resolve(evidence, "before.png") });
    }
    await launch(build);
    // The regular pass over stored pictures, without waiting for its minute.
    // Set too early, the background's own alarm would replace this one.
    await expect
      .poll(() =>
        worker.evaluate(
          async () => !!(await chrome.alarms.get("copyScrapImages")),
        ),
      )
      .toBe(true);
    await worker.evaluate(() =>
      chrome.alarms.create("copyScrapImages", { when: Date.now() }),
    );
    console.log("updated from the previous build");
  }

  await expect
    .poll(async () => (await rows("scrap_image_copies_db", "looks")).length, {
      timeout: 60_000,
    })
    .toBe(saved);

  const archive = await openArchive();
  const tiles = archive.locator(".scrap-collage__tile");
  await expect(tiles).toHaveCount(SCRAPS);
  const shown = await tiles
    .locator("img")
    .evaluateAll((images) => images.map((image) => image.alt).sort());
  assert.deepEqual(
    shown,
    [
      "Elsewhere",
      ...Array.from({ length: PICTURES }, (_, index) => `Result ${index}`),
    ],
    "every picture is shown once per site",
  );
  for (const index of OPENED) {
    const width = () =>
      archive
        .getByAltText(`Result ${index}`, { exact: true })
        .evaluate((image) => image.naturalWidth);
    // The gallery's own 640px preview, which only the original is large enough to have.
    await expect.poll(width).toBe(640);
  }
  if (evidence) {
    await mkdir(evidence, { recursive: true });
    await archive.waitForTimeout(1_000);
    await archive.screenshot({ path: resolve(evidence, "after.png") });
  }
  console.log(
    `archive shows ${SCRAPS} scraps: opened ones as originals, the other site's on its own`,
  );

  await archive.reload();
  await archive.getByRole("button", { name: "archive", exact: true }).click();
  await expect(tiles).toHaveCount(SCRAPS);

  // Deleting the one scrap removes every version of it, and its descriptions.
  await archive.getByAltText(`Result ${STOCK}`, { exact: true }).click();
  await archive.getByRole("button", { name: "delete", exact: true }).click();
  await archive
    .getByRole("group")
    .filter({ hasText: "delete for good?" })
    .getByRole("button", { name: "delete", exact: true })
    .click();
  await expect.poll(async () => (await imageScraps()).length).toBe(saved - 3);
  await expect(tiles).toHaveCount(SCRAPS - 1);
  await expect
    .poll(async () => (await rows("scrap_image_copies_db", "looks")).length)
    .toBe(saved - 3);
  assert.equal(
    (await rows("scrap_image_copies_db", "look_details")).length,
    saved - 3,
  );
  console.log("deleting it removed all three versions");
  console.log("PASS");
} finally {
  await context?.close();
  server.closeAllConnections();
  server.close();
  await rm(temporary, { recursive: true, force: true });
}
