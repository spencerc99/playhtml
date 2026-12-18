// ABOUTME: Compares two storage bundles against Chromium IndexedDB with no extension installed.
// ABOUTME: Takes a directory containing base-storage.js and head-storage.js, prints a job summary.
import { resolve } from "node:path";
import { chromium } from "playwright";
import {
  retainedHeapSize,
  metricsMap,
} from "./trace-extension-performance.mjs";
import {
  compareStorage,
  formatMarkdownReport,
} from "./compare-extension-performance.mjs";

// Keep the synthetic database out of the measured browsing profile. No
// extension is loaded here and the origin never makes a network request.
async function measureStorage(storageDir, summaries) {
  const browser = await chromium.launch();
  try {
    for (const item of summaries) {
      const page = await browser.newPage();
      page.on("console", (message) =>
        console.error(item.label, message.text()),
      );
      try {
        await page.route("https://storage.invalid/", (route) =>
          route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
        );
        await page.goto("https://storage.invalid/");
        await page.addScriptTag({
          path: resolve(storageDir, item.label + "-storage.js"),
        });
        const session = await page.context().newCDPSession(page);
        await session.send("Performance.enable");
        await page.exposeFunction("sampleStorageHeap", () =>
          retainedHeapSize(session),
        );
        item.storage = await page.evaluate(() => globalThis.benchmarkStorage());
        const before = metricsMap(await session.send("Performance.getMetrics"));
        await page.waitForTimeout(1000);
        const after = metricsMap(await session.send("Performance.getMetrics"));
        item.storage.idle_ms =
          (after.TaskDuration - before.TaskDuration) * 1000;
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
}

const summaries = [{ label: "base" }, { label: "head" }];
await measureStorage(process.argv[2], summaries);
const comparison = compareStorage(...summaries);
console.log(formatMarkdownReport(comparison));
if (comparison.regressions.length) process.exitCode = 1;
