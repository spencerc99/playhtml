// ABOUTME: Tests which mode a collector is in when none, an old switch, or a mode is saved.
// ABOUTME: Verifies nothing is on, or saved as on, before setup is finished.

import { beforeEach, describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock("webextension-polyfill", () => ({
  default: {
    storage: {
      local: {
        get: async () => ({ ...stored.value }),
        set: async (items: Record<string, unknown>) => {
          Object.assign(stored.value, items);
        },
      },
    },
  },
}));

import {
  readCollectionModes,
  settleCollectionModes,
} from "../collectors/modes";

describe("saved collection modes", () => {
  beforeEach(() => {
    stored.value = {};
  });

  it("is off, and stays unsaved, before setup is finished", async () => {
    expect(await settleCollectionModes(["cursor", "element"])).toEqual({
      cursor: "off",
      element: "off",
    });
    expect(stored.value).toEqual({});
  });

  it("is local for a collector that came after setup", async () => {
    stored.value = { onboarding_complete: "true" };
    expect(await settleCollectionModes(["element"])).toEqual({
      element: "local",
    });
    expect(stored.value.collection_mode_element).toBe("local");
  });

  it("follows the old switches where no mode is saved", async () => {
    stored.value = {
      onboarding_complete: "true",
      collection_enabled_collectors: { cursor: false, keyboard: true },
    };
    expect(await readCollectionModes(["cursor", "keyboard"])).toEqual({
      cursor: "off",
      keyboard: "local",
    });
  });

  it("follows the saved mode over the old switch", async () => {
    stored.value = {
      collection_mode_cursor: "shared",
      collection_enabled_collectors: { cursor: false },
    };
    expect(await readCollectionModes(["cursor"])).toEqual({ cursor: "shared" });
  });
});
