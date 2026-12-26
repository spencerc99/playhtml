// ABOUTME: Checks the collage studio's top bar at phone widths: nothing covers the way back, undo or redo.
// ABOUTME: Runs a built extension in a throwaway profile, with the network kept to the extension itself.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";

const extension = resolve(
  process.env.SCRAPS_EXTENSION_DIR || "extension/dist/chrome-mv3",
);
const profile = await mkdtemp(resolve(tmpdir(), "collage-narrow-"));
let context;
try {
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
      : { channel: "chromium" }),
    viewport: { width: 390, height: 740 },
    hasTouch: true,
    args: [
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      "--disable-background-networking",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    ],
  });
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(async () => {
    const beta = { stage: "beta", available: true };
    await chrome.storage.local.set({
      wwoFeatureAccess: {
        features: { SCRAPS: beta, SCRAP_COLLAGES: beta },
        checkedAt: Date.now(),
      },
      wwoFeatureOverrides: { SCRAPS: true, SCRAP_COLLAGES: true },
    });
  });
  const page = await context.newPage();
  await page.goto(
    `chrome-extension://${new URL(worker.url()).host}/scraps.html#create/new`,
  );
  const names = ["back to collages", "Undo", "Redo"];
  const turnOver = page.getByRole("button", { name: "Turn the collage over" });
  await turnOver.waitFor();

  for (const width of [430, 390, 375, 360, 320]) {
    await page.setViewportSize({ width, height: 740 });
    for (const side of ["front", "back"]) {
      await page.waitForTimeout(1000);
      for (const name of names) {
        const covered = await page
          .getByRole("button", { name, exact: true })
          .evaluate((button) => {
            const box = button.getBoundingClientRect();
            const y = box.y + box.height / 2;
            return [box.left + 3, box.x + box.width / 2, box.right - 3].some(
              (x) => !button.contains(document.elementFromPoint(x, y)),
            );
          });
        assert.equal(
          covered,
          false,
          `${name} is covered at ${width}px, ${side}`,
        );
      }
      await turnOver.click();
    }
    console.log(`${width}px: the way back, undo and redo are all in reach`);
  }
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
