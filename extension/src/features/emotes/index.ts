// ABOUTME: Mounts the emote wheel into the page and wires keydown, broadcast, and rendering.
// ABOUTME: Runs only on cursor-enabled sites; returns a cleanup for the custom-site lifecycle.

import { createRoot } from "react-dom/client";
import { createElement } from "react";
import type { PresenceAPI } from "@playhtml/common";
import { injectShadow, removeReactUI } from "../../entrypoints/content/inject-ui";
import { EMOTES_CSS } from "./emotes.styles";
import { CURSOR_GESTURE_CSS } from "./cursor-gestures.styles";
import { EmoteWheel } from "./EmoteWheel";
import { EmoteBroadcaster } from "./EmoteBroadcaster";
import { EmoteGhostRenderer } from "./EmoteGhostRenderer";
import { playInteraction } from "./InteractionRenderer";
import { ReactHint } from "./ReactHint";
import { ACTIVE_EMOTES, getEmote, type EmoteDef } from "./emotes";
import { matchesEmoteShortcut, type EmoteShortcut } from "./emoteShortcut";
import { FIRE_EMOTE_EVENT, type FireEmoteDetail } from "../peerEvents";
import { isTypingEvent } from "../extensionPageUi";
import {
  nearestPeer,
  detectMutualHighFive,
  DEFAULT_TARGET_RADIUS_PX,
  HIGHFIVE_WINDOW_MS,
} from "./interactions";

const FONT_URL =
  "https://fonts.googleapis.com/css2?family=Martian+Mono:wght@400;600&display=swap";

const CURSOR_GESTURE_STYLE_ID = "wwo-emote-cursor-styles";
const DEFAULT_SELF_COLOR = "#4a9a8a";

interface EmoteCursorClient {
  getCursorPresences(): Map<
    string,
    {
      cursor: { x: number; y: number } | null;
      playerIdentity?: { playerStyle?: { colorPalette?: string[] } };
    }
  >;
  // Animates a peer's real cursor node in place (adds the gesture class to their
  // live cursor svg). Returns false if that peer has no rendered cursor node.
  triggerCursorAnimation(
    stableId: string,
    animationClass: string,
    durationMs?: number,
  ): boolean;
  // Hide/show a peer's real cursor node (by pid). Used during interactions so
  // we don't see both the real cursor and the animating ghost (double cursor).
  // No-op when that pid has no rendered cursor node (self, or an idle peer).
  hideCursor(connectionId: string): void;
  showCursor(connectionId: string): void;
}

export interface EmoteInitOptions {
  emotes?: EmoteDef[];
  shortcut?: EmoteShortcut;
  showProximityHint?: boolean;
}

function injectCursorGestureStyles(): void {
  if (document.getElementById(CURSOR_GESTURE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = CURSOR_GESTURE_STYLE_ID;
  style.textContent = CURSOR_GESTURE_CSS;
  document.head.appendChild(style);
}

function removeCursorGestureStyles(): void {
  document.getElementById(CURSOR_GESTURE_STYLE_ID)?.remove();
}

function keyToIndex(key: string): number | null {
  if (key === "0") return 9;
  const n = Number(key);
  return n >= 1 && n <= 9 ? n - 1 : null;
}

export function initEmotes(
  deps: {
    presence: PresenceAPI;
    cursorClient: EmoteCursorClient;
  },
  options: EmoteInitOptions = {},
): () => void {
  injectCursorGestureStyles();

  const emotes = options.emotes ?? ACTIVE_EMOTES;
  const shortcut = options.shortcut ?? "modifier-e";
  // The hint names a keyboard shortcut. On a touch screen, tapping someone's
  // cursor opens the emotes instead (see PeerTapMenu).
  const showProximityHint =
    options.showProximityHint ??
    !window.matchMedia?.("(pointer: coarse)").matches;

  const { host, shadow } = injectShadow({
    hostStyle: "position:fixed;inset:0;pointer-events:none;z-index:2147483645;",
    css: EMOTES_CSS,
    fontUrl: FONT_URL,
  });

  const reactContainer = document.createElement("div");
  reactContainer.style.pointerEvents = "auto";
  shadow.appendChild(reactContainer);
  const root = createRoot(reactContainer);

  let lastCursor = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const trackCursor = (e: PointerEvent) => {
    lastCursor = { x: e.clientX, y: e.clientY };
  };
  window.addEventListener("pointermove", trackCursor);

  const selfColor = () => {
    const myPid = deps.presence.getMyIdentity().publicKey;
    const mine = deps.cursorClient.getCursorPresences().get(myPid);
    return (
      mine?.playerIdentity?.playerStyle?.colorPalette?.[0] ?? DEFAULT_SELF_COLOR
    );
  };
  const peerColor = (pid: string) => {
    const peer = deps.cursorClient.getCursorPresences().get(pid);
    return (
      peer?.playerIdentity?.playerStyle?.colorPalette?.[0] ?? DEFAULT_SELF_COLOR
    );
  };
  const renderer = new EmoteGhostRenderer(() => lastCursor, selfColor);

  const isMac = navigator.platform.toUpperCase().includes("MAC");

  // Teach the shortcut once per session, the first time another cursor comes
  // within the interaction range. Mirrors spencers-website's "press E" hint.
  const reactHint = showProximityHint ? new ReactHint(shadow, isMac) : null;
  let hintShownThisSession = false;
  let proximityInterval: ReturnType<typeof setInterval> | null = showProximityHint
    ? setInterval(() => {
        if (hintShownThisSession) return;
        const myPid = deps.presence.getMyIdentity().publicKey;
        let nearby = false;
        deps.cursorClient.getCursorPresences().forEach((v, pid) => {
          if (pid === myPid || !v.cursor) return;
          const dx = v.cursor.x - lastCursor.x;
          const dy = v.cursor.y - lastCursor.y;
          if (Math.sqrt(dx * dx + dy * dy) < DEFAULT_TARGET_RADIUS_PX)
            nearby = true;
        });
        if (nearby) {
          hintShownThisSession = true;
          reactHint?.showAt(lastCursor);
          if (proximityInterval !== null) {
            clearInterval(proximityInterval);
            proximityInterval = null;
          }
        }
      }, 500)
    : null;

  const broadcaster = new EmoteBroadcaster(deps.presence, (pid, e, isMe) => {
    const def = getEmote(e.emoteId);
    if (!def) return;

    if (def.kind === "interact") {
      const myPid = deps.presence.getMyIdentity().publicKey;
      const amITarget = e.targetPid === myPid;
      const senderPos = isMe
        ? lastCursor
        : deps.cursorClient.getCursorPresences().get(pid)?.cursor;
      const targetPos = e.targetPid
        ? amITarget
          ? lastCursor
          : deps.cursorClient.getCursorPresences().get(e.targetPid)?.cursor
        : null;

      if (senderPos && targetPos) {
        const mutual =
          e.emoteId === "highfive" &&
          detectMutualHighFive(
            e.ts,
            broadcaster.peerHighFiveTs(pid),
            HIGHFIVE_WINDOW_MS,
          );
        // Hide the real cursor nodes of both participants while their ghosts
        // animate, so we don't see the real cursor + the ghost (double cursor).
        // No-op for self / idle peers (no node). Restore after the animation.
        const involved = [pid, e.targetPid].filter((p): p is string => !!p);
        involved.forEach((p) => deps.cursorClient.hideCursor(p));
        playInteraction(
          e.emoteId,
          {
            senderPos,
            senderColor: isMe ? selfColor() : peerColor(pid),
            targetPos,
            targetColor: amITarget ? selfColor() : peerColor(e.targetPid!),
            mutual,
          },
          def.durationMs,
        );
        setTimeout(() => {
          involved.forEach((p) => deps.cursorClient.showCursor(p));
        }, def.durationMs);
        return;
      }
      // No target was in range at fire time (or their position is unknown) —
      // fall through to the solo path so the emote still does something.
    }

    if (isMe) {
      // We have no cursor DOM node of our own (playhtml renders ours as the OS
      // cursor), so animate a ghost copy and hide the OS cursor while it plays.
      renderer.play(e.emoteId);
    } else {
      // Animate the peer's single real cursor node in place — no second cursor.
      deps.cursorClient.triggerCursorAnimation(
        pid,
        `cursor-gesture-${e.emoteId}`,
        def.durationMs,
      );
    }
  });

  const wheel = { open: false, x: 0, y: 0 };

  function render() {
    root.render(
      wheel.open
        ? createElement(EmoteWheel, {
            x: wheel.x,
            y: wheel.y,
            emotes,
            onSelect: (emoteId: string) => {
              closeWheel();
              fire(emoteId);
            },
            onClose: closeWheel,
          })
        : null,
    );
  }

  function openWheel() {
    wheel.open = true;
    wheel.x = lastCursor.x;
    wheel.y = lastCursor.y;
    render();
  }

  function closeWheel() {
    if (!wheel.open) return;
    wheel.open = false;
    render();
  }

  function fire(emoteId: string) {
    if (!emotes.some((emote) => emote.id === emoteId)) return;
    const def = getEmote(emoteId);
    if (!def) return;
    let targetPid: string | undefined;
    if (def.kind === "interact") {
      const myPid = deps.presence.getMyIdentity().publicKey;
      const peers = new Map(
        Array.from(deps.cursorClient.getCursorPresences())
          // Exclude ourselves — otherwise we're the nearest "peer" (distance ~0)
          // and the interaction targets our own cursor instead of someone else's.
          .filter(([pid]) => pid !== myPid)
          .map(([pid, v]) => [pid, v.cursor]),
      );
      targetPid =
        nearestPeer(lastCursor, peers, DEFAULT_TARGET_RADIUS_PX) ?? undefined;
    }
    broadcaster.emote(emoteId, targetPid);
  }

  function onKeyDown(e: KeyboardEvent) {
    // Already used, e.g. a number key picking an item in the open satchel.
    if (e.defaultPrevented) return;
    if (matchesEmoteShortcut(e, shortcut, isMac, isTypingEvent(e))) {
      e.preventDefault();
      wheel.open ? closeWheel() : openWheel();
      return;
    }
    if (e.key === "Escape" && wheel.open) {
      closeWheel();
      return;
    }
    // Bare number keys fire directly (no modifier), matching the site.
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !isTypingEvent(e)
    ) {
      const idx = keyToIndex(e.key);
      if (idx !== null && idx < emotes.length) {
        closeWheel();
        fire(emotes[idx].id);
      }
    }
  }
  window.addEventListener("keydown", onKeyDown);

  // The phone tap menu fires emotes from where the finger touched.
  function onFireEmote(e: Event) {
    const detail = (e as CustomEvent<FireEmoteDetail>).detail;
    if (!detail) return;
    lastCursor = { x: detail.x, y: detail.y };
    fire(detail.emoteId);
  }
  window.addEventListener(FIRE_EMOTE_EVENT, onFireEmote);

  render();

  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener(FIRE_EMOTE_EVENT, onFireEmote);
    window.removeEventListener("pointermove", trackCursor);
    if (proximityInterval !== null) clearInterval(proximityInterval);
    reactHint?.destroy();
    broadcaster.destroy();
    renderer.destroy();
    removeReactUI(root, host);
    removeCursorGestureStyles();
  };
}
