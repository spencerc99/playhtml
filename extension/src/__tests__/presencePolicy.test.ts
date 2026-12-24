// ABOUTME: Verifies when the extension is allowed to create PlayHTML presence rooms.
// ABOUTME: Guards high-traffic sites from extension-owned rooms unless explicitly supported.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getCustomSiteRoom,
  getCustomSiteSettingsForHostname,
  getCustomSiteSettingsForLocation,
  initCustomSite,
  resolveCustomSiteSettingsForHostname,
  shouldEnableCursorsForHostname,
} from "../custom-sites";
import { initWikipedia } from "../custom-sites/wikipedia";
import {
  shouldInitializeCopresence,
  shouldStartExtensionPresence,
} from "../entrypoints/content/presencePolicy";

vi.mock("../custom-sites/wikipedia", () => ({
  initWikipedia: vi.fn(() => null),
}));

const customSiteDeps = {
  createPageData: vi.fn(),
  createPresenceRoom: vi.fn(),
  presence: {} as any,
  cursorClient: {},
  savedData: Promise.resolve(),
  playerColor: "#4a9a8a",
};

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("launched copresence surfaces", () => {
  it("keeps Wikipedia launched without experiment access", () => {
    const wikipediaCursorsEnabled =
      shouldEnableCursorsForHostname("en.wikipedia.org");

    expect(
      shouldInitializeCopresence({
        featureEnabled: false,
        customSiteCursorsEnabled: wikipediaCursorsEnabled,
      }),
    ).toBe(true);
    expect(
      shouldStartExtensionPresence({
        nativePlayhtmlDetected: false,
        cursorsEnabled: wikipediaCursorsEnabled,
      }),
    ).toBe(true);
  });

  it("keeps unsupported sites disabled when the global feature is disabled", () => {
    expect(
      shouldInitializeCopresence({
        featureEnabled: false,
        customSiteCursorsEnabled:
          shouldEnableCursorsForHostname("www.youtube.com"),
      }),
    ).toBe(false);
  });
});

describe("shouldStartExtensionPresence", () => {
  it("does not start an extension-owned room when native PlayHTML exists", () => {
    expect(
      shouldStartExtensionPresence({
        nativePlayhtmlDetected: true,
        cursorsEnabled: true,
      }),
    ).toBe(false);
  });

  it("does not start an extension-owned room on pages without explicit cursor support", () => {
    expect(
      shouldStartExtensionPresence({
        nativePlayhtmlDetected: false,
        cursorsEnabled: false,
      }),
    ).toBe(false);
  });

  it("starts an extension-owned room only for explicit cursor sites", () => {
    expect(
      shouldStartExtensionPresence({
        nativePlayhtmlDetected: false,
        cursorsEnabled: true,
      }),
    ).toBe(true);
  });
});

describe("shouldEnableCursors", () => {
  it("leaves high-traffic domains disabled unless they get explicit support", () => {
    const highTrafficPages = [
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "https://www.google.com/search?q=playhtml",
      "https://x.com/home",
      "https://www.reddit.com/r/webdev/",
      "https://www.tiktok.com/@example/video/123",
    ];

    for (const url of highTrafficPages) {
      expect(shouldEnableCursorsForHostname(new URL(url).hostname)).toBe(false);
    }
  });

  it("enables cursors for Wikipedia", () => {
    expect(shouldEnableCursorsForHostname("en.wikipedia.org")).toBe(true);
    expect(shouldEnableCursorsForHostname("wikipedia.org")).toBe(true);
  });

  it("does not enable cursors for Wikipedia lookalike domains", () => {
    expect(shouldEnableCursorsForHostname("fakewikipedia.org")).toBe(false);
    expect(shouldEnableCursorsForHostname("wikipedia.org.example.com")).toBe(
      false,
    );
  });
});

describe("custom site settings", () => {
  it("uses default supported-site settings for Wikipedia", () => {
    expect(getCustomSiteSettingsForHostname("en.wikipedia.org")).toEqual({
      cursorsEnabled: true,
      defaultRoomOptions: { includeSearch: false },
    });
  });

  it("preserves query parameters for Wikipedia editing rooms", () => {
    expect(
      getCustomSiteSettingsForLocation(
        "en.wikipedia.org",
        "/w/index.php",
        "?title=Max_Polyakov&gesuggestededit=1&veaction=edit",
      ),
    ).toEqual({
      cursorsEnabled: true,
      defaultRoomOptions: { includeSearch: true },
    });
    expect(
      getCustomSiteSettingsForLocation(
        "en.wikipedia.org",
        "/wiki/Max_Polyakov",
        "?veaction=edit",
      ),
    ).toEqual({
      cursorsEnabled: true,
      defaultRoomOptions: { includeSearch: true },
    });
    expect(
      getCustomSiteSettingsForLocation(
        "en.wikipedia.org",
        "/wiki/Max_Polyakov",
        "?action=edit",
      ),
    ).toEqual({
      cursorsEnabled: true,
      defaultRoomOptions: { includeSearch: true },
    });
    expect(
      getCustomSiteSettingsForLocation(
        "en.wikipedia.org",
        "/w/index.php",
        "?title=Max_Polyakov&oldid=123",
      ),
    ).toEqual({
      cursorsEnabled: true,
      defaultRoomOptions: { includeSearch: false },
    });
  });

  it("puts readers of one article in one room however its link was escaped", () => {
    const original = window.location;
    const roomAt = (href: string) => {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: new URL(href),
      });
      return getCustomSiteRoom();
    };
    try {
      const wiki = "https://en.wikipedia.org/wiki/";
      expect(roomAt(`${wiki}Orca_%28film%29`)).toBe("/wiki/Orca_(film)");
      expect(roomAt(`${wiki}Orca_(film)?x=1#Plot`)).toBe("/wiki/Orca_(film)");
      expect(roomAt(`${wiki}Orca?action=edit`)).toBe("/wiki/Orca?action=edit");
    } finally {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: original,
      });
    }
  });

  it("does not return settings for unsupported high-traffic sites", () => {
    expect(getCustomSiteSettingsForHostname("www.youtube.com")).toBeNull();
  });

  it("allows explicit site settings to override room options", () => {
    const settings = resolveCustomSiteSettingsForHostname("videos.example", [
      {
        matches: (hostname) => hostname === "videos.example",
        init: async () => null,
        settings: { defaultRoomOptions: { includeSearch: true } },
      },
    ]);

    expect(settings).toEqual({
      cursorsEnabled: true,
      defaultRoomOptions: { includeSearch: true },
    });
  });
});

describe("initCustomSite", () => {
  it("initializes Wikipedia site modules for supported Wikipedia hosts", async () => {
    vi.stubGlobal("location", { hostname: "en.wikipedia.org" });

    await initCustomSite(customSiteDeps);

    expect(initWikipedia).toHaveBeenCalledWith(customSiteDeps);
  });

  it("does not initialize site modules for Wikipedia lookalike domains", async () => {
    vi.stubGlobal("location", { hostname: "fakewikipedia.org" });

    await expect(initCustomSite(customSiteDeps)).resolves.toBeNull();

    expect(initWikipedia).not.toHaveBeenCalled();
  });
});
