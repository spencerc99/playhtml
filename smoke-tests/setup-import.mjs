// ABOUTME: Moves a person between two fresh browsers: export in Settings, import during first-time setup.
// ABOUTME: Runs the built extension against a loopback Worker and checks who and what arrives in the new browser.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";
import { chromium, expect } from "@playwright/test";

// `bun run smoke:setup-import` builds the extension against the loopback Worker first.
const workspace = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const extension = resolve(workspace, "extension/dist/chrome-mv3");
const evidence = process.env.SETUP_IMPORT_EVIDENCE_DIR;
const scratch = await mkdtemp(resolve(tmpdir(), "wwo-setup-import-"));
if (evidence) await mkdir(evidence, { recursive: true });

const requests = [];
const server = createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    requests.push({ method: request.method, url: request.url, body });
    response.writeHead(200, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
    });
    // Everyone here gets the same experiments; which are on is their choice.
    const policy = { stage: "beta", available: true };
    response.end(
      request.url.startsWith("/feature-access/")
        ? JSON.stringify({
            features: { COMMUTE: policy, EMOTES: policy, BOTTLES: policy },
            internal: true,
          })
        : '{"inserted":0,"duplicates":0}',
    );
  });
});
await new Promise((done, fail) => {
  server.once("error", fail);
  server.listen(18787, "127.0.0.1", done);
});

/** A new browser with the extension just installed, on the setup tab it opens. */
async function freshBrowser(name) {
  const context = await chromium.launchPersistentContext(
    resolve(scratch, name),
    {
      ...(process.env.PLAYWRIGHT_CHROMIUM_PATH
        ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH }
        : { channel: "chromium" }),
      headless: true,
      viewport: { width: 1100, height: 860 },
      deviceScaleFactor: evidence ? 2 : 1,
      args: [
        `--disable-extensions-except=${extension}`,
        `--load-extension=${extension}`,
        "--host-resolver-rules=MAP * 127.0.0.1, EXCLUDE localhost, EXCLUDE 127.0.0.1",
      ],
    },
  );
  await expect
    .poll(() => context.pages().some((p) => p.url().endsWith("/setup.html")), {
      timeout: 15_000,
    })
    .toBe(true);
  const setup = context.pages().find((p) => p.url().endsWith("/setup.html"));
  const errors = [];
  setup.on("pageerror", (error) => errors.push(error.message));
  const origin = setup.url().replace(/\/setup\.html$/, "");
  return { context, setup, origin, errors };
}

const stored = (page, keys) =>
  page.evaluate((k) => chrome.storage.local.get(k), keys);
const choiceKeys = [
  "collection_mode_cursor",
  "collection_mode_navigation",
  "collection_mode_viewport",
  "collection_mode_keyboard",
  "collection_keyboard_privacy_level",
  "collection_keyboard_filter_substrings",
  "site_settings",
  "newtab_takeover_enabled",
];
const pick = (from, keys) =>
  Object.fromEntries(keys.map((key) => [key, from[key]]));
const shot = async (page, name) => {
  if (evidence)
    await page.screenshot({ path: resolve(evidence, `${name}.png`) });
};

function events(count) {
  const now = Date.now();
  return Array.from({ length: count }, (_, i) => ({
    id: `seed-${i}`,
    type: i % 50 === 0 ? "element" : "cursor",
    ts: now - (count - i) * 60_000,
    data:
      i % 50 === 0
        ? {
            kind: "image",
            src: `https://cdn.example.com/${i}.jpg`,
            naturalWidth: 640,
            naturalHeight: 480,
            pageTitle: "A page",
          }
        : { x: 0.5, y: 0.5, event: "move" },
    meta: {
      pid: "pk_seed",
      sid: "sid_seed",
      url: "https://example.com/page",
      vw: 1100,
      vh: 860,
      tz: "UTC",
    },
    domain: "example.com",
  }));
}

const experiment = (page, name) =>
  page.getByRole("checkbox", { name: `Enable ${name}` });
/** The checkbox changes only once the choice is stored, so `check()` would fail. */
async function setExperiment(page, name, on) {
  await experiment(page, name).click();
  await expect(experiment(page, name)).toBeChecked({ checked: on });
}
const experimentChoices = async (page) =>
  (await stored(page, "wwoFeatureOverrides")).wwoFeatureOverrides;
const importLink = (page) =>
  page.getByRole("button", { name: "Import your data" });
async function chooseFile(page, file) {
  const chooser = page.waitForEvent("filechooser");
  await importLink(page).click();
  await (await chooser).setFiles(file);
}
const eventCount = async (page) =>
  (
    await page.evaluate(() =>
      chrome.runtime.sendMessage({ type: "GET_STORAGE_STATS" }),
    )
  ).stats.countsByType;

const open = [];
try {
  // ── The old browser: set up, collect, export with "You" ──
  const old = await freshBrowser("old");
  open.push(old.context);
  await old.setup.getByRole("button", { name: "Get started" }).click();
  await old.setup.locator('input[type="color"]').fill("#aa3366");
  await old.setup.getByRole("button", { name: "Continue" }).click();
  await old.setup.getByText("All set!").waitFor();
  await old.setup.getByRole("checkbox", { name: /new tab/ }).uncheck();
  await old.setup.getByRole("button", { name: "Finish setup" }).click();
  const settings = await old.context.newPage();
  await settings.goto(`${old.origin}/options.html#your-data`);
  // The page creates an empty word list on first load; change it after that.
  await expect
    .poll(() => stored(settings, "collection_keyboard_filter_substrings"))
    .toEqual({ collection_keyboard_filter_substrings: [] });
  await settings.evaluate(() =>
    chrome.storage.local.set({
      collection_mode_viewport: "local",
      collection_keyboard_filter_substrings: ["hush"],
      site_settings: { "bank.example": { level: "off", since: 5 } },
    }),
  );
  const seeded = await settings.evaluate(async (batch) => {
    const r = await chrome.runtime.sendMessage({
      type: "IMPORT_EVENT_BATCH",
      events: batch,
    });
    await chrome.runtime.sendMessage({ type: "FINISH_IMPORT" });
    return r;
  }, events(3000));
  assert.equal(seeded.imported, 3000);
  await settings.reload();
  await setExperiment(settings, "Internet Commute", false);
  await setExperiment(settings, "Emotes", false);
  await expect
    .poll(() => experimentChoices(settings))
    .toEqual({ COMMUTE: false, EMOTES: false });
  await experiment(settings, "Emotes").scrollIntoViewIfNeeded();
  await shot(settings, "10-experiments-old-browser");
  const { playerIdentity: oldYou } = await stored(settings, "playerIdentity");
  assert.equal(oldYou.public.playerStyle.colorPalette[0], "#aa3366");
  await settings.getByRole("button", { name: "Export data" }).click();
  const movingHint = settings.getByText("Tick this to bring your identity");
  await expect(movingHint).toBeVisible();
  await movingHint.scrollIntoViewIfNeeded();
  await shot(settings, "7-export-picker");
  await settings.getByRole("checkbox", { name: /^You/ }).check();
  await expect(movingHint).toHaveCount(0);
  const exportButton = settings.getByRole("button", { name: "Export 4 of 4" });
  await expect(exportButton).toBeEnabled();
  const download = settings.waitForEvent("download");
  await exportButton.click();
  const file = resolve(scratch, "we-were-online-2026-12-22.json.gz");
  await (await download).saveAs(file);
  await expect(
    settings.getByText("import this file during setup"),
  ).toBeVisible();
  await settings.getByText("Your file is ready").scrollIntoViewIfNeeded();
  await shot(settings, "6-export-ready");

  // Settings shares the import: the same file again adds nothing.
  await settings.getByRole("button", { name: "Done" }).click();
  const again = settings.waitForEvent("filechooser");
  await settings.getByRole("button", { name: "Import data" }).click();
  await (await again).setFiles(file);
  await settings.getByRole("button", { name: "Import", exact: true }).click();
  await expect(
    settings.getByText("Imported 0 events (3,000 already here)"),
  ).toBeVisible({ timeout: 30_000 });

  // ── A new browser: keep being you ──
  const next = await freshBrowser("next");
  open.push(next.context);
  const page = next.setup;
  const { playerIdentity: minted } = await stored(page, "playerIdentity");
  assert.notEqual(minted.public.publicKey, oldYou.public.publicKey);
  await page.locator("#updates-email").fill("me@example.com");
  await importLink(page).scrollIntoViewIfNeeded();
  await shot(page, "1-welcome");

  const notAnExport = resolve(scratch, "holiday.json.gz");
  await writeFile(notAnExport, "not an export");
  await chooseFile(page, notAnExport);
  await expect(page.getByRole("alert")).toContainText(
    "This file is not a we were online export",
  );
  await page.getByRole("alert").scrollIntoViewIfNeeded();
  await shot(page, "5-wrong-file");

  await chooseFile(page, file);
  await expect(page.getByText("Keep being you")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await shot(page, "2-preview");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator("#updates-email")).toHaveValue("me@example.com");

  await chooseFile(page, file);
  // Hold the background's reply once so the progress card can be seen.
  if (evidence)
    await page.evaluate(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = async (...args) => {
        const reply = await send(...args);
        if (args[0]?.type === "IMPORT_EVENT_BATCH")
          await new Promise((r) => setTimeout(r, 1500));
        return reply;
      };
    });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  if (evidence) {
    await expect(page.getByText(/2,000 of/)).toBeVisible();
    await shot(page, "3-importing");
  }
  // The file carries sharing choices, so nothing else is asked.
  await expect(page.getByText("All set!")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("status")).toContainText("Imported 3,0");
  await expect(page.getByText("Personalize your portrait")).toHaveCount(0);
  await expect(
    page.locator('input[name="mode-cursor"][value="shared"]'),
  ).toBeChecked();
  if (evidence)
    await page.screenshot({
      path: resolve(evidence, "4-finished.png"),
      fullPage: true,
    });
  // A change here is kept right away.
  const navigation = (value) =>
    page.locator(`input[name="mode-navigation"][value="${value}"]`);
  await navigation("local").check();
  await expect
    .poll(async () => await stored(page, "collection_mode_navigation"))
    .toEqual({ collection_mode_navigation: "local" });
  await navigation("shared").check();
  await expect
    .poll(async () => await stored(page, "collection_mode_navigation"))
    .toEqual({ collection_mode_navigation: "shared" });
  const inspector = await next.context.newPage();
  await inspector.goto(`${next.origin}/options.html#your-data`);
  await expect
    .poll(async () => (await stored(inspector, "setup_email")).setup_email)
    .toBe("me@example.com");
  const after = await stored(inspector, [
    "playerIdentity",
    "onboarding_complete",
    ...choiceKeys,
  ]);
  assert.equal(after.onboarding_complete, "true");
  assert.equal(after.collection_mode_cursor, "shared");
  assert.equal(after.collection_mode_viewport, "local");
  assert.equal(after.newtab_takeover_enabled, false);
  assert.deepEqual(after.collection_keyboard_filter_substrings, ["hush"]);
  assert.deepEqual(after.site_settings, {
    "bank.example": { level: "off", since: 5 },
  });
  assert.deepEqual(
    pick(after, choiceKeys),
    await stored(settings, choiceKeys),
    "every choice matches the old browser",
  );
  assert.equal(
    after.playerIdentity.public.publicKey,
    oldYou.public.publicKey,
    "the new browser is the same person",
  );
  assert.deepEqual(after.playerIdentity.privateKey, oldYou.privateKey);
  assert.equal(
    after.playerIdentity.public.playerStyle.colorPalette[0],
    "#aa3366",
    "finishing setup keeps the imported color",
  );
  assert.deepEqual(
    await experimentChoices(inspector),
    { COMMUTE: false, EMOTES: false },
    "experiments turned off in the old browser stay off",
  );
  await expect(experiment(inspector, "Internet Commute")).not.toBeChecked();
  await expect(experiment(inspector, "Message bottles")).toBeChecked();
  await experiment(inspector, "Emotes").scrollIntoViewIfNeeded();
  await shot(inspector, "11-experiments-new-browser");
  const counts = await eventCount(inspector);
  assert.equal(counts.element, 60);
  assert.ok(counts.cursor >= 2940, `cursor events arrived: ${counts.cursor}`);
  const accessPath = `/feature-access/${encodeURIComponent(oldYou.public.publicKey)}`;
  assert.ok(
    requests.some((r) => r.url.startsWith(accessPath)),
    "beta features were looked up for the imported person",
  );
  await page.getByRole("button", { name: "Close setup" }).click();
  await expect.poll(() => page.isClosed()).toBe(true);
  assert.deepEqual(next.errors, []);

  // ── Another new browser: history only, as a new person ──
  const fresh = await freshBrowser("fresh");
  open.push(fresh.context);
  const { playerIdentity: freshYou } = await stored(
    fresh.setup,
    "playerIdentity",
  );
  await chooseFile(fresh.setup, file);
  await fresh.setup.getByRole("radio", { name: /Start fresh/ }).check();
  await fresh.setup
    .getByRole("button", { name: "Import", exact: true })
    .click();
  await expect(fresh.setup.getByText("All set!")).toBeVisible({
    timeout: 30_000,
  });
  const kept = await stored(fresh.setup, "playerIdentity");
  assert.equal(kept.playerIdentity.public.publicKey, freshYou.public.publicKey);
  assert.equal((await eventCount(fresh.setup)).element, 60);
  assert.equal(await experimentChoices(fresh.setup), undefined);
  assert.deepEqual(fresh.errors, []);

  // ── That browser is in use now: its identity stays unless it is replaced ──
  const inUse = await fresh.context.newPage();
  await inUse.goto(`${fresh.origin}/options.html#your-data`);
  const importAgain = async (option) => {
    const chooser = inUse.waitForEvent("filechooser");
    await inUse.getByRole("button", { name: "Import data" }).click();
    await (await chooser).setFiles(file);
    if (option) await inUse.getByRole("radio", { name: option }).check();
  };
  const importButton = inUse.getByRole("button", {
    name: "Import",
    exact: true,
  });
  const identityId = async () =>
    (await stored(inUse, "playerIdentity")).playerIdentity.public.publicKey;
  await setExperiment(inUse, "Message bottles", false);
  await setExperiment(inUse, "Emotes", false);
  await setExperiment(inUse, "Emotes", true);
  const chosenHere = { BOTTLES: false, EMOTES: true };
  await expect.poll(() => experimentChoices(inUse)).toEqual(chosenHere);
  await importAgain();
  await expect(
    inUse.getByRole("radio", { name: /Keep being you/ }),
  ).toBeChecked();
  await importButton.scrollIntoViewIfNeeded();
  await shot(inUse, "9-identity-in-use");
  await importButton.click();
  await expect(inUse.getByText("Imported 0 events")).toBeVisible();
  assert.equal(await identityId(), freshYou.public.publicKey);
  assert.deepEqual(await experimentChoices(inUse), chosenHere);
  await importAgain(/Replace identity with import/);
  await importButton.click();
  await expect(inUse.getByText("now uses the imported identity")).toBeVisible();
  assert.equal(await identityId(), oldYou.public.publicKey);
  assert.deepEqual(await experimentChoices(inUse), {
    BOTTLES: false,
    COMMUTE: false,
    EMOTES: false,
  });
  // The open settings page shows them without a reload.
  await expect(experiment(inUse, "Internet Commute")).not.toBeChecked();
  await expect(experiment(inUse, "Emotes")).not.toBeChecked();
  await experiment(inUse, "Emotes").scrollIntoViewIfNeeded();
  await shot(inUse, "12-experiments-after-settings-import");
  // Importing the same person again leaves choices made here since alone.
  await setExperiment(inUse, "Internet Commute", true);
  await importAgain();
  await expect(importButton).toBeVisible();
  await expect(inUse.locator(".transfer-card__who")).toHaveCount(0);
  await importButton.click();
  await expect(inUse.getByText("Imported 0 events")).toBeVisible();
  assert.deepEqual(await experimentChoices(inUse), {
    BOTTLES: false,
    COMMUTE: true,
    EMOTES: false,
  });

  // Sharing is on in this browser, but history from another one stays put.
  assert.equal(
    (await stored(inUse, "collection_mode_cursor")).collection_mode_cursor,
    "shared",
  );
  await inUse.evaluate(() =>
    chrome.runtime.sendMessage({ type: "FLUSH_PENDING_UPLOADS" }),
  );
  assert.deepEqual(
    requests.filter((r) => r.body.includes('"seed-')).map((r) => r.url),
    [],
    "imported history is never uploaded",
  );

  // ── A file from before exports carried choices: sharing is asked first ──
  const text = gunzipSync(await readFile(file)).toString();
  const parsed = JSON.parse(text);
  delete parsed.setup;
  delete parsed.contents.setup;
  delete parsed.experiments;
  const olderFile = resolve(scratch, "older.json.gz");
  await writeFile(olderFile, gzipSync(JSON.stringify(parsed)));
  const older = await freshBrowser("older");
  open.push(older.context);
  await chooseFile(older.setup, olderFile);
  await older.setup
    .getByRole("button", { name: "Import", exact: true })
    .click();
  await expect(older.setup.getByText("Personalize your portrait")).toBeVisible({
    timeout: 30_000,
  });
  await expect(older.setup.locator('input[type="color"]')).toHaveValue(
    "#aa3366",
  );
  assert.deepEqual(
    await stored(older.setup, [
      "collection_mode_cursor",
      "onboarding_complete",
    ]),
    {},
    "nothing is shared before the person says so",
  );
  await older.setup.evaluate(() => scrollTo(0, 0));
  await shot(older.setup, "8-older-file-consent");
  await older.setup.getByRole("button", { name: /Abstain/ }).click();
  await older.setup.getByRole("button", { name: "Continue" }).click();
  await expect(older.setup.getByText("All set!")).toBeVisible();
  await expect(older.setup.getByText("Your sharing choices")).toHaveCount(0);
  const asked = await stored(older.setup, [
    "collection_mode_cursor",
    "onboarding_complete",
    "playerIdentity",
  ]);
  assert.equal(asked.collection_mode_cursor, "local");
  assert.equal(asked.onboarding_complete, "true");
  assert.equal(
    asked.playerIdentity.public.playerStyle.colorPalette[0],
    "#aa3366",
  );
  assert.deepEqual(older.errors, []);

  console.log(
    "Setup import passed: same person, history and choices; an older file still asks what to share.",
  );
} finally {
  await Promise.all(open.map((context) => context.close()));
  await new Promise((done) => server.close(done));
  await rm(scratch, { recursive: true, force: true });
}
