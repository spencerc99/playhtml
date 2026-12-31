// ABOUTME: A real Firefox with the built extension, for watching a crowd from another browser.
// ABOUTME: Reads what's on the page itself; Firefox keeps closed shadow roots to itself.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { startMirrorProxy } from "../town/mirror.ts";
import { slugFromUrl, type Town } from "../town/town.ts";
import { drawnCursors, type Eyes, type Sight } from "./window.ts";

export interface FirefoxOptions {
  /** The Firefox program. */
  program: string;
  /** The extension built with `bun run build:firefox`. */
  extension: string;
  mirrorPort: number;
  town: Town;
  headless: boolean;
}

export class FirefoxWindow implements Eyes {
  readonly errors: string[] = [];
  readonly name = "firefox";

  private constructor(
    private browser: Browser,
    private page: Page,
    private town: Town,
    private closeProxy: () => void,
  ) {
    page.on("pageerror", (error) =>
      this.errors.push(String((error as Error).message ?? error)),
    );
  }

  static async open(options: FirefoxOptions): Promise<FirefoxWindow> {
    const proxy = await startMirrorProxy(options.mirrorPort);
    const browser = await puppeteer.launch({
      browser: "firefox",
      executablePath: options.program,
      headless: options.headless,
      acceptInsecureCerts: true,
      userDataDir: mkdtempSync(path.join(tmpdir(), "crowd-firefox-")),
      defaultViewport: {
        width: options.town.width,
        height: options.town.viewportHeight,
      },
      extraPrefsFirefox: {
        "network.proxy.type": 1,
        "network.proxy.ssl": "127.0.0.1",
        "network.proxy.ssl_port": proxy.port,
        "network.proxy.http": "127.0.0.1",
        "network.proxy.http_port": proxy.port,
        "network.proxy.no_proxies_on": "",
      },
    });
    await browser.installExtension(options.extension);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const page = await browser.newPage();
    return new FirefoxWindow(browser, page, options.town, proxy.close);
  }

  get slug(): string | null {
    return slugFromUrl(this.town, this.page.url());
  }

  async goto(url: string): Promise<void> {
    await this.page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 40_000,
    });
    await this.page.mouse.move(this.town.width - 60, 60);
  }

  async look(): Promise<Sight> {
    const drawn = await this.page.evaluate(drawnCursors);
    return { slug: this.slug ?? "", ...drawn };
  }

  async picture(file: string): Promise<void> {
    writeFileSync(file, await this.page.screenshot());
  }

  async close(): Promise<void> {
    await this.browser.close();
    this.closeProxy();
  }
}
