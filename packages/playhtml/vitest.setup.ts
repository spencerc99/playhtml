// ABOUTME: Configures browser API shims and provider fakes for playhtml tests.
// ABOUTME: Keeps unit tests deterministic without opening real network providers.

import {
  encodeServerMessage,
  type ServerToClientMessage,
} from "@playhtml/common";
((globalThis as any).litIssuedWarnings ??= new Set<string>()).add("dev-mode");

// Node 26 defines its own experimental globalThis.localStorage (undefined
// unless --localstorage-file is passed), and vitest's global population skips
// keys that already exist — so neither Node nor jsdom provides a working
// storage. Install a deterministic in-memory one.
class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
  }
  getItem(key: string) {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  key(index: number) {
    return [...this.store.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.store.delete(key);
  }
  setItem(key: string, value: string) {
    this.store.set(key, String(value));
  }
}
for (const key of ["localStorage", "sessionStorage"] as const) {
  const existing = (globalThis as any)[key];
  if (!existing || typeof existing.getItem !== "function") {
    Object.defineProperty(globalThis, key, {
      value: new MemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
}

// JSDOM doesn't implement some layout APIs; mock minimal ones we use.
Object.defineProperty(window, "outerWidth", { value: 1024, writable: true });
Object.defineProperty(window, "innerHeight", { value: 768, writable: true });

const appendHeadChild = document.head.appendChild.bind(document.head);
document.head.appendChild = ((child: Node) => {
  if (
    child instanceof HTMLLinkElement &&
    child.href.includes("https://cdn.jsdelivr.net/npm/playhtml/dist/style.css")
  ) {
    child.href = "data:text/css,/* playhtml */";
  }
  return appendHeadChild(child);
}) as typeof document.head.appendChild;

// Basic getBoundingClientRect mock for created elements in tests
if (!HTMLElement.prototype.getBoundingClientRect) {
  // @ts-ignore
  HTMLElement.prototype.getBoundingClientRect = function () {
    return {
      top: 0,
      left: 0,
      bottom: 100,
      right: 100,
      width: 100,
      height: 100,
    } as DOMRect;
  };
}

// Global mocks for modules that rely on browser-only features
import { vi } from "vitest";

vi.mock("y-indexeddb", () => ({ IndexeddbPersistence: class {} }));

vi.mock("y-partyserver/provider", () => {
  return {
    default: class FakeProvider {
      ws?: {
        send: (s: string) => void;
        addEventListener: (t: string, cb: any) => void;
      };
      awareness: any;
      private listeners: Record<string, Function[]> = {};
      private clientId: number = 1;
      private doc: any;
      _updateHandler?: (update: Uint8Array, origin: unknown) => void;
      roomname: string;
      options: any;
      constructor(_host: string, room: string, doc?: any, options?: any) {
        if ((globalThis as any).PLAYHTML_TEST_PROVIDER_THROW) {
          throw new Error("test provider init failure");
        }
        this.roomname = room;
        this.options = options;
        this.doc = doc;
        // Benchmarks pin the doc's client id: Yjs picks a random one, and its
        // varint length changes how many bytes every update takes.
        const fixedClientId = (globalThis as any).PLAYHTML_TEST_DOC_CLIENT_ID;
        if (this.doc && typeof fixedClientId === "number") {
          this.doc.clientID = fixedClientId;
        }
        this.ws = {
          send: vi.fn(),
          addEventListener: vi.fn(),
        } as any;
        // Mirrors y-partyserver's provider: local doc updates are sent through
        // `_updateHandler`, which skips updates the provider itself applied.
        if (this.doc && typeof this.doc.on === "function") {
          this._updateHandler = (update: Uint8Array, origin: unknown) => {
            if (origin !== this) this.ws?.send(update as any);
          };
          this.doc.on("update", this._updateHandler);
        }
        const states = new Map<number, any>();
        const local = { state: {} as any };
        this.awareness = {
          clientID: this.clientId,
          getLocalState: () => local.state,
          setLocalStateField: (key: string, value: any) => {
            local.state = { ...local.state, [key]: value };
            states.set(this.clientId, local.state);
            // Emit change event with proper structure expected by cursor-client
            // When local state changes, it's considered an "update" for our own client
            this.emit("change", {
              added: [],
              updated: [this.clientId],
              removed: [],
            });
          },
          getStates: () => states,
          on: (t: string, cb: any) => this.on(t, cb),
        };
        ((globalThis as any).PLAYHTML_TEST_PROVIDERS ??= []).push(this);
        if (!(globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC) {
          queueMicrotask(() => this.emit("sync", true));
        }
      }
      on(t: string, cb: any) {
        this.listeners[t] ??= [];
        this.listeners[t].push(cb);
      }
      emit(t: string, ...args: any[]) {
        (this.listeners[t] || []).forEach((cb) => cb(...args));
      }
      destroy() {
        if (
          this.doc &&
          this._updateHandler &&
          typeof this.doc.off === "function"
        ) {
          this.doc.off("update", this._updateHandler);
        }
        this.listeners = {};
      }
    },
  };
});

vi.mock("partysocket", () => {
  class FakePresencePartySocket {
    readyState = 0; // CONNECTING
    sent: string[] = [];
    closed = false;
    options: Record<string, unknown>;
    private listeners = new Map<string, Set<(event: unknown) => void>>();

    readonly id: string;

    constructor(options: Record<string, unknown>) {
      this.options = options;
      // PartySocket makes up a connection id when it is given none.
      this.id =
        typeof options.id === "string" ? options.id : crypto.randomUUID();
      ((globalThis as any).PLAYHTML_TEST_PRESENCE_SOCKETS ??= []).push(this);
      if (!(globalThis as any).PLAYHTML_TEST_PRESENCE_MANUAL_OPEN) {
        queueMicrotask(() => this.open());
      }
    }

    send(message: string): void {
      if (this.readyState !== 1) return;
      this.sent.push(message);
    }

    close(): void {
      this.closed = true;
      this.readyState = 3; // CLOSED
    }

    addEventListener(type: string, callback: (event: unknown) => void): void {
      const callbacks = this.listeners.get(type) ?? new Set();
      callbacks.add(callback);
      this.listeners.set(type, callbacks);
    }

    removeEventListener(
      type: string,
      callback: (event: unknown) => void,
    ): void {
      this.listeners.get(type)?.delete(callback);
    }

    open(): void {
      if (this.closed) return;
      this.readyState = 1; // OPEN
      this.dispatch("open", {});
    }

    receive(data: unknown): void {
      for (const text of encodeServerMessage(
        data as ServerToClientMessage,
        this.id,
      )) {
        this.dispatch("message", { data: text });
      }
    }

    private dispatch(type: string, event: unknown): void {
      for (const callback of this.listeners.get(type) ?? []) {
        callback(event);
      }
    }
  }

  return { default: FakePresencePartySocket };
});

import { beforeEach } from "vitest";

beforeEach(() => {
  (globalThis as any).PLAYHTML_TEST_PRESENCE_SOCKETS = [];
});

// Silence the noisy multi-line banner during tests while preserving other logs
const originalConsoleLog = console.log;
console.log = (...args: any[]) => {
  try {
    const suppress = args.some(
      (a) =>
        typeof a === "string" &&
        (a.includes("booting up playhtml") || a.includes("[PLAYHTML]")),
    );
    if (suppress) return;
  } catch {}
  // @ts-ignore
  return originalConsoleLog(...args);
};
