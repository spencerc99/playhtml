// ABOUTME: Shows each new chat message for ~3 seconds, next to the sender's cursor.
// ABOUTME: Senders without a cursor on the page get their bubble above the people count.

const ECHO_TTL_MS = 3000;
const BUBBLE_OFFSET_X = 12;
const BUBBLE_OFFSET_Y = -28;

interface MinimalCursorClient {
  getCursorPresences(): Map<
    string,
    {
      cursor: { x: number; y: number; pointer: string } | null;
      playerIdentity: { publicKey: string };
    }
  >;
}

type CursorPresences = ReturnType<MinimalCursorClient["getCursorPresences"]>;

interface EchoEntry {
  expiresAt: number;
  node: HTMLElement;
}

const CSS = `
:host { all: initial; }
.layer {
  position: fixed;
  top: 0; left: 0;
  width: 0; height: 0;
  pointer-events: none;
  z-index: 2147483641;
}
.corner {
  position: fixed;
  bottom: 48px; right: 16px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
  pointer-events: none;
}
.layer .bubble { position: absolute; }
.corner .bubble::before { content: attr(data-name) ": "; }
.bubble {
  background: #faf7f2;
  border: 1px solid currentColor;
  border-radius: 10px;
  padding: 3px 8px;
  font-family: "Atkinson Hyperlegible", system-ui, sans-serif;
  font-size: 12px;
  white-space: nowrap;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  opacity: 0.92;
  transition: opacity 200ms ease;
}
`;

export class ChatEchoRenderer {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private layer: HTMLElement;
  private corner: HTMLElement;
  private entries = new Map<string, EchoEntry>();
  private rafId: number | null = null;
  private destroyed = false;

  constructor(
    private cursorClient: MinimalCursorClient,
    /** Whether this person's bubble may go in the corner when they have no cursor. */
    private allowCorner: (pid: string) => boolean,
  ) {
    this.host = document.createElement("div");
    this.host.id = "wewere-chat-echo-host";
    this.host.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483641;";
    this.shadow = this.host.attachShadow({ mode: "open" });
    const styleEl = document.createElement("style");
    styleEl.textContent = CSS;
    this.shadow.appendChild(styleEl);
    const layer = document.createElement("div");
    layer.className = "layer";
    this.shadow.appendChild(layer);
    this.layer = layer;
    this.corner = document.createElement("div");
    this.corner.className = "corner";
    this.shadow.appendChild(this.corner);
    document.body.appendChild(this.host);
  }

  setEcho(pid: string, msg: string, color: string, name: string): void {
    if (this.destroyed) return;
    this.remove(pid);
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.dataset.chatEcho = pid;
    bubble.dataset.name = name;
    bubble.style.color = color;
    bubble.style.borderColor = color;
    bubble.textContent = msg;
    const cursors = this.cursorClient.getCursorPresences();
    if (!this.place(pid, bubble, cursors)) return;
    this.entries.set(pid, {
      expiresAt: Date.now() + ECHO_TTL_MS,
      node: bubble,
    });
    this.ensureLoop();
  }

  destroy(): void {
    this.destroyed = true;
    if (this.rafId != null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.entries.forEach((e) => e.node.remove());
    this.entries.clear();
    this.host.remove();
  }

  private remove(pid: string): void {
    this.entries.get(pid)?.node.remove();
    this.entries.delete(pid);
  }

  /**
   * Puts a bubble by the sender's cursor, or in the corner when they have none:
   * cursors go away after 30 seconds of stillness, and someone who starts
   * typing right after opening the page has not moved yet. Returns whether
   * there was a place for it.
   */
  private place(
    pid: string,
    bubble: HTMLElement,
    cursors: CursorPresences,
  ): boolean {
    const cursor = cursors.get(pid)?.cursor;
    if (!cursor && !this.allowCorner(pid)) return false;
    const parent = cursor ? this.layer : this.corner;
    if (bubble.parentElement !== parent) parent.appendChild(bubble);
    if (cursor) {
      bubble.style.left = `${cursor.x + BUBBLE_OFFSET_X}px`;
      bubble.style.top = `${cursor.y + BUBBLE_OFFSET_Y}px`;
    }
    return true;
  }

  private ensureLoop(): void {
    if (this.rafId != null) return;
    const tick = () => {
      this.rafId = null;
      if (this.destroyed) return;
      const now = Date.now();
      const cursors = this.cursorClient.getCursorPresences();
      for (const [pid, entry] of [...this.entries]) {
        if (now >= entry.expiresAt || !this.place(pid, entry.node, cursors)) {
          this.remove(pid);
        }
      }
      if (this.entries.size > 0) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);
  }
}
