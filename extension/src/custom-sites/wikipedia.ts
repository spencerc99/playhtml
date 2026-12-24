// ABOUTME: Wikipedia-specific collaborative browsing features.
// ABOUTME: Link glow visualization, cursor following, and navigation broadcast for article links.

import type { PresenceView } from "@playhtml/common";
import type { CustomSiteDeps } from "./index";
import { watchArrivals } from "../features/arrival";
import { FollowManager } from "../features/FollowManager";
import { isSameArticle } from "../features/followDestination";
import {
  isTypingEvent,
  registerExtensionShadowRoot,
} from "../features/extensionPageUi";

const LOBBY_HEARTBEAT_MS = 60_000;
// How long a link click stays announced if the page never goes away, such as
// when the navigation is stopped.
const NAVIGATING_TO_MS = 10_000;

export interface WikiPresenceFields {
  navigatingTo?: { url: string; title: string } | null;
  following?: string | null;
  focused?: boolean;
  online?: true | null;
  page?: {
    url: string;
    title: string;
    color: string;
    pid?: string;
    lastSeenAt?: number;
    visible?: boolean;
  } | null;
}

export type WikiPresenceView = PresenceView & WikiPresenceFields;

const CHAT_PANEL_CSS = `
:host { all: initial; }
.chat-panel {
  width: 240px;
  max-height: 280px;
  background: #faf7f2;
  border: 1px solid rgba(90, 78, 65, 0.2);
  border-radius: 6px;
  box-shadow: 2px 4px 14px rgba(0,0,0,0.1);
  overflow: hidden;
  font-family: "Atkinson Hyperlegible", system-ui, sans-serif;
  font-size: 12px;
  color: #3d3833;
  display: flex;
  flex-direction: column;
  position: relative;
}
.chat-panel::after {
  content: "";
  position: absolute;
  right: 16px;
  bottom: -6px;
  width: 10px; height: 10px;
  background: #faf7f2;
  border-right: 1px solid rgba(90, 78, 65, 0.2);
  border-bottom: 1px solid rgba(90, 78, 65, 0.2);
  transform: rotate(45deg);
}
.chat-titlebar {
  background: rgba(196, 114, 78, 0.08);
  border-bottom: 1px solid rgba(90, 78, 65, 0.1);
  padding: 5px 8px;
  font-size: 11px;
  display: flex; justify-content: space-between; align-items: center;
}
.chat-title-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
.chat-close {
  background: none; border: none; cursor: pointer;
  color: #8a8279; font-size: 16px; line-height: 1; padding: 0 4px;
  font-weight: 700;
}
.chat-close:hover { color: #3d3833; }
.chat-name-strip {
  padding: 3px 8px;
  border-bottom: 1px solid rgba(90, 78, 65, 0.06);
  font-size: 11px;
  color: #8a8279;
  display: flex; align-items: center; gap: 5px;
}
.chat-name-strip .you-label strong { color: #3d3833; font-weight: 600; }
.chat-name-strip .chat-handle-link {
  color: #3d3833;
  font-weight: 600;
  text-decoration: underline;
  text-decoration-color: rgba(91, 141, 184, 0.5);
  text-underline-offset: 2px;
}
.chat-name-strip .chat-handle-link:hover {
  text-decoration-color: #5b8db8;
  color: #5b8db8;
}
.chat-name-strip .chat-name-actions {
  margin-left: auto;
  display: inline-flex; align-items: center; gap: 8px;
  flex: 0 0 auto;
}
.chat-name-strip .chat-be-page {
  background: none; border: none; cursor: pointer; padding: 0;
  color: #8a8279; display: inline-flex; align-items: center;
  transition: color 120ms ease;
}
.chat-name-strip .chat-be-page:hover { color: #5b8db8; }
.chat-name-strip .chat-reroll-dice {
  background: none; border: none; cursor: pointer; padding: 0;
  color: #8a8279; display: inline-flex; align-items: center;
  transition: color 120ms ease;
}
.chat-name-strip .chat-reroll-dice:hover { color: #5b8db8; }
.you-dot { width: 7px; height: 7px; border-radius: 50%; display: inline-block; flex: 0 0 auto; }
.chat-body {
  padding: 6px 8px;
  flex: 1 1 auto;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.45;
  min-height: 60px;
  max-height: 180px;
}
.chat-msg { margin-bottom: 3px; word-wrap: break-word; }
.chat-msg-dot { display: inline-block; width: 6px; height: 6px; border-radius: 50%; vertical-align: middle; margin-right: 4px; }
.chat-msg-who { color: #5a4e41; font-weight: 600; }
a.chat-msg-who {
  text-decoration: underline;
  text-decoration-color: rgba(90, 78, 65, 0.3);
  text-underline-offset: 2px;
  cursor: pointer;
}
a.chat-msg-who:hover { color: #5b8db8; text-decoration-color: #5b8db8; }
.chat-msg-body { color: #3d3833; }

/* Wikipedia hovercard for article-name links */
.wiki-link-wrap { position: relative; }
.wiki-hovercard {
  position: fixed;
  z-index: 2147483646;
  width: 240px;
  max-height: 220px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: #faf7f2;
  border: 1px solid rgba(90, 78, 65, 0.25);
  border-radius: 5px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.15);
  font-family: "Atkinson Hyperlegible", system-ui, sans-serif;
  color: #3d3833;
  pointer-events: none;
}
.wiki-hovercard__thumb {
  width: 100%;
  height: 96px;
  object-fit: cover;
  display: block;
  border-bottom: 1px solid rgba(90, 78, 65, 0.12);
}
.wiki-hovercard__text { padding: 7px 9px 9px; display: flex; flex-direction: column; gap: 2px; }
.wiki-hovercard__title {
  font-family: "Lora", "Atkinson Hyperlegible", serif;
  font-weight: 700;
  font-size: 12.5px;
}
.wiki-hovercard__desc {
  font-size: 10px;
  color: #8a8279;
  font-style: italic;
}
.wiki-hovercard__extract {
  font-size: 11px;
  line-height: 1.4;
  color: #3d3833;
  margin-top: 2px;
  display: -webkit-box;
  -webkit-line-clamp: 4;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.chat-error {
  padding: 3px 8px;
  background: rgba(196, 114, 78, 0.08);
  color: #c4724e;
  font-size: 11px;
  border-top: 1px solid rgba(196, 114, 78, 0.2);
}
.chat-input-row {
  border-top: 1px solid rgba(90, 78, 65, 0.1);
  padding: 4px 8px;
  background: #f5f0e8;
  display: flex; align-items: center; gap: 5px;
}
.chat-input-row.has-error { background: rgba(196, 114, 78, 0.05); }
.chat-input {
  flex: 1 1 auto;
  border: none; background: transparent; outline: none;
  font-family: inherit; font-size: 12px; color: #3d3833;
  resize: none;
  min-height: 18px;
  max-height: 60px;
  line-height: 1.4;
}
.chat-input::placeholder { color: #b8b0a6; }
.chat-counter { font-size: 10px; color: #b8b0a6; }
`;

// Human-readable label for the current Wikipedia page, used as the chat
// room title. Handles articles, main page, and namespace pages like
// Special:RecentChanges or Talk:Octopus.
export function wikipediaPageLabel(): string {
  const path = location.pathname;
  // Main page: en.wikipedia.org/, /wiki/Main_Page, /wiki/, /wiki/Wikipedia:Main_Page
  if (
    path === "/" ||
    path === "/wiki/" ||
    /\/wiki\/(Main_Page|Wikipedia:Main_Page)$/.test(path)
  ) {
    return "Wikipedia home";
  }
  const match = path.match(/\/wiki\/(.+)$/);
  if (match) {
    const raw = decodeURIComponent(match[1]).replace(/_/g, " ");
    // Namespace pages like "Special:RecentChanges" or "Talk:Octopus" — keep the prefix
    return raw;
  }
  // Fallback to <title> with trailing " - Wikipedia" stripped
  const title = document.title.replace(/ - Wikipedia$/, "").trim();
  return title.length > 0 ? title : "Wikipedia";
}

// The current page's article title, but only when it's a real article (so it
// can be offered as a "be this page" handle). null on the main page, namespace
// pages (Special:/Talk:/etc.), and anything that isn't an article.
export function currentWikipediaArticleName(): string | null {
  const path = location.pathname;
  // The main page is a "/wiki/" URL with no namespace colon, so isWikiArticleUrl
  // treats it as an article — exclude it explicitly (matches wikipediaPageLabel).
  if (
    path === "/" ||
    path === "/wiki/" ||
    /\/wiki\/(Main_Page|Wikipedia:Main_Page)$/.test(path)
  ) {
    return null;
  }
  if (!isWikiArticleUrl(location.href)) return null;
  const match = path.match(/\/wiki\/(.+)$/);
  if (!match) return null;
  return decodeURIComponent(match[1]).replace(/_/g, " ");
}

// Matches /wiki/ArticleName but not /wiki/Special: /wiki/Talk: etc. Wikipedia
// never puts a space after a namespace, so "Alien:_Covenant" is an article.
// Only this Wikipedia: these links come from other people and get opened.
export function isWikiArticleUrl(url: string): boolean {
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.origin !== location.origin) return false;
    return (
      /\/wiki\//.test(parsed.pathname) &&
      !/\/wiki\/[A-Za-z_]+:(?!_)/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function isWikipediaPortalArticleUrl(url: string): boolean {
  try {
    const parsed = new URL(url, location.origin);
    if (parsed.hash.startsWith("#/media/")) return false;
  } catch {
    return false;
  }
  return isWikiArticleUrl(url);
}

/**
 * Modified and non-primary clicks open links in new tabs or windows, so they
 * are left to the browser rather than delayed for followers.
 */
export function isPlainPrimaryClick(
  event: Pick<
    MouseEvent,
    "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
  >,
): boolean {
  return (
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

interface ChatEcho {
  pid: string;
  text: string;
  name: string;
  view: unknown;
}

/**
 * Returns a filter over chat presence batches that yields each message id
 * once, like ChatManager: what someone already holds when they first appear is
 * only recorded, and later batches skip messages already echoed.
 */
export function createChatEchoTracker(
  isLive: (pid: string, sentAt: number) => boolean,
): (
  presences: Map<string, unknown>,
) => ChatEcho[] {
  const echoedIds = new Set<string>();
  return (presences) => {
    const echoes: ChatEcho[] = [];
    presences.forEach((view, pid) => {
      const raw = (view as Record<string, unknown> | null)?.chat;
      if (!raw || typeof raw !== "object") return;
      const message = raw as Record<string, unknown>;
      if (
        typeof message.text !== "string" ||
        typeof message.id !== "string" ||
        typeof message.ts !== "number"
      ) {
        return;
      }
      if (echoedIds.has(message.id)) return;
      echoedIds.add(message.id);
      if (!isLive(pid, message.ts)) return;
      const name =
        typeof message.name === "string" ? message.name : "Anonymous";
      echoes.push({ pid, text: message.text, name, view });
    });
    return echoes;
  };
}

export async function initWikipedia(deps: CustomSiteDeps): Promise<() => void> {
  const cleanups: (() => void)[] = [];

  // Read when used, so a color changed in Settings applies to open pages.
  const playerColor = () =>
    deps.presence.getMyIdentity().playerStyle.colorPalette[0] ??
    deps.playerColor;

  // Link glow shows clicks from the page's saved data, so it waits for that.
  // Everything after it works without, even when the data never loads.
  const { LinkGlowManager } = await import("../features/LinkGlowManager");
  const glowManager = new LinkGlowManager(playerColor, deps.createPageData);
  let left = false;
  deps.savedData.then(
    () => {
      if (!left) glowManager.init();
    },
    () => {},
  );
  cleanups.push(() => {
    left = true;
    glowManager.destroy();
  });

  // Domain-wide lobby for cross-page awareness
  let lobbyPresence = deps.presence; // fallback to page presence if lobby unavailable
  if (typeof deps.createPresenceRoom === "function") {
    const lobby = deps.createPresenceRoom("lobby");
    const publishLobbyPage = () => {
      lobby.presence.setMyPresence("online", true);
      if (
        document.visibilityState !== "visible" ||
        !isWikipediaPortalArticleUrl(location.href)
      ) {
        lobby.presence.setMyPresence("page", null);
        return;
      }
      lobby.presence.setMyPresence("page", {
        url: location.href,
        title: document.title.replace(/ - Wikipedia$/, ""),
        color: deps.playerColor,
        pid: lobby.presence.getMyIdentity().publicKey,
        visible: true,
        lastSeenAt: Date.now(),
      });
    };
    const clearLobbyPresence = () => {
      lobby.presence.setMyPresence("page", null);
      lobby.presence.setMyPresence("online", null);
    };
    publishLobbyPage();
    // Re-stamps the page well inside the pill's LOBBY_PAGE_TTL_MS. Hidden tabs
    // skip it so they stop keeping the lobby room awake; becoming visible
    // publishes again through the visibilitychange listener.
    const lobbyHeartbeat = window.setInterval(() => {
      if (document.visibilityState === "visible") publishLobbyPage();
    }, LOBBY_HEARTBEAT_MS);
    window.addEventListener("focus", publishLobbyPage);
    window.addEventListener("pagehide", clearLobbyPresence);
    document.addEventListener("visibilitychange", publishLobbyPage);
    // A redirect settled on its real address.
    document.addEventListener("playhtml:navigated", publishLobbyPage);
    lobbyPresence = lobby.presence;
    cleanups.push(() => {
      window.clearInterval(lobbyHeartbeat);
      window.removeEventListener("focus", publishLobbyPage);
      window.removeEventListener("pagehide", clearLobbyPresence);
      document.removeEventListener("visibilitychange", publishLobbyPage);
      document.removeEventListener("playhtml:navigated", publishLobbyPage);
      clearLobbyPresence();
      lobby.destroy();
    });
  }

  // Follow manager
  const followManager = new FollowManager(deps.presence, lobbyPresence);
  followManager.init();
  cleanups.push(() => followManager.destroy());

  // === Tab-focus dimming for remote cursors ===
  // Broadcast our own focused state so peers can dim our cursor when our tab
  // isn't active. Receive peers' focused state and feed it to a getCursorStyle
  // closure that dims unfocused cursors.
  const unfocusedPeers = new Set<string>();

  // Someone with two tabs here is one person to everyone else, and their tabs'
  // `focused` values overwrite each other. `active` exists only on the tab in
  // use, so it always wins over a background tab's `focused: false`.
  function broadcastFocused() {
    const focused =
      document.hasFocus() && document.visibilityState === "visible";
    deps.presence.setMyPresence("focused", focused);
    deps.presence.setMyPresence("active", focused ? true : null);
  }

  if (deps.cursorClient) {
    const cursorClient = deps.cursorClient;
    cursorClient.configure({
      getCursorStyle: (presence: any) => {
        const pid = presence?.playerIdentity?.publicKey;
        if (pid && unfocusedPeers.has(pid)) {
          return { opacity: "0.3", filter: "grayscale(0.7)" };
        }
        return {};
      },
    });

    const updateUnfocusedPeers = (presences: Map<string, PresenceView>) => {
      const myPid = deps.presence.getMyIdentity().publicKey;
      unfocusedPeers.clear();
      presences.forEach((view, pid) => {
        if (pid === myPid) return;
        const { focused, active } = view as Record<string, unknown>;
        // Treat missing/undefined as focused (be lenient — peer may not broadcast)
        if (focused === false && active !== true) unfocusedPeers.add(pid);
      });
      // Re-apply styles so peers that came back into focus get their dim cleared
      // and peers that just blurred get dimmed.
      cursorClient.refreshCursorStyles?.();
    };
    cleanups.push(
      deps.presence.onPresenceChange("focused", updateUnfocusedPeers),
      deps.presence.onPresenceChange("active", updateUnfocusedPeers),
    );

    broadcastFocused();
    window.addEventListener("focus", broadcastFocused);
    window.addEventListener("blur", broadcastFocused);
    document.addEventListener("visibilitychange", broadcastFocused);
    document.addEventListener("playhtml:navigated", broadcastFocused);
    cleanups.push(() => {
      window.removeEventListener("focus", broadcastFocused);
      window.removeEventListener("blur", broadcastFocused);
      document.removeEventListener("visibilitychange", broadcastFocused);
      document.removeEventListener("playhtml:navigated", broadcastFocused);
    });
  }

  const { WikipediaLiveSelections } =
    await import("../features/WikipediaLiveSelections");
  const liveSelections = new WikipediaLiveSelections(
    deps.presence,
    playerColor,
  );
  liveSelections.init();
  cleanups.push(() => liveSelections.destroy());

  // === Chat: per-article live chat (manager first, pill wired to it) ===
  const { ChatManager } = await import("../features/ChatManager");
  const { ChatEchoRenderer } = await import("../features/chat-echo-renderer");
  const { injectShadowReact } =
    await import("../entrypoints/content/inject-ui");
  const { ChatPanel } = await import("../components/ChatPanel");

  const articleTitle = wikipediaPageLabel();
  const chatManager = new ChatManager(
    deps.presence,
    articleTitle,
    currentWikipediaArticleName(),
  );
  void chatManager.init();

  // Ambient presence count + jump-to-someone + chat toggle
  const { PresenceCountPill } = await import("../features/PresenceCountPill");
  const presencePill = new PresenceCountPill(deps.presence, lobbyPresence, () =>
    chatManager.toggle(),
  );
  presencePill.init();
  cleanups.push(() => presencePill.destroy());

  // Mount the chat panel only while open; tear down when closed.
  let panelUI: { render: (props: any) => void; destroy: () => void } | null =
    null;
  // Unsent text, kept here because closing the panel unmounts it.
  let chatDraft = "";

  function buildPanelProps() {
    const s = chatManager.getState();
    return {
      messages: s.messages,
      handle: s.handle,
      myColor: s.myColor,
      articleTitle: s.articleTitle,
      currentArticleName: s.currentArticleName,
      sendError: s.sendError,
      focusNonce: s.focusNonce,
      initialDraft: chatDraft,
      onDraftChange: (text: string) => {
        chatDraft = text;
      },
      onSend: (text: string) => chatManager.send(text),
      onClose: () => {
        chatManager.close();
      },
      onReroll: () => {
        void chatManager.reroll();
      },
      onUsePage: () => {
        void chatManager.useCurrentPage();
      },
      onClearError: () => {
        chatManager.clearError();
      },
    };
  }

  function syncPanel() {
    const state = chatManager.getState();
    if (state.isOpen && !panelUI) {
      const ui = injectShadowReact(ChatPanel as any, buildPanelProps(), {
        hostId: "wewere-chat-panel-host",
        hostStyle: "position:fixed;bottom:48px;right:16px;z-index:2147483639;",
        css: CHAT_PANEL_CSS,
      });
      // Page shortcuts (follow, emotes) must see typing in the closed root.
      const unregisterShadow = registerExtensionShadowRoot(
        ui.host,
        ui.container.getRootNode() as ShadowRoot,
      );
      panelUI = {
        render: ui.render,
        destroy: () => {
          unregisterShadow();
          ui.destroy();
        },
      };
    } else if (state.isOpen && panelUI) {
      panelUI.render(buildPanelProps());
    } else if (!state.isOpen && panelUI) {
      panelUI.destroy();
      panelUI = null;
    }
  }

  const unsubChat = chatManager.subscribe(() => {
    const state = chatManager.getState();
    presencePill.setChatOpen(state.isOpen);
    presencePill.setChatUnread(state.unread);
    syncPanel();
  });
  cleanups.push(unsubChat);
  cleanups.push(() => {
    panelUI?.destroy();
    panelUI = null;
    chatManager.destroy();
  });

  // "/" opens the chat (or focuses its input if already open) — never closes
  // it. Closing is Esc or the minimize button. Ignored while typing anywhere,
  // including our own chat input and bottle notes, where "/" is just a slash.
  function onSlashKey(e: KeyboardEvent) {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (isTypingEvent(e)) return;
    e.preventDefault();
    chatManager.openOrFocus();
  }
  document.addEventListener("keydown", onSlashKey);
  cleanups.push(() => document.removeEventListener("keydown", onSlashKey));

  // Cursor-anchored echo bubble for each message
  if (deps.cursorClient) {
    // The corner is where the open chat panel sits, which already has the message.
    const echoRenderer = new ChatEchoRenderer(
      deps.cursorClient,
      (pid) =>
        !chatManager.getState().isOpen &&
        pid !== deps.presence.getMyIdentity().publicKey,
    );
    const arrivals = watchArrivals(deps.presence);
    const takeNewEchoes = createChatEchoTracker(arrivals.isLive);
    const unsubEcho = deps.presence.onPresenceChange("chat", (presences) => {
      for (const { pid, text, name, view } of takeNewEchoes(presences)) {
        const color =
          (view as any).playerIdentity?.playerStyle?.colorPalette?.[0] ??
          "#c4724e";
        echoRenderer.setEcho(pid, text, color, name);
      }
    });
    cleanups.push(unsubEcho);
    cleanups.push(arrivals.stop);
    cleanups.push(() => echoRenderer.destroy());
  }

  // Broadcast navigatingTo on Wikipedia article link clicks.
  // Only delay navigation when someone is following — solo users get instant clicks.
  const onClick = (e: MouseEvent) => {
    if (!isPlainPrimaryClick(e)) return;
    const link = (e.target as HTMLElement).closest(
      "a[href]",
    ) as HTMLAnchorElement | null;
    if (!link || !link.href || link.target === "_blank") return;

    try {
      const url = new URL(link.href);
      if (url.origin !== location.origin) return;
      if (!isWikiArticleUrl(url.href)) return;
      // Section links stay on this page, so there is nowhere to follow to.
      if (isSameArticle(url.href, location.href)) return;

      if (followManager.hasFollowers()) {
        // Delay navigation so followers see the navigatingTo awareness update
        e.preventDefault();
        deps.presence.setMyPresence("navigatingTo", {
          url: url.href,
          title: link.textContent?.trim().slice(0, 100) ?? url.pathname,
        });
        setTimeout(() => {
          window.location.href = url.href;
        }, 200);
        setTimeout(() => {
          deps.presence.setMyPresence("navigatingTo", null);
        }, NAVIGATING_TO_MS);
      }
    } catch {
      /* ignore invalid URLs */
    }
  };
  document.addEventListener("click", onClick, { capture: true });
  cleanups.push(() =>
    document.removeEventListener("click", onClick, { capture: true }),
  );

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
