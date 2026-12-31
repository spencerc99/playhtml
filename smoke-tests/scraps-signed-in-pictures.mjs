// ABOUTME: Checks that pictures only a signed-in person can see get a local copy when they are collected.
// ABOUTME: Counts requests in the built extension: none beyond the page's own, one signed in, and one tried again.

import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extension = resolve(workspace, "extension/dist/chrome-mv3");
const profile = await mkdtemp(resolve(tmpdir(), "wwo-signed-in-pictures-"));

const drawing = (fill) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="400"><rect width="600" height="400" fill="${fill}"/><circle cx="300" cy="200" r="100" fill="#b76841"/></svg>`;
const FILLS = {
  "/own.svg": "#f0c77c",
  "/elsewhere.svg": "#aecfd3",
  "/flaky.svg": "#a182cb",
};
/** Every request for a picture, by path: whether it was signed in. */
const asked = { "/own.svg": [], "/elsewhere.svg": [], "/flaky.svg": [] };
let flakyWorks = false;

const server = createServer((request, response) => {
  const log = asked[request.url];
  if (log) {
    const signedIn = (request.headers.cookie ?? "").includes("session=yes");
    log.push(signedIn);
    const down = request.url === "/flaky.svg" && log.length > 1 && !flakyWorks;
    if (!signedIn || down) {
      response.writeHead(signedIn ? 503 : 403).end();
      return;
    }
    response.setHeader("content-type", "image/svg+xml");
    response.setHeader("cache-control", "private, max-age=600");
    response.end(drawing(FILLS[request.url]));
    return;
  }
  response.setHeader("content-type", "text/html");
  response.setHeader(
    "set-cookie",
    "session=yes; Path=/; SameSite=None; Secure",
  );
  const port = server.address().port;
  response.end(
    request.url === "/page"
      ? `<!doctype html><title>Private doc</title><style>body{margin:40px}img{width:300px;height:200px}</style><img src="/own.svg"><img src="http://localhost:${port}/elsewhere.svg"><img src="http://localhost:${port}/flaky.svg">`
      : "<!doctype html><title>Signed in</title>",
  );
});
await new Promise((ok) => server.listen(0, ok));
const { port } = server.address();

let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : { channel: "chromium" }),
    headless: true,
    viewport: { width: 1200, height: 850 },
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
  });
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(() =>
    chrome.storage.local.set({
      onboarding_complete: "true",
      collection_mode_element: "local",
      wwoFeatureAccess: {
        features: { SCRAPS: { stage: "beta", available: true } },
        checkedAt: Date.now(),
      },
      wwoFeatureOverrides: { SCRAPS: true },
    }),
  );
  const inside = await context.newPage();
  await inside.goto(
    `chrome-extension://${new URL(worker.url()).host}/scraps.html`,
  );

  /** The paths with a local copy. */
  const copied = () =>
    inside.evaluate(async () => {
      const db = await new Promise((ok, bad) => {
        const open = indexedDB.open("scrap_image_copies_db");
        open.onsuccess = () => ok(open.result);
        open.onerror = () => bad(open.error);
      });
      try {
        if (!db.objectStoreNames.contains("sources")) return [];
        return await new Promise((ok, bad) => {
          const read = db
            .transaction("sources")
            .objectStore("sources")
            .getAllKeys();
          read.onsuccess = () =>
            ok(read.result.map((src) => new URL(src).pathname).sort());
          read.onerror = () => bad(read.error);
        });
      } finally {
        db.close();
      }
    });

  const page = await context.newPage();
  await page.goto(`http://localhost:${port}/`);
  await page.goto(`http://127.0.0.1:${port}/`);
  await page.goto(`http://127.0.0.1:${port}/page`);

  await expect
    .poll(copied, { timeout: 20_000 })
    .toEqual(["/elsewhere.svg", "/own.svg"]);
  assert.deepEqual(
    asked["/own.svg"],
    [true],
    "a picture on the page's own site is kept without asking for it again",
  );
  assert.deepEqual(
    asked["/elsewhere.svg"],
    [true, true],
    "a picture on another site is downloaded once, signed in",
  );
  await expect.poll(() => asked["/flaky.svg"].length).toBeGreaterThan(1);
  await page.waitForTimeout(500);

  // The site recovers, and the wait for the next try is over.
  flakyWorks = true;
  const failed = asked["/flaky.svg"].length;
  const planned = await inside.evaluate(async () => {
    const db = await new Promise((ok) => {
      const open = indexedDB.open("scrap_image_copies_db");
      open.onsuccess = () => ok(open.result);
    });
    const transaction = db.transaction("meta", "readwrite");
    const meta = transaction.objectStore("meta");
    const row = await new Promise((ok) => {
      const read = meta.get("retry-sources");
      read.onsuccess = () => ok(read.result);
    });
    for (const [, retry] of row?.value ?? []) retry.dueAt = Date.now() - 1;
    if (row) meta.put(row);
    await new Promise((ok) => (transaction.oncomplete = ok));
    db.close();
    await chrome.alarms.create("copyScrapImages", { when: Date.now() });
    return (row?.value ?? []).map(([src]) => new URL(src).pathname);
  });
  assert.deepEqual(planned, ["/flaky.svg"], "only the failed one is planned");
  await expect
    .poll(copied, { timeout: 20_000 })
    .toEqual(["/elsewhere.svg", "/flaky.svg", "/own.svg"]);
  assert.equal(asked["/flaky.svg"].length, failed + 1);
  assert.ok(
    Object.values(asked)
      .flat()
      .every((signedIn) => signedIn),
  );
  console.log("Signed-in pictures passed", asked);
} finally {
  await context?.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
