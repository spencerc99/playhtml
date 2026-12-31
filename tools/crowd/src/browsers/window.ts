// ABOUTME: One real browser with the built extension installed, seen and driven from outside.
// ABOUTME: Reads what the extension actually drew, including inside its closed shadow roots.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  chromium,
  type BrowserContext,
  type CDPSession,
  type Page,
} from "@playwright/test";
import { mirrorBrowserArgs } from "../town/mirror.ts";
import { slugFromUrl, type Town } from "../town/town.ts";

export interface WindowOptions {
  /** Folder holding the built extension's manifest. */
  extension: string;
  mirrorPort: number;
  town: Town;
  headless?: boolean;
  scale?: number;
}

export interface DrawnCursor {
  color: string;
  name: string | null;
  /** Page coordinates of the cursor's tip. */
  x: number;
  y: number;
}

export interface Sight {
  slug: string;
  scrollY: number;
  cursors: DrawnCursor[];
  /** All of the extension's own words on the page. */
  words: string;
}

/** Anything a witness can look through. */
export interface Eyes {
  readonly name: string;
  readonly slug: string | null;
  readonly errors: string[];
  look(): Promise<Sight>;
  picture(file: string): Promise<void>;
  close(): Promise<void>;
}

/** Runs inside the page: every cursor and floating word the extension put there. */
export function drawnCursors(): Omit<Sight, "slug"> {
  const cursors = [
    ...document.querySelectorAll<HTMLElement>(".playhtml-cursor-other"),
  ].filter(
    (element) =>
      !/fade-out/.test(element.className) &&
      getComputedStyle(element).display !== "none",
  );
  const floating = [...document.body.children]
    .filter(
      (element) =>
        element.tagName === "DIV" &&
        (element as HTMLElement).style.position === "fixed",
    )
    .map(
      (element) =>
        `${element.textContent} ${element.shadowRoot?.textContent ?? ""}`,
    );
  return {
    scrollY,
    cursors: cursors.map((element) => {
      const box = element.getBoundingClientRect();
      return {
        color: element.dataset.color ?? "",
        name:
          element.querySelector(".playhtml-cursor-name")?.textContent ?? null,
        x: Math.round(box.x + scrollX),
        y: Math.round(box.y + scrollY),
      };
    }),
    words: floating.join(" | ").replace(/\s+/g, " "),
  };
}

interface DomNode {
  nodeType: number;
  nodeName: string;
  nodeValue: string;
  shadowRoots?: DomNode[];
  children?: DomNode[];
}

/** Height of the tabs and address bar, which a headless window still sets aside. */
const BROWSER_BAR_PX = 87;

export class CrowdWindow implements Eyes {
  readonly errors: string[] = [];
  private session: CDPSession | null = null;

  private constructor(
    readonly name: string,
    readonly context: BrowserContext,
    readonly page: Page,
    private town: Town,
  ) {
    page.on("pageerror", (error) => this.errors.push(error.message));
    page.on("console", (message) => {
      if (
        message.type() === "error" &&
        !/Failed to load resource|net::/.test(message.text())
      ) {
        this.errors.push(message.text().slice(0, 300));
      }
    });
  }

  static async open(
    name: string,
    options: WindowOptions,
  ): Promise<CrowdWindow> {
    const context = await chromium.launchPersistentContext(
      mkdtempSync(path.join(tmpdir(), "crowd-")),
      {
        executablePath: process.env.CROWD_CHROMIUM,
        channel: process.env.CROWD_CHROMIUM ? undefined : "chromium",
        headless: options.headless ?? true,
        // Filming gets every pixel only when the browser itself is scaled, not the emulated screen.
        ...(options.scale && options.scale !== 1
          ? { viewport: null }
          : {
              viewport: {
                width: options.town.width,
                height: options.town.viewportHeight,
              },
            }),
        ignoreHTTPSErrors: true,
        args: [
          `--disable-extensions-except=${options.extension}`,
          `--load-extension=${options.extension}`,
          ...mirrorBrowserArgs(options.mirrorPort),
          ...(options.scale && options.scale !== 1
            ? [
                `--force-device-scale-factor=${options.scale}`,
                `--window-size=${options.town.width},${options.town.viewportHeight + BROWSER_BAR_PX}`,
              ]
            : []),
        ],
      },
    );
    if (!context.serviceWorkers()[0])
      await context.waitForEvent("serviceworker");
    // The extension opens its welcome page on install.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    for (const extra of context.pages().slice(1)) await extra.close();
    const page = context.pages()[0];
    page.setDefaultTimeout(25_000);
    return new CrowdWindow(name, context, page, options.town);
  }

  get slug(): string | null {
    return slugFromUrl(this.town, this.page.url());
  }

  /** Gives the extension's own identity a name and color, and returns the id it made for itself. */
  async become(name: string, color: string): Promise<string> {
    const worker = this.context.serviceWorkers()[0];
    return worker.evaluate(
      async ({ name, color }) => {
        const { storage } = (
          globalThis as unknown as {
            chrome: { storage: { local: ExtensionStorage } };
          }
        ).chrome;
        interface ExtensionStorage {
          get(key: string): Promise<Record<string, any>>;
          set(values: Record<string, unknown>): Promise<void>;
        }
        for (;;) {
          const { playerIdentity } = await storage.local.get("playerIdentity");
          if (playerIdentity?.public) {
            playerIdentity.public.name = name;
            playerIdentity.public.playerStyle = {
              ...playerIdentity.public.playerStyle,
              colorPalette: [color],
            };
            // Otherwise the extension asks Wikipedia for a random article to name them after.
            await storage.local.set({ playerIdentity, wiki_chat_handle: name });
            return playerIdentity.public.publicKey as string;
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      },
      { name, color },
    );
  }

  async look(): Promise<Sight> {
    const drawn = await this.page.evaluate(drawnCursors);
    return {
      slug: this.slug ?? "",
      ...drawn,
      words: `${await this.readWords()} | ${drawn.words}`,
    };
  }

  async picture(file: string): Promise<void> {
    await this.page.screenshot({ path: file });
  }

  async isFollowing(): Promise<boolean> {
    return /(following|browsing together|finding them\.\.\.) ?esc to/.test(
      await this.readWords(),
    );
  }

  /** The count of people is the last thing the extension adds, so its keys work once that is there. */
  async waitForExtension(): Promise<void> {
    await this.page.waitForFunction(
      () =>
        [...document.body.children].some(
          (element) =>
            /\d+ here/.test(element.textContent ?? "") &&
            (element as HTMLElement).style.position === "fixed",
        ),
      undefined,
      { timeout: 8_000 },
    );
  }

  async close(): Promise<void> {
    await this.context.close();
  }

  private async readWords(): Promise<string> {
    this.session ??= await this.context.newCDPSession(this.page);
    const { root } = await this.session.send("DOM.getDocument", {
      depth: -1,
      pierce: true,
    });
    const words: string[] = [];
    const walk = (node: DomNode, inExtension: boolean) => {
      if (node.nodeName === "SCRIPT" || node.nodeName === "STYLE") return;
      if (node.nodeType === 3 && inExtension) words.push(node.nodeValue);
      for (const shadow of node.shadowRoots ?? []) walk(shadow, true);
      for (const child of node.children ?? []) walk(child, inExtension);
    };
    walk(root as DomNode, false);
    return words.join("").replace(/\s+/g, " ");
  }
}
