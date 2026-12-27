// ABOUTME: Verifies which setup choices an export carries and which files an import may trust.
// ABOUTME: Guards consent: incomplete choices are never read as agreeing to share.

import { afterEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import { parseExportedSetup, readSetupForExport } from "../utils/exportedSetup";

const complete = {
  modes: { cursor: "shared", keyboard: "local" },
  legibility: 50,
  filteredWords: [],
  sites: {},
};

afterEach(() => vi.restoreAllMocks());

describe("readSetupForExport", () => {
  it("carries choices once setup is finished", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      onboarding_complete: "true",
      collection_mode_cursor: "shared",
      collection_keyboard_privacy_level: 80,
      collection_keyboard_filter_substrings: ["hush"],
      site_settings: { "bank.example": { level: "just-me", since: 3 } },
    });
    const setup = await readSetupForExport();
    expect(setup).toMatchObject({
      legibility: 80,
      filteredWords: ["hush"],
      sites: { "bank.example": { level: "just-me", since: 3 } },
    });
    expect(setup?.modes).toMatchObject({ cursor: "shared", viewport: "local" });
    expect(parseExportedSetup(JSON.parse(JSON.stringify(setup)))).toEqual(
      setup,
    );
  });

  it("carries nothing when setup was never finished", async () => {
    vi.mocked(browser.storage.local.get).mockResolvedValue({
      collection_mode_cursor: "shared",
    });
    expect(await readSetupForExport()).toBeNull();
  });
});

describe("parseExportedSetup", () => {
  it.each([
    ["nothing", undefined],
    ["no modes", { ...complete, modes: {} }],
    ["unknown modes", { ...complete, modes: { cursor: "public" } }],
    ["no site settings", { ...complete, sites: undefined }],
    ["no filtered words", { ...complete, filteredWords: undefined }],
    ["no legibility", { ...complete, legibility: undefined }],
  ])("refuses choices with %s", (_, value) => {
    expect(parseExportedSetup(value)).toBeNull();
  });

  it("keeps collectors it can't read, and scraps, on this device", () => {
    const setup = parseExportedSetup({
      ...complete,
      modes: { cursor: "shared", keyboard: "loud", element: "shared" },
    });
    expect(setup?.modes).toMatchObject({
      cursor: "shared",
      keyboard: "local",
      navigation: "local",
      element: "local",
    });
  });
});
