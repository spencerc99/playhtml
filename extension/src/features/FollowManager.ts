// ABOUTME: Handles the "follow someone" interaction on shared pages.
// ABOUTME: Follow state, scroll tethering, and cross-page navigation via presence API.

import type { PresenceAPI } from "@playhtml/common";
import type { WikiPresenceView } from "../custom-sites/wikipedia";
import { OffscreenIndicator } from "./OffscreenIndicator";
import { PHONE_LAYOUT_QUERY } from "../entrypoints/scraps/phoneLayout";
import { injectShadow } from "../entrypoints/content/inject-ui";
import { isTypingEvent } from "./extensionPageUi";
import {
  FOLLOW_AVAILABLE_ATTR,
  FOLLOW_PEER_EVENT,
  type FollowPeerDetail,
} from "./peerEvents";
import {
  findFollowDestination,
  type FollowDestination,
} from "./followDestination";

function isPhone(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia(PHONE_LAYOUT_QUERY).matches
  );
}

// The follow banner and countdown carry the only touch controls for stopping,
// so they sit in a shadow root where host-page button rules can't reach them.
const shadowHosts = new WeakMap<HTMLElement, HTMLElement>();

function appendIsolated(el: HTMLElement): void {
  const { host, shadow } = injectShadow({ hostStyle: "all:initial;" });
  shadow.append(el);
  shadowHosts.set(el, host);
}

function removeIsolated(el: HTMLElement): void {
  el.remove();
  shadowHosts.get(el)?.remove();
  shadowHosts.delete(el);
}

function phoneButton(label: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  Object.assign(button.style, {
    minHeight: "44px",
    padding: "0 16px",
    border: "1px solid rgba(90,78,65,0.25)",
    borderRadius: "22px",
    background: "#fffdf9",
    color: "#3d3833",
    font: "700 15px 'Atkinson Hyperlegible', system-ui, sans-serif",
    cursor: "pointer",
    flexShrink: "0",
  });
  button.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick();
  });
  return button;
}

export interface FollowState {
  targetPublicKey: string;
  targetColor: string;
  mutualFollow: boolean;
  scrollTetherActive: boolean;
  userOverrideUntil: number;
}

const HINT_DISMISS_MS = 4000;
// How close someone's cursor has to be to offer following them.
const NEARBY_PX = 250;
const NEARBY_CHECK_MS = 200;

const FOLLOW_TARGET_KEY = "playhtml-follow-target";

// Someone between two pages is in neither room until the next page has loaded
// and connected, so being absent isn't enough to call them lost.
const FIND_TARGET_MS = 15_000;
// Longer while the lobby still shows them on Wikipedia, somewhere we can't
// follow to: search results, a talk page, or a tab they switched away from.
const FIND_ONLINE_TARGET_MS = 60_000;
const END_MESSAGE_MS = 2500;

function colorDot(color: string, extraStyles?: Partial<CSSStyleDeclaration>): HTMLSpanElement {
  const dot = document.createElement("span");
  Object.assign(dot.style, {
    display: "inline-block",
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    background: color,
    ...extraStyles,
  });
  return dot;
}

function kbd(text: string): HTMLElement {
  const el = document.createElement("kbd");
  Object.assign(el.style, {
    border: "1px solid rgba(90,78,65,0.3)",
    borderRadius: "2px",
    padding: "1px 4px",
    fontFamily: "monospace",
    fontSize: "11px",
  });
  el.textContent = text;
  return el;
}

function muted(text: string, extraStyles?: Partial<CSSStyleDeclaration>): HTMLSpanElement {
  const el = document.createElement("span");
  Object.assign(el.style, { color: "#8a8279", ...extraStyles });
  el.textContent = text;
  return el;
}

export class FollowManager {
  private followState: FollowState | null = null;
  private hintElement: HTMLElement | null = null;
  private hintTrackingRaf: number | null = null;
  // Our own cursor in the viewport; null until the mouse first moves here.
  private mouse: { x: number; y: number } | null = null;
  private hintTimeout: ReturnType<typeof setTimeout> | null = null;
  private nearestTarget: { publicKey: string; color: string } | null = null;
  private cleanups: (() => void)[] = [];

  // UI elements
  private vignetteElement: HTMLElement | null = null;
  private statusBarElement: HTMLElement | null = null;
  private statusText: string | null = null;
  private navToastElement: HTMLElement | null = null;
  private pendingNav: FollowDestination | null = null;
  private updateCountdownText: (() => void) | null = null;

  // Navigation watching
  private navWatchInterval: ReturnType<typeof setInterval> | null = null;
  private navWatchOff: (() => void) | null = null;
  // The link that brought us here. Wikipedia redirects rewrite the address
  // after load, so this can differ from the current one.
  private arrivedVia: string | null = null;

  // Scroll tether
  private tetherRafId: number | null = null;
  private tetherScrollOff: (() => void) | null = null;
  private userOverrideUntil = 0;

  // Mutual follow callback
  private onMutualFollow: ((active: boolean) => void) | null = null;

  // "Being followed" state
  private followerBarElement: HTMLElement | null = null;
  private currentFollowers = new Set<string>();

  // Off-screen cursor indicators
  private offscreenIndicator = new OffscreenIndicator();

  /** `lobby` is the site-wide room, where people share the page they're on. */
  constructor(
    private presence: PresenceAPI,
    private lobby: PresenceAPI = presence,
  ) {}

  init(): void {
    // Left over when a page comes back from the back/forward cache.
    this.presence.setMyPresence("navigatingTo", null);

    // Resume a follow that carried over from the previous page
    const stored = sessionStorage.getItem(FOLLOW_TARGET_KEY);
    if (stored) {
      sessionStorage.removeItem(FOLLOW_TARGET_KEY);
      try {
        const { publicKey, color, url } = JSON.parse(stored);
        this.arrivedVia = url ?? null;
        this.follow(publicKey, color);
      } catch {
        /* ignore invalid stored data */
      }
    }

    // Moving to another room (a redirect settling on its real address) starts
    // with empty presence, so tell the new room who we're following.
    const onNavigated = () => {
      if (!this.followState) return;
      this.presence.setMyPresence("following", this.followState.targetPublicKey);
    };
    document.addEventListener("playhtml:navigated", onNavigated);
    this.cleanups.push(() =>
      document.removeEventListener("playhtml:navigated", onNavigated),
    );

    // Keyboard handler
    const onKeyDown = (e: KeyboardEvent) => this.handleKeyDown(e);
    document.addEventListener("keydown", onKeyDown);
    this.cleanups.push(() =>
      document.removeEventListener("keydown", onKeyDown),
    );

    const onMouseMove = (e: MouseEvent) => {
      this.mouse = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("mousemove", onMouseMove, { passive: true });
    const nearbyInterval = setInterval(
      () => this.updateNearest(),
      NEARBY_CHECK_MS,
    );
    this.cleanups.push(() => {
      window.removeEventListener("mousemove", onMouseMove);
      clearInterval(nearbyInterval);
    });

    this.watchForFollowers();

    const onFollowPeer = (e: Event) => {
      const detail = (e as CustomEvent<Partial<FollowPeerDetail>>)
        .detail;
      if (!detail?.publicKey) return;
      if (this.followState) this.unfollow();
      this.removeHint();
      this.follow(detail.publicKey, detail.color ?? "#4a9a8a");
    };
    window.addEventListener(FOLLOW_PEER_EVENT, onFollowPeer);
    document.documentElement.setAttribute(FOLLOW_AVAILABLE_ATTR, "");
    this.cleanups.push(() => {
      window.removeEventListener(FOLLOW_PEER_EVENT, onFollowPeer);
      document.documentElement.removeAttribute(FOLLOW_AVAILABLE_ATTR);
    });
  }

  // Reads where everyone is right now instead of waiting to be told that
  // someone came near, so it can't miss a person who was already close when the
  // page loaded, when a follow ended, or when a redirect changed rooms.
  private findNearest(): {
    publicKey: string;
    color: string;
    x: number;
    y: number;
  } | null {
    if (!this.mouse) return null;
    let nearest = null;
    let nearestDistance = NEARBY_PX;
    for (const [publicKey, person] of this.presence.getPresences()) {
      if (person.isMe || !person.cursor) continue;
      // Presence cursors are already relative to our viewport.
      const { x, y } = person.cursor;
      const distance = Math.hypot(x - this.mouse.x, y - this.mouse.y);
      if (distance >= nearestDistance) continue;
      nearestDistance = distance;
      const color =
        person.playerIdentity?.playerStyle?.colorPalette?.[0] ?? "#4a9a8a";
      nearest = { publicKey, color, x, y };
    }
    return nearest;
  }

  private updateNearest(): void {
    if (this.followState) return;
    const nearest = this.findNearest();
    // Offer once each time someone comes near, not again until they've left.
    const isNew = nearest?.publicKey !== this.nearestTarget?.publicKey;
    this.nearestTarget = nearest;
    if (!isNew) return;
    this.removeHint();
    // Phones have no f key; tapping the cursor offers Follow instead.
    if (nearest && !isPhone()) {
      this.showHint(nearest.x, nearest.y, nearest.color);
    }
  }

  destroy(): void {
    if (this.followState) this.presence.setMyPresence("following", null);
    this.followState = null;
    this.removeHint();
    this.removeFollowUI();
    this.removeNavToast();
    this.stopNavWatch();
    this.stopScrollTether();
    this.offscreenIndicator.destroy();
    this.followerBarElement?.remove();
    this.followerBarElement = null;
    this.currentFollowers.clear();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
  }

  setMutualFollowCallback(cb: (active: boolean) => void): void {
    this.onMutualFollow = cb;
  }

  hasFollowers(): boolean {
    const myKey = this.presence.getMyIdentity().publicKey;
    for (const p of this.presence.getPresences().values()) {
      if ((p as WikiPresenceView).following === myKey && !p.isMe) return true;
    }
    return false;
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (isTypingEvent(e)) return;

    // Bare F only: Cmd/Ctrl+F is the browser's find and must never toggle follow.
    if (
      (e.key === "f" || e.key === "F") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey
    ) {
      this.handleFollowKey();
    }
    if (e.key === "Escape" && this.followState) {
      this.unfollow();
    }
  }

  private handleFollowKey(): void {
    if (this.followState) {
      this.unfollow();
      return;
    }
    const nearest = this.findNearest();
    if (nearest) {
      this.removeHint();
      this.nearestTarget = nearest;
      this.follow(nearest.publicKey, nearest.color);
    }
  }

  private follow(publicKey: string, color: string): void {
    this.followState = {
      targetPublicKey: publicKey,
      targetColor: color,
      mutualFollow: false,
      scrollTetherActive: true,
      userOverrideUntil: 0,
    };
    this.presence.setMyPresence("following", publicKey);
    this.showFollowUI();
    this.startScrollTether();
    this.watchTargetNavigation();
  }

  private unfollow(endMessage?: string): void {
    this.followState = null;
    this.presence.setMyPresence("following", null);
    this.removeFollowUI(endMessage);
    this.removeNavToast();
    this.stopNavWatch();
    this.stopScrollTether();
    this.offscreenIndicator.destroy();
  }

  // --- Hint UI ---

  private showHint(x: number, y: number, color: string): void {
    // Clamp to viewport
    const cx = Math.max(10, Math.min(window.innerWidth - 160, x + 20));
    const cy = Math.max(10, Math.min(window.innerHeight - 40, y - 30));

    // If hint exists, just update position
    if (this.hintElement) {
      this.hintElement.style.left = `${cx}px`;
      this.hintElement.style.top = `${cy}px`;
      return;
    }

    const hint = document.createElement("div");
    Object.assign(hint.style, {
      position: "fixed",
      left: `${cx}px`,
      top: `${cy}px`,
      fontFamily: "'Atkinson Hyperlegible', system-ui, sans-serif",
      fontSize: "12px",
      color: "#3d3833",
      background: "rgba(250, 247, 242, 0.95)",
      border: "1px solid rgba(90, 78, 65, 0.2)",
      borderRadius: "4px",
      padding: "6px 10px",
      zIndex: "2147483647",
      pointerEvents: "none",
      opacity: "0",
      transition: "opacity 0.3s ease, left 0.1s ease, top 0.1s ease",
      whiteSpace: "nowrap",
    });
    hint.append(
      colorDot(color, { marginRight: "6px", verticalAlign: "middle" }),
      "press ",
      kbd("F"),
      " to follow",
    );

    document.body.appendChild(hint);
    this.hintElement = hint;
    requestAnimationFrame(() => {
      hint.style.opacity = "1";
    });
    this.hintTimeout = setTimeout(() => this.removeHint(), HINT_DISMISS_MS);

    // Continuously track the nearest cursor's rendered position
    this.startHintTracking();
  }

  private startHintTracking(): void {
    if (this.hintTrackingRaf) return;

    const track = () => {
      this.hintTrackingRaf = requestAnimationFrame(track);
      if (!this.hintElement || !this.nearestTarget) return;

      // Look up the target's cursor position via presence API
      const presences = this.presence.getPresences();
      const target = presences.get(this.nearestTarget.publicKey);
      if (!target?.cursor) return;

      const { x, y } = target.cursor;
      const cx = Math.max(10, Math.min(window.innerWidth - 160, x + 20));
      const cy = Math.max(10, Math.min(window.innerHeight - 40, y - 30));
      this.hintElement!.style.left = `${cx}px`;
      this.hintElement!.style.top = `${cy}px`;
    };
    this.hintTrackingRaf = requestAnimationFrame(track);
  }

  private removeHint(): void {
    if (this.hintTimeout) {
      clearTimeout(this.hintTimeout);
      this.hintTimeout = null;
    }
    if (this.hintTrackingRaf) {
      cancelAnimationFrame(this.hintTrackingRaf);
      this.hintTrackingRaf = null;
    }
    if (this.hintElement) {
      this.hintElement.remove();
      this.hintElement = null;
    }
  }

  // --- Follow UI (vignette + status bar) ---

  private showFollowUI(): void {
    if (!this.followState) return;
    const color = this.followState.targetColor;

    const vignette = document.createElement("div");
    Object.assign(vignette.style, {
      position: "fixed",
      inset: "0",
      pointerEvents: "none",
      zIndex: "2147483646",
      boxShadow: `inset 0 0 120px 30px ${color}25`,
      transition: "opacity 0.5s ease",
      opacity: "0",
    });
    document.body.appendChild(vignette);
    this.vignetteElement = vignette;
    requestAnimationFrame(() => {
      vignette.style.opacity = "1";
    });

    const bar = document.createElement("div");
    Object.assign(bar.style, {
      position: "fixed",
      bottom: "16px",
      left: "50%",
      transform: "translateX(-50%)",
      fontFamily: "'Atkinson Hyperlegible', system-ui, sans-serif",
      fontSize: "12px",
      color: "#3d3833",
      background: "rgba(250, 247, 242, 0.95)",
      border: "1px solid rgba(90, 78, 65, 0.2)",
      borderRadius: "6px",
      padding: "8px 16px",
      zIndex: "2147483647",
      display: "flex",
      alignItems: "center",
      gap: "8px",
      boxShadow: "0 2px 8px rgba(90, 78, 65, 0.1)",
      transition: "opacity 0.3s ease",
      opacity: "0",
    });
    if (isPhone()) {
      Object.assign(bar.style, {
        top: "calc(12px + env(safe-area-inset-top))",
        bottom: "auto",
        left: "12px",
        right: "12px",
        transform: "none",
        borderRadius: "18px",
        border: `1px solid ${color}66`,
        padding: "8px 8px 8px 16px",
        fontSize: "15px",
        gap: "10px",
        boxShadow: "0 8px 24px rgba(61,56,51,0.14)",
      });
    }
    appendIsolated(bar);
    this.statusBarElement = bar;
    this.setStatus("following");
    requestAnimationFrame(() => {
      bar.style.opacity = "1";
    });
  }

  private setStatus(text: string): void {
    const bar = this.statusBarElement;
    if (!bar || !this.followState || text === this.statusText) return;
    this.statusText = text;
    const color = this.followState.targetColor;
    bar.textContent = "";
    if (isPhone()) {
      const label = document.createElement("span");
      label.style.flex = "1";
      label.style.fontWeight = "700";
      label.textContent = text;
      bar.append(
        colorDot(color, { width: "12px", height: "12px", flexShrink: "0" }),
        label,
        phoneButton("Stop", () => this.unfollow()),
      );
      return;
    }
    bar.append(
      colorDot(color),
      `${text} `,
      muted("esc to stop", { marginLeft: "4px" }),
    );
  }

  private removeFollowUI(endMessage?: string): void {
    if (this.vignetteElement) {
      this.vignetteElement.style.opacity = "0";
      const el = this.vignetteElement;
      setTimeout(() => el.remove(), 500);
      this.vignetteElement = null;
    }
    if (this.statusBarElement) {
      const el = this.statusBarElement;
      this.statusBarElement = null;
      this.statusText = null;
      if (endMessage) {
        el.textContent = "";
        el.append(muted(endMessage));
      }
      setTimeout(
        () => {
          el.style.opacity = "0";
          setTimeout(() => removeIsolated(el), 300);
        },
        endMessage ? END_MESSAGE_MS : 0,
      );
    }
  }

  // --- Scroll tether ---

  private startScrollTether(): void {
    // Where we last scrolled to. Scroll events arrive a frame late, so this is
    // how to tell our own scrolling from theirs.
    let tetheredScrollY: number | null = null;
    let lastTargetY: number | null = null;

    const onScroll = () => {
      if (window.scrollY === tetheredScrollY) return;
      // Follower scrolled manually — pause until followed cursor moves
      this.userOverrideUntil = Date.now() + 60000;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    this.tetherScrollOff = () =>
      window.removeEventListener("scroll", onScroll);

    const tick = () => {
      this.tetherRafId = requestAnimationFrame(tick);
      if (!this.followState) return;

      const presences = this.presence.getPresences();
      const target = presences.get(this.followState.targetPublicKey);
      if (!target?.cursor) return;

      // Presence cursors are relative to our viewport, so add our scroll to
      // get where they are on the page, which our own scrolling doesn't change.
      const targetClientY = target.cursor.y;
      const targetY = targetClientY + window.scrollY;

      // Update off-screen indicator for the followed cursor
      this.offscreenIndicator.update(
        this.followState.targetPublicKey,
        target.cursor.x,
        targetClientY,
        this.followState.targetColor,
      );

      // If the followed person's cursor moved vertically, re-engage tether
      if (lastTargetY !== null && Math.abs(targetY - lastTargetY) > 5) {
        this.userOverrideUntil = 0;
      }
      lastTargetY = targetY;

      if (Date.now() < this.userOverrideUntil) return;

      // Keep target cursor centered in viewport
      const desiredScroll = targetY - window.innerHeight / 2;
      const diff = desiredScroll - window.scrollY;

      if (Math.abs(diff) > 2) {
        window.scrollTo({
          top: window.scrollY + diff * 0.15,
          behavior: "instant",
        });
        tetheredScrollY = window.scrollY;
      }
    };

    this.tetherRafId = requestAnimationFrame(tick);
  }

  private stopScrollTether(): void {
    if (this.tetherRafId != null) {
      cancelAnimationFrame(this.tetherRafId);
      this.tetherRafId = null;
    }
    this.tetherScrollOff?.();
    this.tetherScrollOff = null;
  }

  // --- Navigation watching ---

  private watchTargetNavigation(): void {
    let lastNav: FollowDestination | null = null;
    let missingSince: number | null = null;

    const check = () => {
      if (!this.followState) return;
      const { targetPublicKey } = this.followState;
      const target = this.presence.getPresences().get(targetPublicKey) as
        | WikiPresenceView
        | undefined;
      const lobbyView = this.lobby.getPresences().get(targetPublicKey) as
        | WikiPresenceView
        | undefined;

      const destination = findFollowDestination({
        target,
        lobbyPage: lobbyView?.page,
        lastNav,
        herePaths: [location.href, this.arrivedVia],
      });
      if (target) {
        lastNav = target.navigatingTo ?? null;
      } else if (destination && destination.url === lobbyView?.page?.url) {
        // The lobby has caught up with them, so it decides from here on. If
        // they leave that page too, the link they clicked is out of date.
        lastNav = null;
      }

      if (destination) {
        this.showNavCountdown(destination);
      } else {
        this.removeNavToast();
      }

      if (target) {
        const mutual =
          target.following === this.presence.getMyIdentity().publicKey;
        if (mutual !== this.followState.mutualFollow) {
          this.followState.mutualFollow = mutual;
          this.onMutualFollow?.(mutual);
        }
        missingSince = null;
        this.setStatus(mutual ? "browsing together" : "following");
        return;
      }

      if (missingSince === null) {
        missingSince = Date.now();
        this.offscreenIndicator.remove(targetPublicKey);
      }
      this.setStatus(this.pendingNav ? "following" : "finding them...");
      if (this.pendingNav) return;
      const limit =
        lobbyView?.online === true ? FIND_ONLINE_TARGET_MS : FIND_TARGET_MS;
      if (Date.now() - missingSince > limit) this.unfollow("lost them");
    };

    this.stopNavWatch();
    this.navWatchInterval = setInterval(check, 150);
    // Timers slow down in background tabs, and a link click is only announced
    // for the moment before the person's page unloads.
    this.navWatchOff = this.presence.onPresenceChange("navigatingTo", check);
  }

  private stopNavWatch(): void {
    if (this.navWatchInterval) {
      clearInterval(this.navWatchInterval);
      this.navWatchInterval = null;
    }
    this.navWatchOff?.();
    this.navWatchOff = null;
  }

  // --- Nav countdown ---

  private navCountdownInterval: ReturnType<typeof setInterval> | null = null;

  private showNavCountdown(destination: FollowDestination): void {
    // They moved again before we left: keep counting, but go to the new page.
    if (this.pendingNav) {
      if (this.pendingNav.url === destination.url) return;
      this.pendingNav = destination;
      this.updateCountdownText?.();
      return;
    }
    this.pendingNav = destination;

    let remaining = 3;

    const toast = document.createElement("div");
    Object.assign(toast.style, {
      position: "fixed",
      bottom: "56px",
      left: "50%",
      transform: "translateX(-50%)",
      fontFamily: "'Atkinson Hyperlegible', system-ui, sans-serif",
      fontSize: "13px",
      color: "#3d3833",
      background: "rgba(250, 247, 242, 0.97)",
      border: `1px solid ${this.followState?.targetColor ?? "rgba(90,78,65,0.2)"}`,
      borderRadius: "6px",
      padding: "10px 18px",
      zIndex: "2147483647",
      boxShadow: "0 4px 16px rgba(90, 78, 65, 0.15)",
      transition: "opacity 0.3s ease",
      opacity: "0",
      whiteSpace: "nowrap",
    });

    const phone = isPhone();
    const stayButton = phone ? phoneButton("Stay here", () => this.unfollow()) : null;
    if (phone) {
      Object.assign(toast.style, {
        bottom: "calc(24px + env(safe-area-inset-bottom))",
        left: "16px",
        right: "16px",
        transform: "none",
        whiteSpace: "normal",
        fontSize: "15px",
        borderRadius: "18px",
        padding: "10px 10px 10px 16px",
        display: "flex",
        alignItems: "center",
        gap: "12px",
      });
    }

    const updateText = () => {
      const title = this.pendingNav?.title ?? "";
      const displayTitle = title.length > 40 ? title.slice(0, 40) + "..." : title;
      toast.textContent = "";
      const strong = document.createElement("strong");
      strong.textContent = displayTitle;
      if (stayButton) {
        const text = document.createElement("span");
        text.style.flex = "1";
        text.append("following to ", strong, ` ${remaining}...`);
        toast.append(text, stayButton);
        return;
      }
      toast.append("following to ", strong, ` ${remaining}...`);
      toast.append(document.createElement("br"));
      toast.append(muted("esc to cancel", { fontSize: "11px" }));
    };
    this.updateCountdownText = updateText;
    updateText();

    appendIsolated(toast);
    this.navToastElement = toast;
    requestAnimationFrame(() => { toast.style.opacity = "1"; });

    this.navCountdownInterval = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) {
        if (this.pendingNav) this.navigateToFollowed(this.pendingNav.url);
      } else {
        updateText();
      }
    }, 1000);
  }

  private navigateToFollowed(url: string): void {
    if (!this.followState) return;
    const targetKey = this.followState.targetPublicKey;
    const targetColor = this.followState.targetColor;
    this.removeNavToast();
    this.stopNavWatch();
    sessionStorage.setItem(
      FOLLOW_TARGET_KEY,
      JSON.stringify({ publicKey: targetKey, color: targetColor, url }),
    );
    window.location.href = url;
  }

  private removeNavToast(): void {
    if (this.navCountdownInterval) {
      clearInterval(this.navCountdownInterval);
      this.navCountdownInterval = null;
    }
    if (this.navToastElement) {
      removeIsolated(this.navToastElement);
      this.navToastElement = null;
    }
    this.pendingNav = null;
    this.updateCountdownText = null;
  }

  // --- "Being followed" detection ---

  private watchForFollowers(): void {
    const check = () => {
      const presences = this.presence.getPresences();
      const myKey = this.presence.getMyIdentity().publicKey;
      const followers = new Set<string>();

      presences.forEach((p, id) => {
        if ((p as WikiPresenceView).following === myKey && !p.isMe) {
          followers.add(id);
        }
      });

      // Detect changes
      const gained = [...followers].filter(id => !this.currentFollowers.has(id));
      const lost = [...this.currentFollowers].filter(id => !followers.has(id));

      if (gained.length > 0 || lost.length > 0) {
        // Remove off-screen indicators for followers who left
        for (const id of lost) {
          this.offscreenIndicator.remove(id);
        }
        this.currentFollowers = followers;
        this.updateFollowerBar(presences);
      }

      // Update off-screen indicators for current followers
      presences.forEach((p, id) => {
        if ((p as WikiPresenceView).following === myKey && !p.isMe && p.cursor) {
          const color = p.playerIdentity?.playerStyle?.colorPalette?.[0] ?? "#8a8279";
          this.offscreenIndicator.update(id, p.cursor.x, p.cursor.y, color);
        }
      });
    };

    const interval = setInterval(check, 500);
    this.cleanups.push(() => clearInterval(interval));
  }

  private updateFollowerBar(presences: Map<string, WikiPresenceView>): void {
    if (this.currentFollowers.size === 0) {
      this.followerBarElement?.remove();
      this.followerBarElement = null;
      return;
    }

    if (!this.followerBarElement) {
      this.followerBarElement = document.createElement("div");
      Object.assign(this.followerBarElement.style, {
        position: "fixed",
        top: "16px",
        left: "50%",
        transform: "translateX(-50%)",
        fontFamily: "'Atkinson Hyperlegible', system-ui, sans-serif",
        fontSize: "11px",
        color: "#8a8279",
        background: "rgba(250, 247, 242, 0.9)",
        border: "1px solid rgba(90, 78, 65, 0.15)",
        borderRadius: "4px",
        padding: "4px 10px",
        zIndex: "2147483645",
        display: "flex",
        alignItems: "center",
        gap: "6px",
        transition: "opacity 0.3s ease",
        opacity: "0",
      });
      document.body.appendChild(this.followerBarElement);
      requestAnimationFrame(() => {
        if (this.followerBarElement) this.followerBarElement.style.opacity = "1";
      });
    }

    this.followerBarElement.textContent = "";
    for (const id of this.currentFollowers) {
      const p = presences.get(id);
      const color = p?.playerIdentity?.playerStyle?.colorPalette?.[0] ?? "#8a8279";
      this.followerBarElement.append(colorDot(color, { width: "6px", height: "6px" }));
    }
    const count = this.currentFollowers.size;
    this.followerBarElement.append(
      muted(`${count} following you`, { fontSize: "11px" }),
    );
  }
}
