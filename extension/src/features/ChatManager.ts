// ABOUTME: Orchestrator for Wikipedia article chat — state store, presence wiring, send/throttle.
// ABOUTME: React panel and echo renderer are mounted separately in wikipedia.ts using this manager.

import type { PresenceAPI, PresenceView } from "@playhtml/common";
import { containsProfanity } from "@movement/profanity";
import { createArrivalCheck } from "./arrival";
import { getOrCreateHandle, onHandleChange, rerollHandle, setHandle } from "./chat-handle";

const CHAT_CHANNEL = "chat";
const MAX_MESSAGE_LENGTH = 400;
const SEND_THROTTLE_MS = 500;
const RING_BUFFER_SIZE = 50;
// Room for the earlier messages inside the 4096-byte cap on a presence value.
const MAX_BROADCAST_BYTES = 3_800;
// How long a message stays in presence for people who lost the connection.
// Left there, it would reach people who arrived long after it as a new one
// whenever the sender's tab wakes up or reconnects.
const BROADCAST_TTL_MS = 120_000;

export type ChatMessageBroadcast = {
  id: string;
  text: string;
  ts: number;
  name: string;
};

/**
 * What the chat channel holds: the sender's latest message, plus the ones just
 * before it, oldest first. Presence keeps only the last value, so someone who
 * was disconnected for a moment gets the messages they missed from `earlier`.
 */
type ChatBroadcast = ChatMessageBroadcast & { earlier?: ChatMessageBroadcast[] };

export type ChatMessageView = ChatMessageBroadcast & {
  pid: string;
  color: string;
  isMe: boolean;
};

export type ChatManagerState = {
  messages: ChatMessageView[];
  handle: string;
  articleTitle: string;
  // The current page's article title when it's a real article (so the user can
  // adopt it as their handle via "be this page"); null on non-article pages.
  currentArticleName: string | null;
  isOpen: boolean;
  unread: boolean;
  sendError: string | null;
  myColor: string;
  // Increments whenever the input should be (re)focused — e.g. pressing "/"
  // while the panel is already open but the input isn't focused. The panel
  // watches this and focuses its textarea on change.
  focusNonce: number;
};

type Listener = () => void;

function isChatMessage(v: unknown): v is ChatMessageBroadcast {
  if (!v || typeof v !== "object") return false;
  const m = v as Record<string, unknown>;
  return (
    typeof m.id === "string" &&
    typeof m.text === "string" &&
    typeof m.ts === "number" &&
    typeof m.name === "string"
  );
}

/** Every message a presence value carries, oldest first. */
function messagesIn(v: unknown): ChatMessageBroadcast[] {
  if (!isChatMessage(v)) return [];
  const { earlier, ...latest } = v as ChatBroadcast;
  return [...(Array.isArray(earlier) ? earlier.filter(isChatMessage) : []), latest];
}

function byteLength(v: unknown): number {
  return new TextEncoder().encode(JSON.stringify(v)).byteLength;
}

export class ChatManager {
  private state: ChatManagerState;
  private listeners = new Set<Listener>();
  private unsubPresence: (() => void) | null = null;
  private unsubHandle: (() => void) | null = null;
  private lastPublishAt = 0;
  private publishTimer: ReturnType<typeof setTimeout> | null = null;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  // My messages carried by the next broadcast, oldest first.
  private sent: ChatMessageBroadcast[] = [];
  private seenIds = new Set<string>();
  // onPresenceChange replays the current snapshot on subscribe. We intentionally
  // do NOT seed the panel from it: presence holds only each peer's latest
  // message, so a replay would reconstruct an incoherent partial transcript
  // (missing any earlier messages a peer overwrote). Chat stays live-session
  // only — we mark replayed ids as seen so they don't double-append later.
  private seededInitialSnapshot = false;
  // The snapshot can also come in after the replay, once presence connects.
  private isFromBeforeArrival = createArrivalCheck();

  constructor(
    private presence: PresenceAPI,
    articleTitle: string,
    currentArticleName: string | null = null,
  ) {
    const myIdentity = presence.getMyIdentity();
    const myColor = myIdentity.playerStyle?.colorPalette?.[0] ?? "#8a8279";
    this.state = {
      messages: [],
      handle: "Anonymous",
      articleTitle,
      currentArticleName,
      isOpen: false,
      unread: false,
      sendError: null,
      myColor,
      focusNonce: 0,
    };
  }

  /**
   * Chat works as soon as this is called. The promise settles once my chat name
   * is known, which on a first visit takes a request to Wikipedia.
   */
  async init(): Promise<void> {
    let handleChanged = false;
    this.unsubHandle = onHandleChange((nextHandle) => {
      handleChanged = true;
      if (nextHandle !== this.state.handle) this.setState({ handle: nextHandle });
    });
    this.unsubPresence = this.presence.onPresenceChange(
      CHAT_CHANNEL,
      (presences) => {
        this.onPresences(presences);
      },
    );
    try {
      const handle = await getOrCreateHandle();
      if (!handleChanged) this.setState({ handle });
    } catch (error) {
      console.warn("[ChatManager] Could not get a chat name:", error);
    }
  }

  destroy(): void {
    if (this.publishTimer !== null) this.publish();
    else if (this.sent.length > 0) this.withdraw();
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    this.unsubPresence?.();
    this.unsubPresence = null;
    this.unsubHandle?.();
    this.unsubHandle = null;
    this.listeners.clear();
  }

  getState(): ChatManagerState {
    return this.state;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  send(text: string): boolean {
    const trimmed = text.trim();
    if (trimmed.length === 0) return false;
    const capped = trimmed.slice(0, MAX_MESSAGE_LENGTH);
    if (containsProfanity(capped)) {
      this.setState({ sendError: "this won't send — mind the language" });
      return false;
    }
    const now = Date.now();
    const id =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${now}-${Math.random().toString(36).slice(2)}`;
    const msg: ChatMessageBroadcast = {
      id,
      text: capped,
      ts: now,
      name: this.state.handle,
    };
    const myPid = this.presence.getMyIdentity().publicKey;
    // Append locally BEFORE broadcasting: setMyPresence synchronously fires
    // awareness listeners which would otherwise mark our own id as "seen"
    // before our optimistic append runs, causing it to be deduped away.
    this.appendMessage({
      ...msg,
      pid: myPid,
      color: this.state.myColor,
      isMe: true,
    });
    this.sent.push(msg);
    // Messages typed faster than the throttle go out together.
    if (this.publishTimer === null) {
      const wait = this.lastPublishAt + SEND_THROTTLE_MS - now;
      if (wait <= 0) this.publish();
      else this.publishTimer = setTimeout(() => this.publish(), wait);
    }
    if (this.state.sendError !== null) this.setState({ sendError: null });
    return true;
  }

  private publish(): void {
    if (this.publishTimer !== null) clearTimeout(this.publishTimer);
    this.publishTimer = null;
    this.lastPublishAt = Date.now();
    this.sent = this.sent.filter((m) => this.lastPublishAt - m.ts < BROADCAST_TTL_MS);
    while (this.sent.length > 1 && byteLength(this.sent) > MAX_BROADCAST_BYTES) {
      this.sent.shift();
    }
    const latest = this.sent[this.sent.length - 1];
    const broadcast: ChatBroadcast = { ...latest, earlier: this.sent.slice(0, -1) };
    this.presence.setMyPresence(CHAT_CHANNEL, broadcast);
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    this.expiryTimer = setTimeout(() => this.withdraw(), BROADCAST_TTL_MS);
  }

  /** Takes my messages out of presence; everyone here has shown them by now. */
  private withdraw(): void {
    this.sent = [];
    this.presence.setMyPresence(CHAT_CHANNEL, null);
  }

  clearError(): void {
    if (this.state.sendError !== null) this.setState({ sendError: null });
  }

  toggle(): void {
    if (this.state.isOpen) {
      this.setState({ isOpen: false });
    } else {
      this.setState({ isOpen: true, unread: false });
    }
  }

  // Pressing "/" should open the panel if closed, or just focus the input if
  // it's already open — never close it (closing is Esc / the minimize button).
  openOrFocus(): void {
    if (this.state.isOpen) {
      this.setState({ focusNonce: this.state.focusNonce + 1 });
    } else {
      this.setState({ isOpen: true, unread: false, focusNonce: this.state.focusNonce + 1 });
    }
  }

  close(): void {
    if (this.state.isOpen) this.setState({ isOpen: false });
  }

  async reroll(): Promise<void> {
    const fresh = await rerollHandle();
    this.setState({ handle: fresh });
  }

  // Adopt the current article as the handle ("be this page"). No-op when not
  // on an article.
  async useCurrentPage(): Promise<void> {
    const name = this.state.currentArticleName;
    if (!name) return;
    const next = await setHandle(name);
    this.setState({ handle: next });
  }

  private onPresences(presences: Map<string, PresenceView>): void {
    // First call is the subscribe-time replay. Mark every message currently in
    // presence as seen but do NOT append — chat is live-session only and the
    // replay can't represent coherent history (see seededInitialSnapshot note).
    if (!this.seededInitialSnapshot) {
      this.seededInitialSnapshot = true;
      presences.forEach((view) => {
        for (const message of messagesIn((view as Record<string, unknown>)[CHAT_CHANNEL])) {
          this.seenIds.add(message.id);
        }
      });
      return;
    }

    const myPid = this.presence.getMyIdentity().publicKey;
    let unreadFromBatch = false;
    presences.forEach((view, pid) => {
      if (pid === myPid) return;
      const color = view.playerIdentity?.playerStyle?.colorPalette?.[0] ?? "#8a8279";
      for (const message of messagesIn((view as Record<string, unknown>)[CHAT_CHANNEL])) {
        if (this.seenIds.has(message.id)) continue;
        if (this.isFromBeforeArrival(message.ts)) {
          this.seenIds.add(message.id);
          continue;
        }
        this.appendMessage({ ...message, pid, color, isMe: false });
        if (!this.state.isOpen) unreadFromBatch = true;
      }
    });
    if (unreadFromBatch && !this.state.unread) {
      this.setState({ unread: true });
    }
  }

  private appendMessage(msg: ChatMessageView): void {
    if (this.seenIds.has(msg.id)) return;
    this.seenIds.add(msg.id);
    const next = [...this.state.messages, msg];
    // Ids of lines dropped here stay in seenIds: the line can still be its
    // sender's latest presence, and would otherwise be appended again as new.
    if (next.length > RING_BUFFER_SIZE) next.shift();
    this.setState({ messages: next });
  }

  private setState(patch: Partial<ChatManagerState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }
}
