// ABOUTME: Manages shared link-click glow state for anchor elements on a page.
// ABOUTME: Tracks click counts and recent player colors per destination link.

import { computeGlowStyle, applyInlineGlow, applySingleLineGlow, buildPseudoElementCSS } from "./link-glow-renderer";
import { isWikiArticleUrl } from "../custom-sites/wikipedia";
import { canonicalWikipediaPath } from "../custom-sites/wikipedia-path";
import type { PageDataChannel } from "@playhtml/common";

export interface LinkClickEntry {
  count: number;
  recentColors: string[];
}

export interface PageLinkData {
  links: Record<string, LinkClickEntry>;
  totalClicks: number;
}

export const MAX_RECENT_COLORS = 8;
const DECAY_EVERY = 100;
const DECAY_AMOUNT = 5;

let nextGlowId = 0;

function getArticleLinkPath(link: HTMLAnchorElement): string | null {
  try {
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin) return null;
    if (!url.pathname.startsWith("/wiki/")) return null;
    if (!isWikiArticleUrl(url.href)) return null;
    return url.pathname;
  } catch {
    return null;
  }
}

export class LinkGlowManager {
  private data: PageLinkData = { links: {}, totalClicks: 0 };
  private observer: IntersectionObserver | null = null;
  private visibleLinks = new Set<HTMLAnchorElement>();
  private cleanups: (() => void)[] = [];
  private channel: PageDataChannel<PageLinkData> | null = null;
  private originalStyles = new Map<HTMLAnchorElement, Record<string, string>>();
  private linkClasses = new Map<HTMLAnchorElement, string>();
  private styleEl: HTMLStyleElement | null = null;

  constructor(
    private playerColor: () => string,
    private createPageData: <T>(name: string, defaultValue: T) => PageDataChannel<T>,
  ) {}

  init(): void {
    this.styleEl = document.createElement("style");
    this.styleEl.id = "playhtml-link-glow-styles";
    document.head.appendChild(this.styleEl);

    this.channel = this.createPageData<PageLinkData>(
      `link-glows:${canonicalWikipediaPath(location.pathname)}`,
      { links: {}, totalClicks: 0 },
    );

    this.channel.onUpdate((data) => {
      this.data = data;
      this.renderGlows();
    });

    this.data = this.channel.getData();

    this.cleanups.push(() => {
      this.channel?.destroy();
      this.styleEl?.remove();
    });

    this.scanLinks();
  }

  recordClick(destPath: string): void {
    if (!this.channel) return;
    this.channel.setData((draft: PageLinkData) => {
      if (!draft.links[destPath]) {
        draft.links[destPath] = { count: 0, recentColors: [] };
      }
      draft.links[destPath].count += 1;
      const colors = draft.links[destPath].recentColors;
      const color = this.playerColor();
      if (!colors.includes(color)) {
        colors.push(color);
        if (colors.length > MAX_RECENT_COLORS) colors.shift();
      }

      draft.totalClicks = (draft.totalClicks ?? 0) + 1;
      if (draft.totalClicks >= DECAY_EVERY) {
        draft.totalClicks = 0;
        for (const path of Object.keys(draft.links)) {
          draft.links[path].count = Math.max(0, draft.links[path].count - DECAY_AMOUNT);
          if (draft.links[path].count === 0) {
            delete draft.links[path];
          }
        }
      }
    });

    // Immediately re-read and render — onUpdate fires async and may be too late
    // if the page is about to navigate
    this.data = this.channel.getData();
    this.renderGlows();
  }

  private scanLinks(): void {
    const content = document.querySelector("#mw-content-text .mw-parser-output");
    if (!content) return;

    const wikiLinks = content.querySelectorAll<HTMLAnchorElement>("a[href]");
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const link = entry.target as HTMLAnchorElement;
          if (entry.isIntersecting) {
            this.visibleLinks.add(link);
          } else {
            this.visibleLinks.delete(link);
            this.removeGlow(link);
          }
        }
        this.renderGlows();
      },
      { rootMargin: "100px 0px" }
    );

    for (const link of wikiLinks) {
      const destPath = getArticleLinkPath(link);
      if (!destPath) continue;

      const onClick = () => this.recordClick(destPath);
      link.addEventListener("click", onClick);
      this.cleanups.push(() => link.removeEventListener("click", onClick));
      this.observer.observe(link);
    }
  }

  private getOrCreateClass(link: HTMLAnchorElement): string {
    let cls = this.linkClasses.get(link);
    if (!cls) {
      cls = `plh-glow-${nextGlowId++}`;
      this.linkClasses.set(link, cls);
    }
    return cls;
  }

  private removeGlow(link: HTMLAnchorElement): void {
    const saved = this.originalStyles.get(link);
    if (!saved) return;
    for (const [prop, val] of Object.entries(saved)) {
      link.style.setProperty(prop, val);
    }
    const cls = this.linkClasses.get(link);
    if (cls) link.classList.remove(cls);
    this.originalStyles.delete(link);
  }

  private applyGlow(
    link: HTMLAnchorElement,
    style: NonNullable<ReturnType<typeof computeGlowStyle>>,
    wraps: boolean,
  ): void {
    if (!this.originalStyles.has(link)) {
      this.originalStyles.set(link, {
        position: link.style.position,
        "z-index": link.style.zIndex,
        background: link.style.background,
        "box-decoration-break": link.style.getPropertyValue("box-decoration-break"),
        "-webkit-box-decoration-break": link.style.getPropertyValue("-webkit-box-decoration-break"),
        filter: link.style.filter,
        padding: link.style.padding,
        margin: link.style.margin,
        "border-radius": link.style.borderRadius,
      });
    }

    if (wraps) {
      applyInlineGlow(link, style);
    } else {
      applySingleLineGlow(link, this.getOrCreateClass(link));
    }
  }

  private renderGlows(): void {
    let pageMax = 0;
    for (const entry of Object.values(this.data.links)) {
      if (entry.count > pageMax) pageMax = entry.count;
    }

    // Collect pseudo-element CSS rules for single-line links
    const cssRules: string[] = [];

    for (const link of this.visibleLinks) {
      const destPath = getArticleLinkPath(link);
      if (!destPath) {
        this.removeGlow(link);
        continue;
      }

      const entry = this.data.links[destPath];

      if (!entry || entry.count === 0) {
        this.removeGlow(link);
        continue;
      }

      const style = computeGlowStyle(entry.recentColors, entry.count, pageMax);
      if (!style) {
        this.removeGlow(link);
        continue;
      }

      const wraps = link.getClientRects().length > 1;
      this.applyGlow(link, style, wraps);

      if (!wraps) {
        const cls = this.linkClasses.get(link)!;
        cssRules.push(...buildPseudoElementCSS(cls, style));
      }
    }

    // Update the injected stylesheet
    if (this.styleEl) {
      this.styleEl.textContent = cssRules.join("\n");
    }
  }

  destroy(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }

    for (const cleanup of this.cleanups) {
      cleanup();
    }
    this.cleanups = [];

    for (const link of [...this.originalStyles.keys()]) {
      this.removeGlow(link);
    }
    this.visibleLinks.clear();
    this.originalStyles.clear();
    this.linkClasses.clear();
    this.channel = null;
  }
}
