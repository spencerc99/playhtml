// ABOUTME: Lends a simulated person a real browser: their hand moves its mouse, their words are typed.
// ABOUTME: The real extension does everything else, and the crowd is told what came of it.

import type { Arrival, Crowd, Person, TimedEvent } from "../people/crowd.ts";
import { GESTURES } from "../people/crowd.ts";
import { pageUrl } from "../town/town.ts";
import type { CrowdWindow } from "./window.ts";

const HAND_INTERVAL_MS = 40;

export class Driver {
  private stopped = false;
  private busy: Promise<void> = Promise.resolve();
  private loading = true;
  private lastX = -1;
  private lastY = -1;
  private readySlug = "";
  readonly done: Promise<void>;

  constructor(
    private crowd: Crowd,
    readonly person: Person,
    readonly window: CrowdWindow,
  ) {
    person.browserDriven = true;
    this.done = this.moveHand();
  }

  /** Call for every crowd event. */
  tell(event: TimedEvent): void {
    if (event.who !== this.person.persona.name) return;
    const { page } = this.window;
    switch (event.type) {
      case "arrive":
        if (event.how === "opened")
          this.load(() => page.goto(pageUrl(this.crowd.town, event.page)));
        return;
      case "depart":
        if (event.to === null) this.load(() => page.goto("about:blank"));
        return;
      case "say":
        this.queue(async () => {
          await this.window.waitForExtension();
          await page.keyboard.press("/");
          await page.waitForTimeout(250);
          await page.keyboard.type(event.text, { delay: 30 });
          await page.keyboard.press("Enter");
          await page.waitForTimeout(150);
          await page.keyboard.press("Escape");
        });
        return;
      case "wave":
        this.queue(async () => {
          await this.window.waitForExtension();
          await page.keyboard.press("Control+e");
          await page.waitForTimeout(200);
          await page.keyboard.press(
            String(GESTURES.indexOf(event.gesture) + 1),
          );
        });
        return;
      case "follow":
        this.queue(async () => {
          await this.window.waitForExtension();
          await page.keyboard.press("f");
          // Whoever is nearest is who the extension follows, and only if someone is near enough.
          for (let tries = 0; tries < 8; tries++) {
            await page.waitForTimeout(250);
            if (await this.window.isFollowing()) return;
          }
          this.crowd.dropFollow(this.person);
        });
        return;
      case "unfollow":
        this.queue(async () => {
          if (await this.window.isFollowing())
            await page.keyboard.press("Escape");
        });
    }
  }

  /** The crowd wants this person on another page. */
  travel(to: string, how: Arrival): void {
    const { page } = this.window;
    const from = this.window.slug;
    this.load(async () => {
      if (how === "link") {
        await page.evaluate((path) => {
          const link = [
            ...document.querySelectorAll<HTMLAnchorElement>(
              "#mw-content-text a[href]",
            ),
          ].find(
            (candidate) =>
              decodeURIComponent(new URL(candidate.href).pathname) === path,
          );
          link?.click();
        }, `/wiki/${to}`);
        await page.waitForURL(pageUrl(this.crowd.town, to), {
          waitUntil: "domcontentloaded",
        });
      } else if (how === "back")
        await page.goBack({ waitUntil: "domcontentloaded" });
      else
        await page.goto(pageUrl(this.crowd.town, to), {
          waitUntil: "domcontentloaded",
        });
      if (this.window.slug !== from)
        this.crowd.place(this.person, this.window.slug, how);
    });
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.done;
  }

  private load(action: () => Promise<unknown>): void {
    this.loading = true;
    this.readySlug = "";
    this.queue(async () => {
      try {
        await action();
      } finally {
        this.loading = false;
      }
    });
  }

  private queue(action: () => Promise<unknown>): void {
    this.busy = this.busy.then(async () => {
      if (this.stopped) return;
      try {
        await action();
      } catch (error) {
        this.window.errors.push(`driver: ${String(error).split("\n")[0]}`);
      }
    });
  }

  private async moveHand(): Promise<void> {
    const { person, window, crowd } = this;
    while (!this.stopped) {
      const started = Date.now();
      try {
        const slug = window.slug;
        // The extension carried them along behind someone.
        if (
          !this.loading &&
          slug &&
          person.page !== null &&
          slug !== person.page
        )
          crowd.place(person, slug, "followed");
        if (!this.loading && slug && slug === person.page) {
          if (slug !== this.readySlug) {
            // Moves made before the extension is listening are never seen, so wait and then move.
            await window.waitForExtension().catch(() => undefined);
            this.readySlug = slug;
            this.lastX = -1;
          }
          const actual = await window.page.evaluate(() => scrollY);
          if (person.following && !person.body.isScrolling)
            person.body.scrolledTo(actual);
          const { x, y } = person.body;
          if (x !== this.lastX || y !== this.lastY) {
            await window.page.mouse.move(x, y);
            this.lastX = x;
            this.lastY = y;
          }
          const off = person.body.scrollY - actual;
          if (Math.abs(off) > 4) await window.page.mouse.wheel(0, off);
        }
      } catch {
        // A page that is on its way out can't be touched; try again next time.
      }
      await new Promise((resolve) =>
        setTimeout(
          resolve,
          Math.max(5, HAND_INTERVAL_MS - (Date.now() - started)),
        ),
      );
    }
  }
}
