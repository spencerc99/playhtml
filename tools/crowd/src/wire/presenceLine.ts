// ABOUTME: One person's open line to a presence room, speaking playhtml's own messages.
// ABOUTME: Only sends; a single watcher per page does the listening for everyone.

import {
  validatePresenceClientMessage,
  type PlayerIdentity,
  type PresenceClientMessage,
} from "@playhtml/common";
import { assertLocal } from "./rooms.ts";

const KEEPALIVE_MS = 60_000;

export class PresenceLine {
  private socket: WebSocket;
  private channels = new Map<string, unknown>();
  private keepalive: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private host: string,
    private room: string,
    private connectionId: string,
    private identity: PlayerIdentity,
    private page: string | undefined,
  ) {
    assertLocal(host);
    this.socket = this.open();
    this.keepalive = setInterval(() => this.restamp(), KEEPALIVE_MS);
  }

  /** Sets one of the named presence values the extension reads, or clears it with null. */
  say(channel: string, value: unknown): void {
    const name = `presence:${channel}`;
    if (value === null) {
      this.channels.delete(name);
      this.send({ type: "presence-clear", channel: name });
      return;
    }
    this.channels.set(name, value);
    this.send({
      type: "presence-update",
      channel: name,
      value: { at: Date.now(), value },
    });
  }

  point(x: number, y: number): void {
    this.send({
      type: "presence-update",
      channel: "cursor",
      value: {
        cursor: { x: Math.round(x), y: Math.round(y), pointer: "mouse" },
        page: this.page,
        zone: null,
        at: Date.now(),
      },
    });
  }

  close(): void {
    this.closed = true;
    clearInterval(this.keepalive);
    this.socket.close();
  }

  private open(): WebSocket {
    const socket = new WebSocket(
      `ws://${this.host}/parties/presence/${this.room}?_pk=${this.connectionId}`,
    );
    socket.addEventListener("open", () => {
      this.send({
        type: "presence-join",
        identity: this.identity,
        page: this.page,
      });
      this.restamp();
    });
    socket.addEventListener("close", () => {
      if (this.closed) return;
      setTimeout(() => {
        if (!this.closed) this.socket = this.open();
      }, 1_000);
    });
    socket.addEventListener("error", () => undefined);
    return socket;
  }

  private restamp(): void {
    for (const [channel, value] of this.channels) {
      this.send({
        type: "presence-update",
        channel,
        value: { at: Date.now(), value },
      });
    }
  }

  private send(message: PresenceClientMessage): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify(validatePresenceClientMessage(message)));
  }
}
