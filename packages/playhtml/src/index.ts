// ABOUTME: Initializes playhtml's collaborative DOM runtime and public singleton API.
// ABOUTME: Manages shared state, element handlers, presence, cursors, and navigation.
/// <reference lib="dom"/>
/// <reference types="vite/client" />
import YProvider from "y-partyserver/provider";
import {
  coalesceProviderUpdates,
  type UpdateCoalescer,
} from "./updateCoalescer";
import "./style.scss";
import {
  ElementData,
  ElementInitializer,
  TagType,
  getIdForElement,
  TagTypeToElement,
  PlayEvent,
  EventMessage,
  RegisteredPlayEvent,
  randomClientId,
  toPublicPlayerIdentity,
  deepReplaceIntoProxy,
  cloneJson,
  clonePlain,
  observeElementChanges,
  type ElementPerson,
  type Person,
} from "@playhtml/common";
import { listSharedElements as devListSharedElements } from "./shared-elements";
import {
  createNavigationController,
  attachNavigationListeners,
  dispatchNavigated,
} from "./navigation";
import type {
  PlayerIdentity,
  CursorPresence,
  CursorPresenceView,
  User,
} from "@playhtml/common";
import { syncedStore, getYjsDoc, getYjsValue } from "@syncedstore/core";
import type { Map as YMap } from "yjs";
import { ElementHandler } from "./elements";
import { cloneStoreValue, warnHashedElementId } from "./utils";
import {
  findHashedElementId,
  getHashedElementId,
  type HashedElementId,
} from "./hashedElementId";
import type { CursorClientAwareness } from "./cursors/cursor-client";
import { getPresencePage } from "./cursors/presence-page";
import { createUsersAPI, defaultSeedIdentity } from "./users";
import type { UsersAPI } from "./users";
import type {
  People,
  PresenceAPI,
  PresenceKeys,
  PresenceRoom,
} from "@playhtml/common";
import {
  clearSharedPermissions,
  findSharedElementsOnPage,
  findSharedReferencesOnPage,
  isSharedReadOnly,
  parseSharedPermission,
  setSharedPermission,
} from "./sharing";
import { parseDataSource, normalizeHost } from "@playhtml/common";
import type { PageDataChannel } from "@playhtml/common";
import {
  createPageDataChannel,
  PAGE_TAG,
  refreshPageDataChannels,
  rebindPageDataChannels,
} from "./page-data";
import { createReadOnlyStore, type ReadOnlyStore } from "./readOnlyStore";
import { RealtimePresenceTransport } from "./presence-transport";
import type { PeerStore } from "./peer-store";
import {
  ElementAwarenessClient,
  type ElementAwarenessEntry,
  type ElementAwarenessMap,
} from "./element-awareness";
import { PresenceClient } from "./presence-client";
import { PresenceFacade } from "./presence-facade";
import {
  createElementPerson,
  createPeople,
  presenceFingerprint,
} from "./people";
import { safeInvoke } from "./presence-utils";
import { CanMirrorDataQueue } from "./canMirrorDataQueue";
import { resolveRoomHost } from "./roomHost";
import type { V2Store, V2StoreStatusEvent } from "./v2/store";
import type { V2Transport, V2TransportStatusEvent } from "./v2/transport";
import {
  createV2PageDataChannel,
  type V2PageDataChannel,
} from "./v2/page-data";
import type { JsonValue } from "@playhtml/common";
import {
  INITIAL_LIFECYCLE,
  hasRoomSynced,
  isConfigLocked,
  isLifecycleLoading,
  nextLifecycle,
  type Lifecycle,
  type LifecycleEvent,
} from "./lifecycle";

export {
  formatStateLeafValue,
  isEditableStateLeaf,
  parseStateLeafValue,
  replaceStateLeafValue,
  type EditableStateLeafValue,
  type StatePathSegment,
} from "./leafEditor";

const DefaultPartykitHost = "api.playhtml.fun";
const StagingPartykitHost = "api-staging.playhtml.fun";
const DevPartykitHost = "localhost:1999";

// Environment-specific host resolution
function getPartykitHost(userHost?: string): string {
  // If user explicitly provides a host, use it
  if (userHost) {
    return userHost;
  }

  const hostname = window.location.hostname;

  // Staging domain detection (customize these patterns for your setup)
  if (hostname.includes("staging") || hostname.includes("ngrok-free")) {
    return StagingPartykitHost;
  }

  if (typeof import.meta !== "undefined" && import.meta.env) {
    if (import.meta.env.DEV) {
      return DevPartykitHost;
    }
  }

  // Default to production
  return DefaultPartykitHost;
}

const VERBOSE = 0;

// Root SyncedStore for nested CRDT semantics while keeping plain API
type StoreShape = {
  // tag -> elementId -> data proxy (value typed at usage sites)
  play: Record<string, Record<string, unknown>>;
};
type PlayStore = {
  readonly play: Partial<Record<string, Record<string, unknown>>>;
};
// store/doc/publicSyncedStore are recreated on a room change (recreateStore),
// so they're reassignable. A fresh doc has no op history — discarding the old
// one on a room change resets page + element data to the new room with no
// tombstone synced back (unlike deleting keys from the reused doc, which
// destroys the original room's persisted data on a round trip).
let store: PlayStore = syncedStore<StoreShape>({ play: {} });
let doc = getYjsDoc(store);
let publicSyncedStore = createReadOnlyStore(store.play);
let developmentModule: typeof import("./development") | null = null;

function getDefaultRoom({ includeSearch }: DefaultRoomOptions): string {
  const transformedPathname = window.location.pathname.replace(/\.[^/.]+$/, "");

  return includeSearch
    ? transformedPathname + window.location.search
    : transformedPathname;
}

/**
 * Normalizes a pathname by stripping filename extensions, consistent with getDefaultRoom
 */
function normalizePathname(pathname: string): string {
  return pathname.replace(/\.[^/.]+$/, "");
}

/**
 * Resolves cursor room configuration to a room string (without host prefix).
 * The returned string will be normalized with the same logic as the main room
 * (filename extension stripping, etc.)
 */
function resolveCursorRoom(room: CursorRoom): string {
  const context = {
    domain: getCurrentRoomHost(),
    pathname: window.location.pathname,
    search: window.location.search,
  };

  if (typeof room === "function") {
    const result = room(context);
    // If the function returns a pathname-like string, normalize it (strip filename extension)
    // If it returns an empty string (domain-only) or special value, use as-is
    if (result && result.startsWith("/")) {
      return normalizePathname(result);
    }
    return result;
  }

  switch (room) {
    case "page":
      // Match the normalization used by getDefaultRoom (strip filename extension)
      return normalizePathname(context.pathname);
    case "domain":
      // Return empty string to match the domain-only case
      // The host will be prefixed in normalizeRoomId
      return "";
    case "section":
      const firstSegment =
        normalizePathname(context.pathname).split("/").filter(Boolean)[0] || "";
      return `/${firstSegment}`;
    default:
      return normalizePathname(context.pathname);
  }
}

/**
 * Normalizes a room ID by prefixing with host and encoding.
 * This ensures consistent format for both main room and cursor room comparisons.
 *
 * @param host - The hostname (e.g., "example.com")
 * @param roomString - The room string path (e.g., "/test/playground" or "" for domain-only)
 * @returns Encoded room ID in format: host or host-{roomString}
 */
function normalizeRoomId(host: string, roomString: string): string {
  const h = normalizeHost(host);
  // If roomString is empty (domain case), just use host without separator
  // Otherwise use host + "-" + roomString format to match main room construction
  const normalized = roomString === "" ? h : `${h}-${roomString}`;
  return encodeURIComponent(normalized);
}

function getCurrentRoomHost(): string {
  return resolveRoomHost(window.location, document.referrer);
}

let yprovider: YProvider;
let v2Transport: V2Transport | null = null;
let v2Store: V2Store | null = null;
// Loaded on the first version 2 connection, so version 1 pages skip the download.
let v2Runtime: typeof import("./v2/runtime") | null = null;
// Counts connection attempts and teardowns, so an attempt that was replaced
// while its code was still downloading can tell and stop.
let v2ConnectionAttempt = 0;
let v2TransportMessageUnsubscribe: (() => void) | null = null;
let v2TransportStatusUnsubscribe: (() => void) | null = null;
let v2TransportPlayEventUnsubscribe: (() => void) | null = null;
let v2StoreStatusUnsubscribe: (() => void) | null = null;
const v2ElementUnsubscribeByKey = new Map<string, () => void>();
const v2ElementApplyFrameByKey = new Map<string, number>();
// Elements whose own-write render is queued for the end of the current tick.
const v2ElementLocalApplyQueued = new Set<string>();
// The copy of an element's data made during its latest own write, with the
// store value it was copied from.
const v2ElementLocalCopy = new Map<
  string,
  { source: unknown; copy: unknown }
>();
const v2PageDataChannels = new Set<V2PageDataChannel<unknown>>();
let mainUpdateCoalescer: UpdateCoalescer | null = null;
let flushesUpdatesOnPageHide = false;

// Sends changes still waiting for the next batch before the page goes away
// or is hidden; hidden tabs throttle the batch timer for up to a minute.
// Firefox closes the socket before pagehide, so it needs beforeunload.
function flushUpdatesOnPageHide(): void {
  if (flushesUpdatesOnPageHide || typeof window === "undefined") return;
  flushesUpdatesOnPageHide = true;
  const flush = () => {
    mainUpdateCoalescer?.flush();
    v2Store?.flushOutgoing();
  };
  window.addEventListener("beforeunload", flush);
  window.addEventListener("pagehide", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
}
let cursorClient: CursorClientAwareness | null = null;
// Pages without cursors never download the cursor client. Callers load it
// before changing any state, so building cursors stays synchronous and a
// reset cannot land between tearing down and rebuilding.
let cursorModule: typeof import("./cursors/cursor-client") | null = null;

async function loadCursorModule(): Promise<void> {
  cursorModule ??= await import("./cursors/cursor-client");
}
let currentCursorRoomId = "";
// The stable object returned by playhtml.presence for the instance lifetime.
// Delegates to the current inner client, which is rebuilt on room change; the
// facade re-attaches active subscriptions to each new inner so references (and
// onPresenceChange subscriptions) captured before navigation keep working.
let presenceFacade: PresenceFacade | null = null;
let pagePeople: People | null = null;
// Element presence subscribers (from handles), keyed by element id so they
// survive the element binding late, unbinding, and rebinding.
const elementPresenceListeners = new Map<string, Set<() => void>>();

function notifyElementPresenceListeners(elementId: string): void {
  const listeners = elementPresenceListeners.get(elementId);
  if (!listeners) return;
  for (const listener of listeners) listener();
}

const warnedDeprecations = new Set<string>();
/** Development-mode-only, once-per-name deprecation notice. */
function warnDeprecated(oldName: string, replacement: string): void {
  if (!configuredOptions?.developmentMode || warnedDeprecations.has(oldName))
    return;
  warnedDeprecations.add(oldName);
  console.warn(
    `[playhtml] ${oldName} is deprecated. Use ${replacement} instead.`,
  );
}

function getSelfIdentity() {
  if (!usersAPI)
    throw new Error("[playhtml] people are not available before init()");
  return usersAPI.me;
}

function isDevMode(): boolean {
  return configuredOptions?.developmentMode ?? false;
}
let usersAPI: UsersAPI | null = null;

// Stable indirection between the page presence client's "cursor" channel and
// whichever cursor client currently exists. The cursor client is torn down and
// rebuilt on navigation / server reset, and momentarily null while disabled, so
// binding a subscription to a cursor-client instance strands it. Instead,
// subscribers register on this hub (which outlives every cursor client), and
// the hub resolves the CURRENT cursor client at dispatch time. buildCursors
// wires the live cursor client to feed the hub; teardownCursors unwires it.
type CursorPresences = Map<string, CursorPresenceView>;
const cursorPresenceHub = {
  subscribers: new Set<(presences: CursorPresences) => void>(),
  feedUnsub: null as (() => void) | null,
  getPresences(): CursorPresences {
    return cursorClient?.getCursorPresences() ?? new Map();
  },
  subscribe(callback: (presences: CursorPresences) => void): () => void {
    this.subscribers.add(callback);
    return () => {
      this.subscribers.delete(callback);
    };
  },
  notify(presences: CursorPresences): void {
    for (const callback of this.subscribers) {
      safeInvoke(() => callback(presences), "cursor presence subscriber");
    }
  },
  // Point the hub at a freshly built cursor client: drop the previous feed and
  // forward the new client's presence changes to hub subscribers.
  connect(client: CursorClientAwareness): void {
    this.feedUnsub?.();
    this.feedUnsub = client.onCursorPresencesChange((presences) => {
      this.notify(presences);
    });
  },
  disconnect(): void {
    this.feedUnsub?.();
    this.feedUnsub = null;
  },
};

function resolveMyIdentity(): PlayerIdentity {
  return usersAPI?.getIdentity() ?? defaultSeedIdentity();
}
// Internal map for quick access to proxies
const proxyByTagAndId = new Map<string, Map<string, any>>();
const yObserverByKey = new Map<string, (...args: unknown[]) => void>();
// Page data channel tracking, scoped here so init() can clear them
const pageDataRefCounts = new Map<string, number>();
const pageDataListeners = new Map<string, Set<(data: any) => void>>();
const pageDataDefaults = new Map<string, unknown>();
const pendingPageDataWrites: Array<() => void> = [];
// Dev: track hydration of shared references for warnings
const sharedUpdateSeen: Set<string> = new Set();
const sharedHydrationTimers: Map<string, number> = new Map();

// Track discovered shared references to avoid duplicates
const discoveredSharedReferences = new Set<string>();
// Ids of the shared elements the latest connection's URL declared
const declaredSharedElementIds = new Set<string>();

// Handle discovery of a new shared reference element
function handleNewSharedReference(element: HTMLElement): void {
  const dataSource = element.getAttribute("data-source");
  if (!dataSource) return;

  // Parse and normalize using shared helper
  let domain: string, path: string, elementId: string;
  try {
    ({ domain, path, elementId } = parseDataSource(dataSource));
  } catch {
    return;
  }

  // Before the connection is up there is nobody to tell. The next connect
  // declares what is on the page, and the sync after it announces the rest.
  if (!yprovider?.wsconnected) return;

  // Unified dedupe key shape
  const referenceKey = `${domain}${path}#${elementId}`;
  if (discoveredSharedReferences.has(referenceKey)) return;
  discoveredSharedReferences.add(referenceKey);

  try {
    // Send individual reference update
    yprovider.sendMessage(
      JSON.stringify({
        type: "add-shared-reference",
        reference: { domain, path, elementId },
      }),
    );

    // Request permissions for this specific element
    yprovider.sendMessage(
      JSON.stringify({
        type: "export-permissions",
        elementIds: [elementId],
      }),
    );
  } catch (error) {
    console.warn(
      "[PLAYHTML] Failed to notify server of new shared reference:",
      error,
    );
  }
}

// Handle registration of a new shared source element
function handleNewSharedElement(element: HTMLElement): void {
  if (!element.id) return;

  const elementId = element.id;
  const permissionMode = parseSharedPermission(element.getAttribute("shared"));

  // Send to server if connected
  if (yprovider?.wsconnected) {
    try {
      // Register this element as shared with the server
      const sharedElement = {
        elementId,
        permissions: permissionMode,
        path: window.location.pathname,
      };

      yprovider.sendMessage(
        JSON.stringify({
          type: "register-shared-element",
          element: sharedElement,
        }),
      );
    } catch (error) {
      console.warn(
        "[PLAYHTML] Failed to notify server of new shared element:",
        error,
      );
    }
  }
}

function ensureElementProxy<TData = unknown>(
  tag: string,
  elementId: string,
  defaultData: TData,
): TData {
  if (!proxyByTagAndId.has(tag)) proxyByTagAndId.set(tag, new Map());
  const tagMap = proxyByTagAndId.get(tag)!;
  if (!tagMap.has(elementId)) {
    store.play[tag] ??= {};
    const tagRecord = store.play[tag]!;
    if (tagRecord[elementId] === undefined) {
      // Always clone to avoid reusing the same object reference across multiple elements,
      // which SyncedStore forbids ("reassigning object that already occurs in the tree").
      const initial = clonePlain(defaultData);
      tagRecord[elementId] = initial;
    }
    tagMap.set(elementId, tagRecord[elementId]);
  }
  return tagMap.get(elementId)! as TData;
}
// Registry of active handlers (tag -> element id -> handler).
// Retained on the playhtml singleton for compatibility; external code should
// use getHandle() so it does not depend on handler internals.
export const elementHandlers: Map<
  string,
  Map<string, ElementHandler>
> = new Map<string, Map<string, ElementHandler>>();
const mirrorDescendantElementsByRoot = new WeakMap<
  HTMLElement,
  Map<string, HTMLElement>
>();
let eventHandlers: Map<string, Array<RegisteredPlayEvent>> = new Map<
  string,
  Array<RegisteredPlayEvent>
>();
const canMirrorDataQueue = new CanMirrorDataQueue(() => doc);
const selectorIdsToAvailableIdx = new Map<string, number>();
let eventCount = 0;
export type CursorRoom =
  | "page"
  | "domain"
  | "section"
  | ((context: { domain: string; pathname: string; search: string }) => string);

export type CursorCoordinateMode = "relative" | "absolute";

export interface CursorZoneOptions {
  onCustomCursorRender?: (
    pid: string,
    element: HTMLElement,
  ) => HTMLElement | null;
  getCursorStyle?: (
    presence: CursorPresence,
  ) => Partial<CSSStyleDeclaration> | Record<string, string>;
}

export type CursorContainer = HTMLElement | string | (() => HTMLElement | null);

export interface CursorOptions {
  enabled?: boolean;
  playerIdentity?: PlayerIdentity;
  proximityThreshold?: number;
  visibilityThreshold?: number;
  cursorStyle?: string;
  coordinateMode?: CursorCoordinateMode; // "relative" (viewport %) or "absolute" (document px)
  /**
   * Called when another cursor comes within `proximityThreshold`. Prefer the
   * fourth `user` argument; the first (`playerIdentity`) is kept for
   * compatibility and is deprecated.
   */
  onProximityEntered?: (
    playerIdentity?: PlayerIdentity,
    positions?: {
      ours: { x: number; y: number };
      theirs: { x: number; y: number };
    },
    angle?: number,
    user?: User,
  ) => void;
  onProximityLeft?: (pid: string) => void;
  onCustomCursorRender?: (
    pid: string,
    element: HTMLElement,
  ) => HTMLElement | null;
  enableChat?: boolean;
  room?: CursorRoom;
  shouldRenderCursor?: (presence: CursorPresence) => boolean;
  getCursorStyle?: (
    presence: CursorPresence,
  ) => Partial<CSSStyleDeclaration> | Record<string, string>;
  /**
   * Where to mount cursor DOM and the cursor style tag. Defaults to
   * document.body / document.head. Pass a container you control (and mark
   * with transition:persist or equivalent) to survive SPA body-swaps.
   *
   * If the container has its own CSS transform (e.g. a pannable canvas
   * applies `transform: translate(...) scale(...)`), cursors are stored
   * AND rendered in the container's local coordinate space. The library
   * reads the live transform matrix from getComputedStyle, so two clients
   * with different pan/zoom agree on a cursor's content position; the
   * container's CSS transform then maps that position into each viewer's
   * own pixels — anchoring cursors to content rather than to the viewport.
   */
  container?: CursorContainer;
}

interface DefaultRoomOptions {
  includeSearch?: boolean;
}

export interface InitOptions<T = unknown> {
  /**
   * Use the version 2 operation protocol for durable element data.
   * Defaults to false.
   */
  v2?: boolean;

  /**
   * Receives version 2 connection and write-rejection status events.
   */
  onStatusChange?: (event: PlayHTMLStatusEvent) => void;

  /**
   * The room to connect users to (this should be a string that matches the other users
   * that you want a given user to connect with).
   *
   * All rooms are automatically prefixed with their host (`window.location.hostname`) to prevent
   * conflicting with other people's sites.
   * Defaults to `window.location.pathname` with any file extension removed (set
   * `defaultRoomOptions.includeSearch` to also include `window.location.search`).
   * You can customize this by passing in your own room dynamically.
   *
   * Pass a function to make the room recompute on SPA navigation: it is called
   * at init and again on each route change, so a path-derived room follows the
   * URL the same way the default room does. A static string stays fixed for the
   * page's lifetime.
   */
  room?: string | (() => string);

  /**
   * Provide your own partykit host if you'd like to run your own server and customize the logic.
   */
  host?: string;

  /**
   * Optionally provide your own map of capabilities
   */
  extraCapabilities?: Record<string, ElementInitializer>;

  /**
   * A mapping of event types to PlayEvents. Allows specifying of imperative logic to trigger when a
   * client triggers some event. Automatically listens to native DOM events to trigger these.
   *
   */
  events?: Record<string, PlayEvent<T>>;
  /**
   * configuration for the default room which is based on the window's url
   */
  defaultRoomOptions?: DefaultRoomOptions;
  /**
   * Runs if playhtml fails to connect. Useful to show error messages and debugging.
   */
  onError?: () => void;

  /**
   * If true, will render some helpful development UI.
   */
  developmentMode?: boolean;

  /**
   * Cursor tracking and proximity detection configuration
   */
  cursors?: CursorOptions;

  /**
   * The local user's durable identity (name and color), available via
   * `playhtml.users` regardless of whether cursors are enabled. Defaults to a
   * persistent per-browser identity generated on first use.
   * `cursors.playerIdentity` is still honored and takes precedence over this
   * option, for back-compat.
   */
  playerIdentity?: PlayerIdentity;
}

export type PlayHTMLStatusEvent =
  | Extract<V2TransportStatusEvent, { type: "connected" | "disconnected" }>
  | V2StoreStatusEvent;

let capabilitiesToInitializer: Record<TagType | string, ElementInitializer> =
  TagTypeToElement;
const elementInitializersById = new Map<string, ElementInitializer>();
let registeredElementObserver: MutationObserver | null = null;

function observeRegisteredElements(): void {
  if (
    registeredElementObserver ||
    elementInitializersById.size === 0 ||
    typeof MutationObserver === "undefined"
  ) {
    return;
  }

  registeredElementObserver = observeElementChanges(
    document.documentElement,
    (mutations) => {
      for (const mutation of mutations) {
        for (const addedNode of mutation.addedNodes) {
          if (!isHTMLElement(addedNode)) continue;

          if (addedNode.id && elementInitializersById.has(addedNode.id)) {
            setupPlayElement(addedNode);
          }

          addedNode.querySelectorAll<HTMLElement>("[id]").forEach((element) => {
            if (elementInitializersById.has(element.id)) {
              setupPlayElement(element);
            }
          });
        }
      }
    },
    { childList: true, subtree: true },
  );
}

function disconnectRegisteredElementObserver(): void {
  registeredElementObserver?.disconnect();
  registeredElementObserver = null;
}

function getTagTypes(): (TagType | string)[] {
  return [TagType.CanPlay, ...Object.keys(capabilitiesToInitializer)];
}

function sendPlayEvent(eventMessage: EventMessage) {
  if (configuredOptions?.v2) {
    if (!v2Transport) {
      throw new Error("playhtml cannot send an event before it has connected");
    }
    v2Transport.sendPlayEvent({
      type: eventMessage.type,
      ...(eventMessage.eventPayload === undefined
        ? {}
        : { eventPayload: eventMessage.eventPayload }),
    });
    return;
  }
  // Events are live-only, so one sent while disconnected is dropped. Sending
  // on a socket that is still connecting would throw into the caller.
  if (!yprovider?.wsconnected) return;
  yprovider.sendMessage(JSON.stringify(eventMessage));
}

function deliverPlayEvent(type: string, eventPayload: unknown): void {
  const handlers = eventHandlers.get(type);
  if (!handlers) return;
  for (const handler of handlers) {
    safeInvoke(() => handler.onEvent(eventPayload), `"${type}" event listener`);
  }
}

function onMessage(data: string) {
  let message: any;
  try {
    message = JSON.parse(data);
  } catch (err) {
    return;
  }

  // Handle system messages
  if (message.type === "room-reset") {
    const resetEpoch = Number(message.resetEpoch);
    if (!Number.isFinite(resetEpoch)) {
      console.error("[PLAYHTML] Received room-reset without a resetEpoch");
      window.location.reload();
      return;
    }

    queueServerRoomReset(resetEpoch);
    return;
  }

  // Sent when a client joins with an older epoch but no document history, so
  // it can stay connected and only needs to remember the current epoch.
  if (message.type === "reset-epoch") {
    const resetEpoch = Number(message.resetEpoch);
    if (!Number.isFinite(resetEpoch)) {
      console.error("[PLAYHTML] Received reset-epoch without a resetEpoch");
      return;
    }
    storeResetEpochForRoom(__currentRoomId, resetEpoch);
    return;
  }

  // Handle regular PlayHTML events
  const { type, eventPayload } = message as EventMessage;
  const maybeHandlers = eventHandlers.get(type);
  if (!maybeHandlers) {
    // Handle internal bridge replies
    if ((message as any).permissions) {
      try {
        const perms = (message as any).permissions as Record<
          string,
          "read-only" | "read-write"
        >;
        Object.entries(perms).forEach(([elementId, mode]) => {
          setSharedPermission(elementId, mode);
        });
      } catch {}
    }
    return;
  }

  deliverPlayEvent(type, eventPayload);
}

// The one source of truth for where this instance is in its life (see
// lifecycle.ts). Readiness flags are derived from it, never stored beside it.
let lifecycle: Lifecycle = INITIAL_LIFECYCLE;
let readyResolve: () => void = () => {};
let readyReject: (error: unknown) => void = () => {};

function createReadyPromise(): Promise<void> {
  const promise = new Promise<void>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  promise.catch(() => {});
  return promise;
}

let readyPromise: Promise<void> = createReadyPromise();

/** Dispatched on document whenever `playhtml.isLoading` flips. */
export const LOADING_CHANGE_EVENT = "playhtml:loading-change";

/**
 * Moves the lifecycle and keeps `ready` in step with it: a fresh pending
 * promise each time loading starts again (a room switch), resolved when it
 * ends, rejected when init fails.
 */
function transition(event: LifecycleEvent): void {
  const previous = lifecycle;
  const next = nextLifecycle(previous, event);
  if (next === previous) return;
  lifecycle = next;

  const wasLoading = isLifecycleLoading(previous);
  const nowLoading = isLifecycleLoading(next);
  if (next.phase === "failed") {
    readyReject(next.error);
  } else if (wasLoading && !nowLoading) {
    readyResolve();
  } else if (!wasLoading && nowLoading) {
    readyPromise = createReadyPromise();
  }
  if (wasLoading !== nowLoading && typeof document !== "undefined") {
    document.dispatchEvent(
      new CustomEvent(LOADING_CHANGE_EVENT, {
        detail: { isLoading: nowLoading },
      }),
    );
  }
}

function isPromiseLike(value: unknown): value is Promise<void> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}
let trackedElementAwarenessKeys = new Set<string>();

let __currentRoomId = "";
let __currentHost = "";

let navigationController: ReturnType<typeof createNavigationController> | null =
  null;
let detachNavListeners: (() => void) | null = null;
let configureIdentityListener: EventListener | null = null;

/** Resolve the explicit room option to a string, calling it if it's a function
 * (so a path-derived room recomputes on each nav). undefined if none was set. */
function resolveExplicitRoom(): string | undefined {
  const room = configuredOptions?.room;
  return typeof room === "function" ? room() : room;
}
type AcquiredPresenceTransport = {
  transport: RealtimePresenceTransport;
  refCount: number;
  selfChangeUnsub: (() => void) | null;
};
// One presence socket per room, shared between the cursor client, element
// awareness, and page presence when their rooms coincide. Refcounted so a
// cursor-room change never tears down a socket another consumer still uses.
// Identity is a transport concern: each socket subscribes ONCE to
// users.onSelfChange and re-joins on any identity change, so exactly one
// broadcaster keeps the join identity current for every consumer sharing it.
const presenceTransportsByRoom = new Map<string, AcquiredPresenceTransport>();
let cursorPresenceTransportRoom: string | null = null;
let elementAwarenessClient: ElementAwarenessClient | null = null;
let elementAwarenessRoom: string | null = null;
let presenceClient: PresenceClient | null = null;
let presenceClientRoom: string | null = null;
let usersPresenceTransportRoom: string | null = null;

const identityPeerHub = {
  store: null as PeerStore | null,
  storeUnsubscribe: null as (() => void) | null,
  subscribers: new Set<() => void>(),
  getPeers() {
    return this.store?.getPeers() ?? new Map();
  },
  subscribe(callback: () => void): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  },
  connect(store: PeerStore): void {
    this.storeUnsubscribe?.();
    this.store = store;
    this.storeUnsubscribe = store.subscribe("identity", () => {
      for (const callback of this.subscribers) {
        safeInvoke(callback, "users identity subscriber");
      }
    });
  },
  disconnect(): void {
    this.storeUnsubscribe?.();
    this.storeUnsubscribe = null;
    this.store = null;
  },
};

function acquirePresenceTransport(room: string): RealtimePresenceTransport {
  const existing = presenceTransportsByRoom.get(room);
  if (existing) {
    existing.refCount++;
    return existing.transport;
  }
  const transport = new RealtimePresenceTransport({
    host: __currentHost,
    room,
  });
  // Republish the join identity whenever users.me changes (color/name set,
  // whole-identity adopt, extension injection via adoptIdentity). Owned here so
  // no individual consumer wires identity — one broadcaster per socket.
  const selfChangeUnsub =
    usersAPI?.onSelfChange(() => {
      try {
        transport.join({
          identity: resolveMyIdentity(),
          page: getPresencePage(),
        });
        if (room === elementAwarenessRoom) {
          elementAwarenessClient?.refresh();
        }
      } catch (error) {
        // join validates identity and can throw (e.g. an extension-injected
        // identity edge case). Surface it — the empty catch also let latestJoin
        // keep replaying a stale identity on reconnect silently.
        console.warn(
          "[playhtml] Failed to republish identity on change:",
          error,
        );
      }
    }) ?? null;
  presenceTransportsByRoom.set(room, {
    transport,
    refCount: 1,
    selfChangeUnsub,
  });
  return transport;
}

function connectUsersPresenceTransport(room: string): void {
  const transport = acquirePresenceTransport(room);
  usersPresenceTransportRoom = room;
  identityPeerHub.connect(transport.peers);
}

function disconnectUsersPresenceTransport(): void {
  identityPeerHub.disconnect();
  if (usersPresenceTransportRoom !== null) {
    releasePresenceTransport(usersPresenceTransportRoom);
    usersPresenceTransportRoom = null;
  }
}

function releasePresenceTransport(room: string): void {
  const entry = presenceTransportsByRoom.get(room);
  if (!entry) return;
  entry.refCount--;
  if (entry.refCount > 0) return;
  presenceTransportsByRoom.delete(room);
  try {
    entry.selfChangeUnsub?.();
  } catch {}
  try {
    entry.transport.destroy();
  } catch {}
}
let roomResetPromise: Promise<void> | null = null;
let pendingRoomResetEpoch: number | null = null;
const SERVER_ROOM_RESET_SYNC_TIMEOUT_MS = 5000;
const mainProviderSyncWaiters = new Set<(error?: Error) => void>();

// The config declared for this playhtml instance. Captured by the first call
// that supplies config — whether configure() or a config-bearing init() — and
// locked from then on. Later differing config warns and is ignored (see
// applyConfig). Bootstrap reads everything it needs from here, so config has a
// single source of truth regardless of which call site declared it.
let configuredOptions: InitOptions | null = null;

/**
 * Normalize a config value into a stable, comparable form that captures only
 * what it actually declares:
 *  - function-valued options (`room` as a function, `events`, `onError`, cursor
 *    callbacks) become undefined — closures never compare equal across call
 *    sites, so comparing them yields false conflicts; the first declaration's
 *    functions win,
 *  - object keys are sorted so key order is ignored,
 *  - a key whose value normalizes to undefined OR to an empty object/array is
 *    dropped, so an option-less object collapses: `{}`, `{ cursors: {} }`, and
 *    `{ room: undefined }` all normalize to `{}` ("declares nothing").
 * Used by both isEmptyConfig and configsConflict so "declares nothing" means
 * the same thing in both.
 */
function normalizeConfig(value: unknown): unknown {
  if (typeof value === "function") return undefined;
  if (Array.isArray(value)) {
    const arr = value.map(normalizeConfig);
    return arr.length === 0 ? undefined : arr;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const normalized = normalizeConfig(
        (value as Record<string, unknown>)[key],
      );
      if (normalized !== undefined) out[key] = normalized;
    }
    return Object.keys(out).length === 0 ? undefined : out;
  }
  return value;
}

function containsConfiguredFunction(value: unknown): boolean {
  if (typeof value === "function") return true;
  if (Array.isArray(value)) return value.some(containsConfiguredFunction);
  if (value && typeof value === "object") {
    return Object.values(value).some(containsConfiguredFunction);
  }
  return false;
}

/**
 * Returns true if `incoming` conflicts with the already-locked config.
 *
 * Lenient and directional: a conflict requires a key that BOTH sides declare
 * with different values. So:
 *  - passing NO/empty options (an "ensure running" init()) never conflicts,
 *  - passing the SAME options from another call site never conflicts (the
 *    "declare identical options everywhere" pattern stays quiet),
 *  - adding a key the locked config never declared is not a conflict (it's
 *    ignored anyway, since config is locked) — this avoids false positives when
 *    a later call passes a default-valued option the owner simply omitted,
 *  - a genuine value difference on a key BOTH sides declared DOES conflict.
 *
 * Function-valued options can't be compared by value (closures never compare
 * equal), so two functions for the same key are treated as non-conflicting (the
 * first wins). But a key that's a function on one side and a concrete value on
 * the other IS a conflict — otherwise a later `room: () => ...` silently
 * replacing a locked `room: "/x"` would be swallowed with no warning.
 */
function configsConflict(locked: InitOptions, incoming: InitOptions): boolean {
  // A function-vs-non-function declaration for the same key is a real
  // divergence we can detect even though we can't compare the values.
  for (const key of Object.keys(incoming) as (keyof InitOptions)[]) {
    const incomingIsFn = typeof incoming[key] === "function";
    const lockedIsFn = typeof locked[key] === "function";
    const lockedDeclares = locked[key] !== undefined;
    if (incomingIsFn && lockedDeclares && !lockedIsFn) return true;
    if (lockedIsFn && incoming[key] !== undefined && !incomingIsFn) return true;
  }

  const normalizedLocked = (normalizeConfig(locked) ?? {}) as Record<
    string,
    unknown
  >;
  const normalizedIncoming = (normalizeConfig(incoming) ?? {}) as Record<
    string,
    unknown
  >;

  for (const key of Object.keys(normalizedIncoming)) {
    // Can't conflict on a key the locked config never declared.
    if (!(key in normalizedLocked)) continue;
    if (
      JSON.stringify(normalizedIncoming[key]) !==
      JSON.stringify(normalizedLocked[key])
    ) {
      return true;
    }
  }
  return false;
}

/** True if these options declare no config worth locking (an "ensure running"
 * call). Such a call must NOT lock config, so a real configure() can still win
 * before connection. `{}`, `{ cursors: {} }`, and `{ room: undefined }` all
 * count as empty, while function-valued options still declare config. */
function isEmptyConfig(options: InitOptions): boolean {
  return (
    normalizeConfig(options) === undefined &&
    !containsConfiguredFunction(options)
  );
}

function applyMigrationTestOptions(options: InitOptions): InitOptions {
  if (options.v2 === true) return options;

  const migrationTestHost = new URLSearchParams(window.location.search).get(
    "__pv2",
  );
  if (migrationTestHost === null) return options;

  // __pv2 is a migration-testing affordance for exercising v2 on any local
  // page without changing that page's normal initialization code. It also
  // replaces a page's default false value; an explicit v2:true remains fixed.
  return {
    ...options,
    v2: true,
    ...(migrationTestHost ? { host: migrationTestHost } : {}),
  };
}

/**
 * Capture init config into module state. The first caller to supply real config
 * wins and locks it; a later call with conflicting values warns and is ignored.
 * An empty "ensure running" call does NOT lock — config stays open for a later
 * configure() (until bootstrap connects, after which config can't change).
 */
function applyConfig(options: InitOptions): void {
  options = applyMigrationTestOptions(options);

  if (configuredOptions) {
    if (configsConflict(configuredOptions, options)) {
      console.warn(
        "[playhtml] Ignoring conflicting config passed after playhtml was already configured. " +
          "Config is locked to the first declaration. Declare it once up front with " +
          "playhtml.configure(...) (or matching options at every call site).",
      );
    }
    return;
  }

  if (isEmptyConfig(options)) return;

  // Real config arriving after connection can't be applied — warn and ignore.
  if (isConfigLocked(lifecycle)) {
    console.warn(
      "[playhtml] Ignoring config passed after playhtml already connected. " +
        "Declare it before init() — e.g. with playhtml.configure(...) in a script " +
        "that runs before any component mounts.",
    );
    return;
  }

  if (options.extraCapabilities) {
    for (const [tag, tagInfo] of Object.entries(options.extraCapabilities)) {
      validateCapability(tag, tagInfo);
    }
  }

  // Shallow-copy so a caller that mutates or reuses its options object after
  // declaring config can't silently change the locked config. cursors is
  // copied too since it's the most commonly nested-and-mutated option.
  configuredOptions = {
    ...options,
    ...(options.defaultRoomOptions
      ? { defaultRoomOptions: { ...options.defaultRoomOptions } }
      : {}),
    ...(options.cursors ? { cursors: { ...options.cursors } } : {}),
  };

  if (options.extraCapabilities) {
    for (const [tag, tagInfo] of Object.entries(options.extraCapabilities)) {
      registerCapability(tag, tagInfo);
    }
  }
  if (options.events) {
    for (const [eventType, event] of Object.entries(options.events)) {
      registerPlayEventListener(eventType, event);
    }
  }
}

/**
 * Builds a fresh main Yjs provider for the given room. Side effects:
 * assigns module-level `yprovider`, attaches onError, attaches
 * raw-socket message handler via microtask. Does NOT await sync.
 */
function buildMainProvider(args: {
  room: string;
  partykitHost: string;
  onError: (() => void) | undefined;
  onMessage: (data: string) => void;
}): void {
  const { room, partykitHost, onError, onMessage } = args;

  // What an earlier connection knew does not carry over: this room's server
  // has to be told about every reference, and permissions are asked for again.
  discoveredSharedReferences.clear();
  clearSharedPermissions();

  // Settle the stored epoch now, while the doc is still empty, so a reconnect
  // never adopts an epoch another tab stored later (see resetEpochByRoom).
  getResetEpochForRoom(room);
  // Resolved before every connect and reconnect, so a reconnect after a
  // room-reset or reset-epoch notice always carries the latest epoch.
  // Shared elements are scanned then too, so ones added while offline count.
  const params = () => {
    const clientResetEpoch = getResetEpochForRoom(room);
    const sharedElements = findSharedElementsOnPage();
    const sharedReferences = findSharedReferencesOnPage();
    for (const { domain, path, elementId } of sharedReferences) {
      discoveredSharedReferences.add(`${domain}${path}#${elementId}`);
    }
    declaredSharedElementIds.clear();
    for (const { elementId } of sharedElements) {
      declaredSharedElementIds.add(elementId);
    }
    return {
      sharedElements: JSON.stringify(sharedElements),
      sharedReferences: JSON.stringify(sharedReferences),
      clientResetEpoch:
        clientResetEpoch !== null ? String(clientResetEpoch) : null,
      // Asks the server to send the document as part of connecting. A
      // reconnect already has most of it and only asks for what it missed.
      needsDocument: doc.store.clients.size === 0 ? "1" : null,
    };
  };

  yprovider = new YProvider(partykitHost, room, doc, { params });
  mainUpdateCoalescer = coalesceProviderUpdates(yprovider as any);
  flushUpdatesOnPageHide();
  // Report each outage once; the provider emits an error per failed retry.
  let outageReported = false;
  yprovider.on("connection-error", () => {
    if (outageReported) return;
    outageReported = true;
    onError?.();
  });
  yprovider.on("status", ({ status }: { status: string }) => {
    if (status === "connected") outageReported = false;
  });
  yprovider.on("sync", handleMainProviderSync);

  // Register custom-message handler once, outside the sync callback,
  // to avoid duplicate registrations on reconnect.
  yprovider.on("custom-message", onMessage);
}

/** Destroy the cursor client and release its presence transport. */
function teardownCursors(): void {
  cursorPresenceHub.disconnect();
  try {
    cursorClient?.destroy?.();
  } catch {}
  cursorClient = null;
  if (cursorPresenceTransportRoom !== null) {
    releasePresenceTransport(cursorPresenceTransportRoom);
    cursorPresenceTransportRoom = null;
  }
}

/** Disconnect and destroy the main Yjs provider. */
function teardownMainProvider(): void {
  try {
    mainUpdateCoalescer?.flush();
  } catch {}
  mainUpdateCoalescer = null;
  try {
    yprovider?.disconnect?.();
  } catch {}
  try {
    yprovider?.destroy?.();
  } catch {}
}

function reportV2Status(event: PlayHTMLStatusEvent): void {
  if (event.type === "connected") {
    console.warn("[playhtml] Version 2 transport connected");
  } else if (event.type === "disconnected") {
    console.warn("[playhtml] Version 2 transport disconnected");
  } else {
    console.warn(
      `[playhtml] Version 2 write rejected (${event.rejection.code}): ${event.rejection.message}`,
    );
  }
  configuredOptions?.onStatusChange?.(event);
}

function mutateV2Element(
  capability: string,
  elementId: string,
  value: JsonValue | ((draft: JsonValue) => void),
): void {
  if (!v2Store) {
    throw new Error("playhtml version 2 store is unavailable after sync");
  }
  const mutate = v2Store.mutate as (
    capability: string,
    elementId: string,
    value: JsonValue | ((draft: JsonValue) => void),
  ) => unknown;
  mutate.call(v2Store, capability, elementId, value);
}

function teardownV2Connection(): void {
  for (const unsubscribe of v2ElementUnsubscribeByKey.values()) unsubscribe();
  v2ElementUnsubscribeByKey.clear();
  for (const frame of v2ElementApplyFrameByKey.values()) {
    cancelAnimationFrame(frame);
  }
  v2ElementApplyFrameByKey.clear();
  v2ElementLocalApplyQueued.clear();
  v2ElementLocalCopy.clear();
  v2StoreStatusUnsubscribe?.();
  v2StoreStatusUnsubscribe = null;
  v2TransportMessageUnsubscribe?.();
  v2TransportMessageUnsubscribe = null;
  v2TransportStatusUnsubscribe?.();
  v2TransportStatusUnsubscribe = null;
  v2TransportPlayEventUnsubscribe?.();
  v2TransportPlayEventUnsubscribe = null;
  v2Store?.flushOutgoing();
  v2Transport?.close();
  v2Transport = null;
  v2Store = null;
  v2ConnectionAttempt++;
}

async function buildV2Connection(args: {
  room: string;
  partykitHost: string;
}): Promise<void> {
  const { room, partykitHost } = args;
  const attempt = ++v2ConnectionAttempt;
  if (!v2Runtime) {
    v2Runtime = await import("./v2/runtime");
    if (attempt !== v2ConnectionAttempt) return;
  }
  const { V2Store, V2Transport } = v2Runtime;
  const sharedElements = findSharedElementsOnPage();
  const sharedReferences = findSharedReferencesOnPage();
  const transport = new V2Transport();
  const clientId = randomClientId();
  v2Transport = transport;

  return new Promise<void>((resolve, reject) => {
    v2TransportStatusUnsubscribe = transport.subscribeStatus((event) => {
      if (event.type === "connected" || event.type === "disconnected") {
        reportV2Status(event);
      }
    });
    v2TransportPlayEventUnsubscribe = transport.subscribePlayEvent((event) => {
      deliverPlayEvent(event.type, event.eventPayload);
    });
    v2TransportMessageUnsubscribe = transport.subscribeMessage((message) => {
      if (message.type === "snapshot") {
        if (!v2Store) {
          v2Store = new V2Store({
            snapshot: message.snapshot,
            generation: message.generation,
            sequence: message.sequence,
            transport,
            clientId,
            echoWaitElementIds: sharedReferences.map(
              (reference) => reference.elementId,
            ),
          });
          transport.setGeneration(message.generation);
          v2StoreStatusUnsubscribe = v2Store.subscribeStatus(reportV2Status);
          flushUpdatesOnPageHide();
          transition({ type: "providerSynced" });
          resolve();
        } else {
          v2Store.applyServerSnapshot(message);
          transport.setGeneration(message.generation);
        }
        return;
      }
      if (!v2Store) {
        reject(
          new Error(
            "playhtml received a version 2 message before its initial snapshot",
          ),
        );
        return;
      }
      if (message.type === "operation") {
        v2Store.applyServerOperation(message.payload);
      } else {
        v2Store.handleRejection(message);
      }
    });
    transport.connect(partykitHost, room, {
      clientId,
      generation: 0,
      sharedElements: JSON.stringify(sharedElements),
      sharedReferences: JSON.stringify(sharedReferences),
    });
  });
}

/**
 * Recreate the shared SyncedStore/Y.Doc from scratch. Called on a room change so
 * the new room starts from an empty doc — page AND element data reset to the new
 * room's state, exactly like a page reload, with no tombstone carried into the
 * old room (discard, don't delete). The old doc is destroyed.
 *
 * Everything derived from the doc is rebuilt: the public read-only store and
 * the page-data + proxy bookkeeping. Connected element handlers
 * re-register against the fresh store via setupElements() (called by the caller
 * after the new provider is built); surviving page-data handles re-bind lazily
 * through their ensureProxy/attachObserver re-acquire path.
 */
function recreateStore(): void {
  canMirrorDataQueue.clear();
  const oldDoc = doc;

  store = syncedStore<StoreShape>({ play: {} });
  doc = getYjsDoc(store);
  publicSyncedStore = createReadOnlyStore(store.play);

  // Proxies and observers referenced the old doc — drop them so they rebuild
  // against the fresh store. KEEP page-data listener sets + refcounts: a channel
  // handle held across the room change is still a handle on that name, and its
  // onUpdate callbacks live in the preserved set. When the channel re-binds to
  // the fresh store (a new createPageData, or a surviving handle's next
  // read/write), its observer re-attaches wired to that same preserved set — so
  // surviving handles keep notifying. (Element proxies have no such cross-nav
  // handle to preserve; they re-register via setupElements.)
  proxyByTagAndId.clear();
  yObserverByKey.clear();

  try {
    oldDoc.destroy();
  } catch {
    // best-effort
  }
}

/**
 * Connects element awareness to the normalized page room over the generic
 * presence transport. Reuses the cursor presence socket when the cursor room
 * is the page room; otherwise opens a separate page-scoped socket.
 */
function buildElementAwarenessClient(): void {
  const transport = acquirePresenceTransport(__currentRoomId);
  const room = __currentRoomId;
  elementAwarenessRoom = room;
  // Construct AFTER recording the room, then release the acquired ref if the
  // constructor throws (reachable via synchronous snapshot replay into a user
  // callback) — otherwise the client stays null, teardown early-returns on the
  // null client, and the transport ref leaks forever.
  try {
    elementAwarenessClient = new ElementAwarenessClient({
      transport,
      getIdentity: resolveMyIdentity,
      getPage: getPresencePage,
      onAwareness: applyElementAwareness,
      onAwarenessChange: applyElementAwarenessEntry,
    });
  } catch (error) {
    elementAwarenessRoom = null;
    releasePresenceTransport(room);
    console.error(
      "[playhtml] Failed to build element awareness client:",
      error,
    );
    return;
  }
  // Identity re-joins are owned by the shared transport (see
  // acquirePresenceTransport); element awareness re-keys peers from the
  // transport's identity channel. Its identity-aware fingerprint is the one
  // render invalidation path for element live-user changes.
}

function teardownElementAwarenessClient(): void {
  if (!elementAwarenessClient) return;
  try {
    elementAwarenessClient.destroy();
  } catch {}
  elementAwarenessClient = null;
  if (elementAwarenessRoom !== null) {
    releasePresenceTransport(elementAwarenessRoom);
    elementAwarenessRoom = null;
  }
}

/**
 * Reseed a freshly built element awareness client from every retained handler's
 * current selfAwareness, so still-mounted elements stay visible in the new room
 * without a user action. Batched into one publish (not one per element) to
 * avoid an O(N) publish burst against the server's per-connection rate budget.
 */
function seedElementAwarenessFromHandlers(): void {
  if (!elementAwarenessClient) return;
  const entries: Array<[string, string, unknown]> = [];
  for (const [tag, handlersById] of elementHandlers) {
    for (const [elementId, handler] of handlersById) {
      if (handler.selfAwareness === undefined) continue;
      entries.push([tag, elementId, handler.selfAwareness]);
    }
  }
  if (entries.length === 0) return;
  elementAwarenessClient.setLocalAwarenessBatch(entries);
}

/**
 * Builds the inner page presence client for the current room over the
 * generic presence transport on the normalized page room (sharing the
 * cursor/element-awareness socket via the refcounted registry). The cursor channel
 * is served from the cursor client's snapshot so cursor rendering
 * has one source of truth. Wrapped by the stable PresenceFacade — never handed
 * to consumers directly, since it is torn down and replaced on room change.
 */
function buildInnerPresenceAPI(): PresenceAPI {
  const transport = acquirePresenceTransport(__currentRoomId);
  const room = __currentRoomId;
  presenceClientRoom = room;
  presenceClient = new PresenceClient({
    transport,
    getIdentity: resolveMyIdentity,
    getPage: getPresencePage,
    getCursorPresences: () => cursorPresenceHub.getPresences(),
    onCursorPresencesChange: (callback) =>
      cursorPresenceHub.subscribe(callback),
  });
  return presenceClient;
}

function teardownPresenceClient(): void {
  if (!presenceClient) return;
  try {
    presenceClient.destroy();
  } catch {}
  presenceClient = null;
  if (presenceClientRoom !== null) {
    releasePresenceTransport(presenceClientRoom);
    presenceClientRoom = null;
  }
}

/**
 * Builds the cursor client for the given main room. Side effects: assigns
 * module-level `cursorClient` and `currentCursorRoomId`.
 * Returns without awaiting sync.
 *
 * Safe to call multiple times — assumes the prior cursor client
 * was already torn down by the caller.
 */
function buildCursors(args: {
  cursors: CursorOptions;
  mainRoom: string;
}): void {
  const { cursors, mainRoom } = args;

  if (!cursors.enabled) {
    currentCursorRoomId = "";
    return;
  }

  if (!usersAPI) {
    throw new Error(
      "[playhtml] buildCursors requires the users module to exist first.",
    );
  }

  const cursorOptions: CursorOptions = { ...cursors };

  if (cursorOptions.room) {
    const cursorRoomString = resolveCursorRoom(cursorOptions.room);
    currentCursorRoomId = normalizeRoomId(
      getCurrentRoomHost(),
      cursorRoomString,
    );
  } else {
    currentCursorRoomId = mainRoom;
  }

  if (cursorModule === null) {
    throw new Error(
      "[playhtml] buildCursors requires the cursor client to be loaded first.",
    );
  }
  const cursorPresenceTransport = acquirePresenceTransport(currentCursorRoomId);
  cursorPresenceTransportRoom = currentCursorRoomId;
  cursorClient = new cursorModule.CursorClientAwareness(
    cursorOptions,
    cursorPresenceTransport,
    usersAPI,
  );
  // Feed the stable cursor presence hub from this (current) cursor client so
  // the page presence "cursor" channel keeps firing across cursor rebuilds.
  cursorPresenceHub.connect(cursorClient);
}

// The in-memory copy is authoritative for this page. localStorage only carries
// the epoch across page loads and may be unavailable (blocked storage, quota).
// localStorage is read once per room, before this page holds any of the room's
// history, and the result is kept even when it is "no epoch". Re-reading later
// would let this page pick up a newer epoch that another tab stored after a
// room-reset this page missed, and reconnect its pre-reset history under that
// epoch, which the server admits and merges back into the compacted room.
const resetEpochByRoom = new Map<string, number | null>();

function getResetEpochStorageKey(room: string): string {
  return `playhtml_resetEpoch_${room}`;
}

function getResetEpochForRoom(room: string): number | null {
  if (resetEpochByRoom.has(room)) return resetEpochByRoom.get(room) ?? null;

  let stored: string | null = null;
  try {
    stored = localStorage.getItem(getResetEpochStorageKey(room));
  } catch (error) {
    console.warn(
      "[PLAYHTML] Could not read the stored room reset epoch",
      error,
    );
  }
  const parsed = stored === null ? NaN : Number(stored);
  const epoch = Number.isFinite(parsed) ? parsed : null;
  resetEpochByRoom.set(room, epoch);
  return epoch;
}

function storeResetEpochForRoom(room: string, resetEpoch: number): void {
  const known = resetEpochByRoom.get(room);
  if (known !== undefined && known !== null && known >= resetEpoch) return;
  resetEpochByRoom.set(room, resetEpoch);
  try {
    localStorage.setItem(getResetEpochStorageKey(room), String(resetEpoch));
  } catch (error) {
    console.warn("[PLAYHTML] Could not store the room reset epoch", error);
  }
}

function waitForMainProviderSync(timeoutMs?: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (hasRoomSynced(lifecycle)) {
      resolve();
      return;
    }

    let settled = false;
    let timeout: ReturnType<typeof setTimeout> | null = null;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (timeout !== null) clearTimeout(timeout);
      mainProviderSyncWaiters.delete(finish);
      if (error) {
        reject(error);
      } else {
        resolve();
      }
    };

    mainProviderSyncWaiters.add(finish);

    if (timeoutMs !== undefined) {
      timeout = setTimeout(() => {
        finish(new Error("Timed out waiting for playhtml room reset sync"));
      }, timeoutMs);
    }
  });
}

/**
 * Tells the server about shared elements that appeared while the connection was
 * opening, after its URL had already declared what was on the page.
 */
function announceUndeclaredSharedElements(): void {
  document
    .querySelectorAll<HTMLElement>("[data-source]")
    .forEach(handleNewSharedReference);
  document.querySelectorAll<HTMLElement>("[shared]").forEach((element) => {
    if (!declaredSharedElementIds.has(element.id)) {
      handleNewSharedElement(element);
    }
  });
}

/**
 * Asks which elements this page reads from other pages are read-only, so local
 * writes to them can be blocked. Runs on every sync: the answer belongs to one
 * room, and a source can change it at any time.
 */
function requestSharedPermissions(): void {
  const elementIds = findSharedReferencesOnPage().map((r) => r.elementId);
  if (elementIds.length === 0) return;
  try {
    yprovider.sendMessage(
      JSON.stringify({ type: "export-permissions", elementIds }),
    );
  } catch (error) {
    console.error("[PLAYHTML] Error requesting shared permissions:", error);
  }
}

function handleMainProviderSync(connected: boolean): void {
  if (!connected) {
    console.error("Issue connecting to yjs...");
    return;
  }
  announceUndeclaredSharedElements();
  requestSharedPermissions();
  if (hasRoomSynced(lifecycle)) return;
  transition({ type: "providerSynced" });
  if (!hasRoomSynced(lifecycle)) return;
  const waiters = [...mainProviderSyncWaiters];
  mainProviderSyncWaiters.clear();
  waiters.forEach((finish) => finish());
}

function queueServerRoomReset(resetEpoch: number): void {
  if (!roomResetPromise) {
    // Drop the old provider before anything awaits and before the new epoch is
    // stored. The server closes every socket right after sending room-reset,
    // and the old provider would otherwise reconnect on its own with the old
    // doc (all its pre-reset history) and the new epoch, so the server admits
    // it and the deleted history merges straight back into the compacted room.
    teardownMainProvider();
  }
  storeResetEpochForRoom(__currentRoomId, resetEpoch);

  if (roomResetPromise) {
    pendingRoomResetEpoch = Math.max(pendingRoomResetEpoch ?? 0, resetEpoch);
    return;
  }

  roomResetPromise = runQueuedServerRoomReset(resetEpoch)
    .catch((error) => {
      console.error("[PLAYHTML] Failed to reconnect after room-reset:", error);
      window.location.reload();
    })
    .finally(() => {
      roomResetPromise = null;
      pendingRoomResetEpoch = null;
    });
}

async function runQueuedServerRoomReset(resetEpoch: number): Promise<void> {
  let nextResetEpoch = resetEpoch;

  while (true) {
    const completedResetEpoch = nextResetEpoch;
    pendingRoomResetEpoch = null;
    await resetCurrentRoomFromServer();

    if (
      pendingRoomResetEpoch === null ||
      pendingRoomResetEpoch <= completedResetEpoch
    ) {
      return;
    }

    nextResetEpoch = pendingRoomResetEpoch;
  }
}

async function resetCurrentRoomFromServer(): Promise<void> {
  if (!__currentRoomId || !__currentHost) {
    throw new Error("playhtml cannot reset before init()");
  }

  if (configuredOptions?.cursors?.enabled) {
    await loadCursorModule();
    // A full reset while the cursor client loaded leaves nothing to rebuild.
    if (!__currentRoomId || !__currentHost) return;
  }
  teardownMainProvider();
  teardownCursors();
  transition({ type: "connect", room: __currentRoomId });
  trackedElementAwarenessKeys.clear();
  recreateStore();

  buildMainProvider({
    room: __currentRoomId,
    partykitHost: __currentHost,
    onError: configuredOptions?.onError,
    onMessage,
  });

  const cursors = configuredOptions?.cursors;
  if (cursors?.enabled) {
    buildCursors({
      cursors,
      mainRoom: __currentRoomId,
    });
  }
  usersAPI?.getAll();

  markAllElementsAsLoading();
  await waitForMainProviderSync(SERVER_ROOM_RESET_SYNC_TIMEOUT_MS);
  refreshPageData();
  reinitializeElements();
  markAllElementsAsReady();
  transition({ type: "elementsReady" });
  cursorClient?.refreshContainer?.();
  cursorClient?.refreshCursorStyles?.();
  dispatchNavigated(__currentRoomId);
}

/**
 * Wires the listener that lets the browser extension inject a player identity.
 * The extension runs in Chrome's isolated world and can't call
 * cursorClient.configure() directly, so it dispatches a CustomEvent on the
 * shared DOM instead.
 *
 * The extension owns the canonical public key and style. The page owns its
 * display name.
 *
 * Idempotent: only attaches once. Safe to call once users exist, regardless
 * of whether cursor rendering is enabled.
 */
function setupExtensionIdentityListener(): void {
  if (configureIdentityListener) return;

  configureIdentityListener = ((e: CustomEvent) => {
    const incoming = toPublicPlayerIdentity(e.detail?.playerIdentity);
    if (!incoming?.playerStyle.colorPalette[0] || !usersAPI) return;

    const current = resolveMyIdentity();
    // Start from the sanitized extension identity so page-side non-public
    // fields die at the boundary; carry over only the page-owned fields.
    const merged: PlayerIdentity = {
      ...incoming,
      ...(typeof current.name === "string" ? { name: current.name } : {}),
    };

    usersAPI.adoptIdentity(merged);
    console.log("[playhtml] Merged extension identity via CustomEvent");
  }) as EventListener;
  document.addEventListener(
    "playhtml:configure-identity",
    configureIdentityListener,
  );

  // Signal that we're ready to receive identity injection events
  document.dispatchEvent(new CustomEvent("playhtml:ready"));
}

// Set while a navigation waits for its room to sync.
let abandonNavigationWait: (() => void) | null = null;

// True from switching rooms until the new room's data reaches the page. It
// outlives an abandoned wait, so a later run for the same room still finishes.
let roomSwitchUnfinished = false;

/** Resolves true once the room syncs, or false if the page left it first. */
async function waitForNavigatedRoom(): Promise<boolean> {
  try {
    return await Promise.race([
      waitForMainProviderSync().then(() => true),
      new Promise<boolean>((resolve) => {
        abandonNavigationWait = () => resolve(false);
      }),
    ]);
  } finally {
    abandonNavigationWait = null;
  }
}

/** Lets a queued navigation run now if the room being waited on was left. */
function handleQueuedNavigation(): void {
  if (resolveCurrentRoomId() !== __currentRoomId) abandonNavigationWait?.();
}

async function runHandleNavigation(): Promise<void> {
  // Navigation only runs once the first setup created the navigation
  // controller (a delegated instance never creates one). A reset while the
  // cursor module loaded leaves nothing to navigate.
  if (lifecycle.phase === "idle") return;
  if (configuredOptions?.cursors?.enabled) {
    await loadCursorModule();
    // Re-read after the await: a reset may have run meanwhile.
    if ((lifecycle as Lifecycle).phase === "idle") return;
  }

  const newMainRoom = resolveCurrentRoomId();
  const mainRoomChanged = newMainRoom !== __currentRoomId;

  const cursorOptions = configuredOptions?.cursors;
  const cursorsWanted = Boolean(cursorOptions?.enabled);
  const cursorsActive = cursorClient !== null;
  // Cursor setup is static after init, but the cursor client can still be
  // rebuilt when navigation changes the cursor room.
  const cursorEnabledChanged = cursorsWanted !== cursorsActive;

  let cursorRoomChanged = false;
  if (cursorOptions?.enabled) {
    if (cursorOptions.room) {
      const resolved = resolveCursorRoom(cursorOptions.room);
      const normalized = normalizeRoomId(getCurrentRoomHost(), resolved);
      cursorRoomChanged = normalized !== currentCursorRoomId;
    } else {
      cursorRoomChanged = mainRoomChanged;
    }
  }

  // Drop handlers whose DOM element is no longer connected (e.g. innerHTML-swap
  // or framework unmount without calling removePlayElement). Keep handlers for
  // elements still in the DOM — they already have listeners wired, and
  // re-creating a handler here would attach duplicates since ElementHandler
  // has no listener cleanup. React-managed elements stay connected across
  // route changes when the same node is reused; React's unmount path already
  // calls removePlayElement for replaced nodes.
  for (const [tag, map] of elementHandlers) {
    for (const [id, handler] of [...map.entries()]) {
      const el = (handler as { element?: HTMLElement }).element;
      if (!el || !el.isConnected) {
        // Run onMount cleanup (rAF loops, timers, listeners) and disconnect the
        // descendant observer before dropping the handler — otherwise a
        // view element's clock loop keeps ticking forever after navigation.
        (handler as { destroy?: () => void }).destroy?.();
        map.delete(id);
        // Drop the element's local awareness too. On a SAME-room DOM swap the
        // client is not rebuilt, so a stale entry would rebroadcast forever and
        // eat the shard budget. (On a room change the client is rebuilt empty
        // and reseeded from surviving handlers, so this is a no-op there.)
        elementAwarenessClient?.removeLocalAwareness(tag, id);
      }
    }
  }

  if (mainRoomChanged) {
    if (configuredOptions?.v2) {
      teardownV2Connection();
    } else {
      teardownMainProvider();
    }
    teardownElementAwarenessClient();
    teardownPresenceClient();
    disconnectUsersPresenceTransport();
    transition({ type: "connect", room: newMainRoom });
    applyElementAwareness(new Map());
    // Writes still waiting were meant for a room the page has already left.
    pendingPageDataWrites.length = 0;
    // Re-init the doc for the new room: page AND element data are room-scoped,
    // and the doc is reused across rooms, so a fresh doc resets both to the new
    // room (like a page reload) without syncing a delete tombstone back to the
    // old room. Must happen before buildMainProvider so the new provider binds
    // the fresh doc.
    if (configuredOptions?.v2) {
      await buildV2Connection({
        room: newMainRoom,
        partykitHost: __currentHost,
      });
    } else {
      recreateStore();
      buildMainProvider({
        room: newMainRoom,
        partykitHost: __currentHost,
        onError: configuredOptions?.onError,
        onMessage,
      });
    }
    __currentRoomId = newMainRoom;
    roomSwitchUnfinished = true;
    connectUsersPresenceTransport(newMainRoom);
    buildElementAwarenessClient();
    // Retained handlers (still-mounted SPA/React elements) keep their
    // selfAwareness across the room change, but the fresh client starts empty —
    // reseed it so those elements stay visible in the new room without waiting
    // for the next user action. One batched publish, not one per element.
    seedElementAwarenessFromHandlers();
  }

  if (cursorEnabledChanged || (cursorRoomChanged && cursorOptions)) {
    // teardownCursors handles the disable case (wanted off, currently on) and
    // clears the way for a rebuild on enable / room change.
    teardownCursors();
    if (cursorsWanted && cursorOptions) {
      buildCursors({
        cursors: cursorOptions,
        mainRoom: newMainRoom,
      });
    }
  }
  if (mainRoomChanged) {
    // Rebuild the inner presence client on the new room and swap it into the
    // stable facade, which re-attaches active subscriptions (replaying the new
    // room's snapshot). Consumers holding playhtml.presence keep working.
    presenceFacade?.setInner(buildInnerPresenceAPI());
  }
  if (mainRoomChanged || cursorEnabledChanged || cursorRoomChanged) {
    usersAPI?.getAll();
  }

  markAllElementsAsLoading();

  // Also waits when the page navigates within a room that is still loading.
  // A version 2 room has already loaded by the time its connection is built.
  if (
    !configuredOptions?.v2 &&
    !hasRoomSynced(lifecycle) &&
    !(await waitForNavigatedRoom())
  ) {
    return;
  }
  if (roomSwitchUnfinished) {
    roomSwitchUnfinished = false;
    if (configuredOptions?.v2) {
      for (const channel of v2PageDataChannels) channel.rebind();
    } else {
      refreshPageData();
    }
    reinitializeElements();
  } else {
    setupElements();
  }
  markAllElementsAsReady();
  transition({ type: "elementsReady" });

  cursorClient?.refreshContainer?.();
  cursorClient?.refreshCursorStyles?.();

  dispatchNavigated(__currentRoomId);
}

/**
 * Declare config for this playhtml instance without connecting. Idempotent and
 * framework-agnostic: call it once, up front, from wherever owns the config (a
 * <head> script, PlayProvider, an island). Connection happens later via init()
 * / standalone component mount, which read whatever config was declared here.
 *
 * Use this when you can't put a single init() at the top of your app — Astro
 * islands, multi-page apps, multiple React roots — so config doesn't depend on
 * which "ensure running" call happens to run first. The first declaration wins;
 * a later conflicting one warns and is ignored.
 */
function configurePlayHTML(options: InitOptions = {}): void {
  applyConfig(options);
}

function initPlayHTML(options: InitOptions = {}) {
  if (lifecycle.phase !== "idle") {
    // Already bootstrapping/running. init() here means "ensure running" — the
    // connection is already in flight. Still funnel options through applyConfig
    // so a conflicting late config warns (and a matching/empty one is a quiet
    // no-op). Config is locked to the first declaration.
    applyConfig(options);
    return readyPromise;
  }

  const existingPlayhtml = (window as any).playhtml;
  // A page may put this same instance on window before calling init(). Handing
  // off to itself would wait on its own ready promise forever.
  if (existingPlayhtml && existingPlayhtml !== playhtml) {
    if (isPromiseLike(existingPlayhtml.ready)) {
      transition({ type: "delegate" });
      readyPromise = existingPlayhtml.ready;
      readyPromise.then(
        () => transition({ type: "delegateSettled" }),
        () => {},
      );
      return readyPromise;
    }

    const error = new Error(
      "playhtml is already set up by an incompatible instance. Make sure @playhtml/react and playhtml use matching versions.",
    );
    transition({ type: "fail", error });
    return readyPromise;
  }

  // Capture config (honoring any earlier configure() call — applyConfig is a
  // no-op if config is already locked) before bootstrapping.
  applyConfig(options);
  const initPromise = initPlayHTMLOnce();
  initPromise.catch((error) => {
    transition({ type: "fail", error });
  });
  return initPromise;
}

/**
 * Connect and set up playhtml. Reads config exclusively from module state
 * (populated by applyConfig), so there is a single source of truth regardless
 * of which call site declared the config.
 *
 * TODO: if it is a localhost url, need to make some deterministic way to connect
 * to the same room.
 */
async function initPlayHTMLOnce() {
  const host = configuredOptions?.host;
  const cursors = configuredOptions?.cursors ?? {};
  // The cursor client downloads while the main socket connects.
  const cursorModuleLoading = cursors.enabled ? loadCursorModule() : null;
  const onError = configuredOptions?.onError;
  // @ts-ignore
  window.playhtml = playhtml;
  // DOM marker visible to browser extension content scripts (which run in an
  // isolated world and can't see window.playhtml). Set early so the extension
  // can detect native playhtml before cursor styles are injected.
  document.documentElement.dataset.playhtml = "true";

  // TODO: change to md5 hash if room ID length becomes problem / if some other analytic for telling who is connecting
  // TODO: We want to normalize here but we can't without losing data.
  const room = resolveCurrentRoomId();

  const partykitHost = getPartykitHost(host);
  __currentRoomId = room;
  __currentHost = partykitHost;
  // Connection is about to read config; freeze it. A later configure() now
  // warns instead of silently no-op'ing — config can't change post-connect.
  transition({ type: "connect", room });

  console.log(
    `࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂
࿂࿂࿂࿂  ࿂    ࿂    ࿂    ࿂    ࿂  ࿂࿂࿂࿂
࿂࿂࿂࿂ booting up playhtml... ࿂࿂࿂࿂
࿂࿂࿂࿂  https://playhtml.fun  ࿂࿂࿂࿂
࿂࿂࿂࿂   ࿂     ࿂     ࿂     ࿂   ࿂࿂࿂࿂
࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂࿂`,
  );

  if (configuredOptions?.v2) {
    await buildV2Connection({ room, partykitHost });
  } else {
    buildMainProvider({
      room,
      partykitHost,
      onError,
      onMessage,
    });
  }

  if (cursorModuleLoading) {
    await cursorModuleLoading;
    // A reset while the cursor client downloaded tore this connection down.
    if (__currentRoomId !== room) return yprovider;
  }

  // Users module owns identity for the lifetime of this playhtml instance —
  // created unconditionally, before the cursor client, so `playhtml.users`
  // works whether or not cursors are enabled. `cursors.playerIdentity` is
  // still honored and takes precedence over the top-level option.
  const seedIdentity: PlayerIdentity =
    cursors.playerIdentity ??
    configuredOptions?.playerIdentity ??
    resolveMyIdentity();
  usersAPI = createUsersAPI(seedIdentity, {
    getIdentityPeers: () => identityPeerHub.getPeers(),
    onIdentityPeersChange: (callback) => identityPeerHub.subscribe(callback),
    getCursorPresences: () => cursorPresenceHub.getPresences(),
    onCursorPresencesChange: (callback) =>
      cursorPresenceHub.subscribe(callback),
  });
  connectUsersPresenceTransport(room);

  // Initialize cursor tracking immediately after provider creation
  buildCursors({
    cursors,
    mainRoom: room,
  });
  usersAPI.getAll();

  buildElementAwarenessClient();

  setupExtensionIdentityListener();

  // Create presence API over the transport. Wrapped in a stable facade so the
  // object playhtml.presence returns survives room rebuilds.
  presenceFacade = new PresenceFacade(buildInnerPresenceAPI());
  const facade = presenceFacade;
  pagePeople = createPeople({
    getSource: () => facade,
    getSelf: getSelfIdentity,
    getUsers: () => usersAPI?.getAll() ?? [],
    onUsersChange: (callback) =>
      usersAPI?.onChange(() => callback()) ?? (() => {}),
    getCursorPresences: () => cursorPresenceHub.getPresences(),
    isDevMode,
  });

  // extraCapabilities and events were applied by applyConfig when config was
  // declared, so they're available before this connect step runs.

  // Import default styles
  const playStyles = document.createElement("link");
  playStyles.rel = "stylesheet";
  playStyles.href = "https://cdn.jsdelivr.net/npm/playhtml/dist/style.css";
  document.head.appendChild(playStyles);

  if (configuredOptions?.developmentMode) {
    developmentModule = await import("./development");
    developmentModule.setupDevUI(playhtml, elementHandlers);
  }
  // TODO: expose a way to activate the dev tools UI on any page at runtime
  // (e.g. window.playhtml.showDevTools()) so it can be triggered from the
  // browser console or from an admin panel without requiring developmentMode
  // in the init config. This would call setupDevUI(playhtml) on demand.

  // Mark all discovered playhtml elements as loading before sync
  markAllElementsAsLoading();

  if (!configuredOptions?.v2) {
    // Before the first sync, so navigating while the page loads switches rooms.
    startNavigationTracking();
    await waitForMainProviderSync();
  }
  console.log("[PLAYHTML]: Setting up elements... Time to have some fun");

  setupElements();
  // Seed handlers from any peer state that arrived before elements bound.
  elementAwarenessClient?.refresh();

  // Mark all elements as ready after sync completes and elements are set up
  markAllElementsAsReady();
  transition({ type: "elementsReady" });

  // A version 2 room is already loaded here, so there is no sync to wait on.
  // Tracking starts once elements are set up: a room switch replaces the
  // store they are being set up against.
  if (configuredOptions?.v2) startNavigationTracking();

  return configuredOptions?.v2 ? undefined : yprovider;
}

function getElementAwareness(tagType: TagType, elementId: string) {
  return elementAwarenessClient?.getLocalAwareness(tagType, elementId);
}

function isHTMLElement(ele: any): ele is HTMLElement {
  return ele instanceof HTMLElement;
}

// Loading state management functions
function getDefaultLoadingBehavior(element: HTMLElement): string {
  if (element.hasAttribute("can-play")) {
    // Custom elements get no loading treatment unless they ask for one:
    // setting a loading style or class opts them in.
    return element.hasAttribute("loading-style") ||
      element.hasAttribute("loading-class")
      ? "animate"
      : "none";
  }
  return "animate"; // can-move, can-toggle, can-spin, can-grow, etc.
}

function markElementAsLoading(element: HTMLElement): void {
  const behavior =
    element.getAttribute("loading-behavior") ||
    getDefaultLoadingBehavior(element);

  if (behavior === "none") return;

  element.classList.add("playhtml-loading");

  // Add custom loading class if specified
  const customLoadingClass = element.getAttribute("loading-class");
  if (customLoadingClass) {
    element.classList.add(customLoadingClass);
  }

  // Add accessibility attributes
  element.setAttribute("aria-busy", "true");
  element.setAttribute("aria-live", "polite");
}

function markElementAsReady(element: HTMLElement): void {
  const behavior =
    element.getAttribute("loading-behavior") ||
    getDefaultLoadingBehavior(element);

  if (behavior === "none") return;

  element.classList.remove("playhtml-loading");

  // Remove custom loading class if it was added
  const customLoadingClass = element.getAttribute("loading-class");
  if (customLoadingClass) {
    element.classList.remove(customLoadingClass);
  }

  // Remove accessibility attributes
  element.removeAttribute("aria-busy");
  element.removeAttribute("aria-live");
}

// Groups HTML capability elements in document order within each capability.
// Separate attribute selectors avoid testing unrelated nodes against every tag.
function getPlayElementsByTag(): Map<TagType | string, HTMLElement[]> {
  const byTag = new Map<TagType | string, HTMLElement[]>();
  for (const tag of getTagTypes()) {
    byTag.set(
      tag,
      Array.from(document.querySelectorAll(`[${tag}]`)).filter(isHTMLElement),
    );
  }
  return byTag;
}

function getPlayElements(): Set<HTMLElement> {
  const elements = new Set<HTMLElement>();
  for (const tagElements of getPlayElementsByTag().values()) {
    for (const element of tagElements) elements.add(element);
  }
  for (const id of elementInitializersById.keys()) {
    const element = document.getElementById(id);
    if (element && isHTMLElement(element)) elements.add(element);
  }
  return elements;
}

function markAllElementsAsLoading(): void {
  getPlayElements().forEach(markElementAsLoading);
}

function markAllElementsAsReady(): void {
  getPlayElements().forEach(markElementAsReady);
}

function applyElementDataChange<TData>(
  elementId: string,
  dataProxy: TData,
  newData: TData | ((draft: TData) => void),
): void {
  if (typeof newData === "function") {
    const returned = (newData as (draft: unknown) => unknown)(dataProxy);
    // Only warn when the return looks like an intended *replacement*
    // snapshot (an object/array). Terse arrows like `d => d.count++` or
    // `d => (d.x = 1)` return a number/boolean as a side effect of a
    // valid in-place mutation — warning on those is just noise.
    if (
      configuredOptions?.developmentMode &&
      returned !== undefined &&
      typeof returned === "object"
    ) {
      console.warn(
        `[playhtml] A setData() mutator for "${elementId}" returned an object. ` +
          `Mutators must mutate the draft in place (e.g. \`d => { d.count++ }\`); ` +
          `the return value is ignored. To replace the whole snapshot, pass a value instead of a function.`,
      );
    }
    return;
  }

  deepReplaceIntoProxy(dataProxy, newData);
}

function canWriteElementData(element: HTMLElement): boolean {
  const elementIdFromAttr = getIdForElement(element);
  return !isSharedReadOnly(element, elementIdFromAttr);
}

function createPlayElementData<T extends TagType, TData = any>(
  element: HTMLElement,
  tag: T,
  tagInfo: ElementInitializer<TData>,
  elementId: string,
  dataSavedUnderPreviousId?: TData,
): ElementData<TData> {
  if (VERBOSE) {
    console.log("registering element", elementId, "using SyncedStore data");
  }

  const initialData =
    dataSavedUnderPreviousId !== undefined
      ? dataSavedUnderPreviousId
      : tagInfo.defaultData instanceof Function
        ? tagInfo.defaultData(element)
        : tagInfo.defaultData;

  let dataProxy: TData | undefined;
  let v2Data: TData | undefined;
  if (tagInfo.defaultData !== undefined) {
    if (configuredOptions?.v2) {
      if (!v2Store) {
        throw new Error("playhtml version 2 store is unavailable after sync");
      }
      const existing = v2Store.getSnapshot().state[tag]?.[elementId];
      if (existing === undefined) {
        mutateV2Element(tag, elementId, clonePlain(initialData) as JsonValue);
      }
      v2Data = v2Store.getSnapshot().state[tag]?.[elementId] as TData;
    } else {
      dataProxy = ensureElementProxy<TData>(
        tag,
        elementId,
        initialData as TData,
      );
    }
  }
  const publishedLive = getElementAwareness(tag, elementId);
  const configuredLive =
    tagInfo.defaultPresence ?? tagInfo.live ?? tagInfo.myDefaultAwareness;
  const initialLive =
    publishedLive ??
    (configuredLive instanceof Function
      ? configuredLive(element)
      : configuredLive);

  const elementData: ElementData = {
    ...tagInfo,
    defaultPresence: initialLive,
    live: undefined,
    myDefaultAwareness: undefined,
    devMode: configuredOptions?.developmentMode ?? false,
    // Always provide a plain snapshot to render paths
    data: cloneStoreValue(configuredOptions?.v2 ? v2Data : dataProxy),
    awareness: initialLive !== undefined ? [initialLive] : undefined,
    element,
    onChange: (newData: TData) => {
      if (tagInfo.defaultData === undefined) {
        console.error(
          `[playhtml] setData() was called for "${elementId}", but its initializer does not define \`defaultData\`.`,
        );
        return;
      }
      // Prevent writes for read-only shared consumer elements
      if (!canWriteElementData(element)) {
        return;
      }

      if (configuredOptions?.v2) {
        if (!v2Store) {
          throw new Error("playhtml version 2 store is unavailable after sync");
        }
        if (
          typeof newData === "function" &&
          v2Store.getSnapshot().state[tag]?.[elementId] === undefined
        ) {
          // Someone else deleted this element's data from the room. A change
          // needs something to change, so this page's copy is put back first.
          const current = elementHandlers.get(tag)?.get(elementId)?.data;
          if (current === undefined) return;
          mutateV2Element(tag, elementId, clonePlain(current) as JsonValue);
        }
        mutateV2Element(
          tag,
          elementId,
          newData as JsonValue | ((draft: JsonValue) => void),
        );
        return;
      }

      // Resolve at write time: a concurrent first registration on another
      // client can replace this element's record after registration.
      const currentProxy =
        (proxyByTagAndId.get(tag)?.get(elementId) as TData | undefined) ??
        dataProxy;
      doc.transact(() => {
        applyElementDataChange(elementId, currentProxy, newData);
      });
    },
    onAwarenessChange: (elementAwarenessData) => {
      // `undefined` can't travel as JSON, so treat it as "no presence here" and
      // drop the entry instead of publishing an empty slot for this element.
      if (elementAwarenessData === undefined) {
        elementAwarenessClient?.removeLocalAwareness(tag, elementId);
        return;
      }
      elementAwarenessClient?.setLocalAwareness(
        tag,
        elementId,
        elementAwarenessData,
      );
    },
    triggerAwarenessUpdate: () => {
      // setLocalAwareness (called by onAwarenessChange immediately before this)
      // already delivers the element's awareness synchronously.
    },
  };

  return elementData;
}

function getElementUsers<V>(
  byStableId: Map<string, V>,
  selfLive: V | undefined,
): ElementPerson<V>[] {
  if (!usersAPI || (byStableId.size === 0 && selfLive === undefined)) return [];

  const liveByUser = new Map(byStableId);
  if (selfLive !== undefined) {
    liveByUser.set(usersAPI.me.pid, selfLive);
  }

  const result: ElementPerson<V>[] = [];
  for (const user of usersAPI.getAll()) {
    const presence = liveByUser.get(user.pid);
    if (presence === undefined) continue;
    result.push(createElementPerson(user, presence));
  }
  return result;
}

/** You on an element: your identity plus your presence there. */
function getElementMe<V>(selfLive: V | undefined): Person<V> {
  const self = usersAPI?.me;
  const person = {
    pid: self?.pid ?? "",
    color: self?.color ?? "",
    isMe: true,
    presence: selfLive as V,
  } as Person<V>;
  if (self?.name !== undefined) person.name = self.name;
  return person;
}

function isCorrectElementInitializer(
  tagInfo: ElementInitializer | Partial<ElementInitializer> | undefined,
): tagInfo is ElementInitializer {
  return getElementInitializerValidationIssues(tagInfo).length === 0;
}

function getElementInitializerValidationIssues(
  tagInfo: ElementInitializer | Partial<ElementInitializer> | undefined,
): string[] {
  if (tagInfo == null) {
    return ["initializer"];
  }

  const issues: string[] = [];

  const hasDefaultData = tagInfo.defaultData !== undefined;
  const hasValidDefaultData =
    hasDefaultData &&
    tagInfo.defaultData !== null &&
    (typeof tagInfo.defaultData === "object" ||
      typeof tagInfo.defaultData === "function");
  const hasUpdate = typeof tagInfo.update === "function";
  const hasUpdateElement = typeof tagInfo.updateElement === "function";
  const hasView = typeof tagInfo.view === "function";
  const hasNormalUpdate = hasUpdate || hasUpdateElement || hasView;
  const presenceDefaults = (
    ["defaultPresence", "live", "myDefaultAwareness"] as const
  ).filter((key) => tagInfo[key] !== undefined);
  const hasLive = presenceDefaults.some((key) => key !== "myDefaultAwareness");
  const hasMyDefaultAwareness = tagInfo.myDefaultAwareness !== undefined;
  const hasUpdateElementAwareness =
    typeof tagInfo.updateElementAwareness === "function";
  const hasUpdateFunction = hasNormalUpdate || hasUpdateElementAwareness;

  if (hasUpdate && hasUpdateElement) {
    issues.push("update and updateElement are mutually exclusive");
  }

  if (presenceDefaults.length > 1) {
    issues.push(`${presenceDefaults.join(" and ")} are mutually exclusive`);
  }

  if (hasDefaultData && !hasValidDefaultData) {
    issues.push("defaultData must be an object or function");
  }

  if (hasDefaultData && !hasNormalUpdate) {
    issues.push("defaultData requires update, updateElement, or view");
  } else if (
    !hasDefaultData &&
    !hasLive &&
    !hasMyDefaultAwareness &&
    hasNormalUpdate
  ) {
    issues.push(
      "update, updateElement, or view requires defaultData or defaultPresence",
    );
  }

  if (hasLive && !hasNormalUpdate) {
    issues.push("defaultPresence requires update, updateElement, or view");
  }

  if (hasMyDefaultAwareness && !hasNormalUpdate && !hasUpdateElementAwareness) {
    issues.push(
      "myDefaultAwareness requires update, updateElement, view, or updateElementAwareness",
    );
  }

  if (issues.length === 0 && !hasUpdateFunction) {
    issues.push("update, updateElement, view, or updateElementAwareness");
  }

  return issues;
}

// Read initializer properties from React elements and direct can-play
// configurations that remain supported for compatibility.
function getCustomElementProps(element: HTMLElement) {
  const el = element as any;
  const props: Partial<ElementInitializer> = {};
  const keys: (keyof ElementInitializer)[] = [
    "defaultData",
    "defaultLocalData",
    "defaultPresence",
    "live",
    "myDefaultAwareness",
    "update",
    "updateElement",
    "view",
    "updateElementAwareness",
    "onDrag",
    "onDragStart",
    "onClick",
    "onMount",
    "resetShortcut",
    "isValidElementForTag",
  ];
  for (const key of keys) {
    if (el[key] !== undefined) {
      props[key] = el[key];
    }
  }
  return props;
}

function shouldReadElementPropsForTag(
  tag: TagType | string,
  element: HTMLElement,
): boolean {
  return tag === TagType.CanPlay || !element.hasAttribute(TagType.CanPlay);
}

function getElementInitializerInfoForElement(
  tag: TagType | string,
  element: HTMLElement,
) {
  if (tag === TagType.CanPlay) {
    const registeredInitializer = elementInitializersById.get(element.id);
    if (registeredInitializer) {
      return registeredInitializer as Required<ElementInitializer>;
    }

    // React and the imperative can-play API provide initializer properties on
    // the DOM element.
    const customProps = getCustomElementProps(element);
    return customProps as Required<ElementInitializer>;
  }

  const builtIn = capabilitiesToInitializer[tag];
  if (!builtIn) return undefined;

  if (!shouldReadElementPropsForTag(tag, element)) {
    return builtIn;
  }

  const customProps = getCustomElementProps(element);
  // Merge: built-in defaults overridden by any custom properties on the element.
  // `update` and `updateElement` are two names for the same callback, so a
  // custom one under either name replaces the built-in one under both.
  if (
    customProps.update !== undefined ||
    customProps.updateElement !== undefined
  ) {
    const {
      update: _update,
      updateElement: _updateElement,
      ...builtInRest
    } = builtIn;
    return { ...builtInRest, ...customProps };
  }
  return { ...builtIn, ...customProps };
}

function applyElementAwareness(elementAwareness: ElementAwarenessMap): void {
  // Isolate per key so one handler that throws (a view render, say) can't skip
  // awareness delivery to the other elements sharing this socket.
  elementAwareness.forEach(({ array, byStableId }, key) => {
    safeInvoke(
      () => updateHandlerAwarenessForKey(key, array, byStableId),
      "element awareness handler",
    );
  });

  for (const key of trackedElementAwarenessKeys) {
    if (elementAwareness.has(key)) continue;
    safeInvoke(
      () => updateHandlerAwarenessForKey(key, [], new Map()),
      "element awareness handler",
    );
  }

  trackedElementAwarenessKeys = new Set(elementAwareness.keys());
}

function applyElementAwarenessEntry(
  key: string,
  awareness: ElementAwarenessEntry | undefined,
): void {
  safeInvoke(
    () =>
      updateHandlerAwarenessForKey(
        key,
        awareness?.array ?? [],
        awareness?.byStableId ?? new Map(),
      ),
    "element awareness handler",
  );
  if (awareness) {
    trackedElementAwarenessKeys.add(key);
  } else {
    trackedElementAwarenessKeys.delete(key);
  }
}

function updateHandlerAwarenessForKey(
  key: string,
  array: any[],
  byStableId: Map<string, any>,
) {
  // Split only on first colon so element IDs that contain colons (valid in HTML) are preserved
  const colonIndex = key.indexOf(":");
  const tag = key.slice(0, colonIndex);
  const elementId = key.slice(colonIndex + 1);
  const tagElementHandlers = elementHandlers.get(tag as TagType);
  if (!tagElementHandlers) return;

  const handler = tagElementHandlers.get(elementId);
  if (handler) {
    handler.updateAwareness(array, byStableId);
  }
}

/**
 * Sets up any playhtml elements that are currently on the page.
 *
 * Should be called only once. If you'd like to set up new elements, use `setupPlayElement`, which is exposed
 * on the `playhtml` object on `window`.
 */
function setupElements(): void {
  setupElementsFromDocument(false);
}

function reinitializeElements(): void {
  setupElementsFromDocument(true);
}

function setupElementsFromDocument(reinitializeExisting: boolean): void {
  if (!hasRoomSynced(lifecycle)) {
    return;
  }

  observeRegisteredElements();

  for (const [tag, elementsForTag] of getPlayElementsByTag()) {
    const tagElements = new Set<HTMLElement>(elementsForTag);
    if (tag === TagType.CanPlay) {
      for (const id of elementInitializersById.keys()) {
        const element = document.getElementById(id);
        if (element && isHTMLElement(element)) {
          tagElements.add(element);
        }
      }
    }

    if (tagElements.size === 0) {
      continue;
    }

    if (VERBOSE) {
      console.log(`SET UP ${tag}`);
    }
    void Promise.all(
      Array.from(tagElements).map((element) => {
        const elementId = getIdForElement(element);
        const existingHandler = elementId
          ? elementHandlers.get(tag)?.get(elementId)
          : undefined;
        if (!reinitializeExisting && existingHandler?.element === element) {
          return;
        }
        return setupPlayElementForTag(element, tag);
      }),
    );
  }
}

/** The room the current URL and options resolve to. */
function resolveCurrentRoomId(): string {
  const roomInput =
    resolveExplicitRoom() ??
    getDefaultRoom(
      configuredOptions?.defaultRoomOptions ?? { includeSearch: false },
    );
  return normalizeRoomId(getCurrentRoomHost(), roomInput);
}

function startNavigationTracking(): void {
  navigationController = createNavigationController(
    runHandleNavigation,
    handleQueuedNavigation,
  );
  detachNavListeners = attachNavigationListeners(navigationController);
  // The URL may have changed while init was still loading modules.
  if (resolveCurrentRoomId() !== __currentRoomId) {
    void navigationController.trigger();
  }
}

function getPageDataDeps() {
  return {
    ensureProxy: ensureElementProxy,
    // Getters so a handle held across a room change (which recreates store/doc)
    // reads the current ones, not stale references captured at creation.
    getDoc: () => doc,
    getStorePlay: () => store.play,
    proxyByTagAndId,
    yObserverByKey,
    channelRefCounts: pageDataRefCounts,
    channelListeners: pageDataListeners,
    channelDefaults: pageDataDefaults,
    hasRoomSynced: () => hasRoomSynced(lifecycle),
    pendingWrites: pendingPageDataWrites,
  };
}

/** Re-attaches open page-data channels to the room that just synced. */
function refreshPageData(): void {
  if (pageDataListeners.size === 0) return;
  watchPlayMapReplacement();
  refreshPageDataChannels(getPageDataDeps());
}

function createPageData<T>(name: string, defaultValue: T): PageDataChannel<T> {
  if (!hasRoomSynced(lifecycle)) {
    throw new Error("playhtml.createPageData is not available before init()");
  }
  if (configuredOptions?.v2) {
    const channel: V2PageDataChannel<T> = createV2PageDataChannel(
      name,
      defaultValue,
      () => {
        if (!v2Store) {
          throw new Error("playhtml version 2 store is unavailable after sync");
        }
        return v2Store;
      },
      () => v2PageDataChannels.delete(channel as V2PageDataChannel<unknown>),
    );
    v2PageDataChannels.add(channel as V2PageDataChannel<unknown>);
    return channel;
  }
  watchPlayMapReplacement();
  return createPageDataChannel(name, defaultValue, getPageDataDeps());
}

function createPresenceRoom(name: string): PresenceRoom {
  // Rooms hold no saved data, so they work before the page's data has loaded.
  if (!presenceFacade) {
    throw new Error(
      "playhtml.createPresenceRoom is not available before init()",
    );
  }

  const roomId = normalizeRoomId(getCurrentRoomHost(), name);

  // Transport path: an isolated presence socket to the named room. Its traffic
  // never touches the page room, and reconnects replay join+state on their own.
  // Not refcounted with the page registry — each named room is its own socket
  // with its own lifecycle, torn down on destroy().
  const transport = new RealtimePresenceTransport({
    host: __currentHost,
    room: roomId,
  });
  const selfChangeUnsub =
    usersAPI?.onSelfChange(() => {
      transport.join({
        identity: resolveMyIdentity(),
        page: getPresencePage(),
      });
    }) ?? null;
  const presence = new PresenceClient({
    transport,
    getIdentity: resolveMyIdentity,
    getPage: getPresencePage,
  });
  const people = createPeople({
    getSource: () => presence,
    getSelf: getSelfIdentity,
    isDevMode,
  });

  let destroyed = false;
  return {
    people,
    get presence() {
      warnDeprecated("room.presence", "room.people");
      return presence;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      selfChangeUnsub?.();
      presence.destroy();
      transport.destroy();
    },
  };
}

export interface PlayHTMLComponents {
  init: typeof initPlayHTML;
  configure: typeof configurePlayHTML;
  /** Internal debugging handle for the v2 protocol store; not public API. */
  readonly __v2Store?: unknown;
  readonly isLoading: boolean;
  readonly ready: Promise<void>;
  handleNavigation: () => Promise<void>;
  setupPlayElements: typeof setupElements;
  setupPlayElement: typeof setupPlayElement;
  removePlayElement: typeof removePlayElement;
  deleteElementData: typeof deleteElementData;
  setupPlayElementForTag: typeof setupPlayElementForTag;
  /** Register a custom element by id or DOM reference. */
  register: typeof registerPlayElement;
  /** Register a reusable capability by attribute name. */
  define: typeof definePlayCapability;
  /** Get a handle for a bound element. */
  getHandle: (elementId: string, tag?: string) => PlayElementHandle;
  syncedStore: ReadOnlyStore<PlayStore["play"]>;
  /** @deprecated Use getHandle(elementId, tag) to access a bound element. */
  elementHandlers: Map<string, Map<string, ElementHandler>>;
  dispatchPlayEvent: typeof dispatchPlayEvent;
  registerPlayEventListener: typeof registerPlayEventListener;
  removePlayEventListener: typeof removePlayEventListener;
  cursorClient: CursorClientAwareness | null;
  /** @deprecated Use `playhtml.people`. */
  presence: PresenceAPI;
  /**
   * The people on this page: who's here (`everyone`), who you are (`me`), and
   * what everyone is doing (`presence`, including cursors). Available after init().
   */
  people: People;
  /** @deprecated Use `playhtml.people`. */
  users: Pick<UsersAPI, "me" | "getAll" | "onChange">;
  createPageData: typeof createPageData;
  createPresenceRoom: typeof createPresenceRoom;
  // Debug / Dev helpers
  roomId: string;
  host: string;
  listSharedElements: () => Array<{
    type: "source" | "consumer";
    elementId: string;
    dataSource: string;
    normalized: string;
    permissions?: "read-only" | "read-write";
    element: HTMLElement;
  }>;
}

/**
 * Full teardown of all playhtml state. Not part of the public API —
 * the singleton design means no single caller can safely own teardown
 * without reference counting. Exported as a named function for test
 * isolation (beforeEach resets) only.
 */
export async function resetPlayHTML(): Promise<void> {
  if (lifecycle.phase === "idle") return;

  canMirrorDataQueue.clear();
  if (navigationController) {
    navigationController.destroy();
    navigationController = null;
  }
  if (detachNavListeners) {
    detachNavListeners();
    detachNavListeners = null;
  }

  if (configureIdentityListener) {
    document.removeEventListener(
      "playhtml:configure-identity",
      configureIdentityListener,
    );
    configureIdentityListener = null;
  }

  for (const [, map] of elementHandlers) {
    for (const handler of map.values()) {
      try {
        (handler as any).destroy?.();
      } catch {}
    }
    map.clear();
  }
  elementHandlers.clear();
  eventHandlers.clear();
  pageDataRefCounts.clear();
  pageDataListeners.clear();
  v2PageDataChannels.clear();
  pageDataDefaults.clear();
  pendingPageDataWrites.length = 0;
  roomSwitchUnfinished = false;
  mainProviderSyncWaiters.clear();
  disconnectRegisteredElementObserver();

  teardownElementAwarenessClient();
  teardownPresenceClient();
  teardownCursors();
  disconnectUsersPresenceTransport();
  if (configuredOptions?.v2) {
    teardownV2Connection();
  } else {
    teardownMainProvider();
  }
  try {
    usersAPI?.destroy();
  } catch {}
  usersAPI = null;

  for (const [, entry] of presenceTransportsByRoom) {
    try {
      entry.selfChangeUnsub?.();
    } catch {}
    try {
      entry.transport.destroy();
    } catch {}
  }
  presenceTransportsByRoom.clear();
  cursorPresenceTransportRoom = null;

  try {
    developmentModule?.teardownDevUI();
  } catch {}

  document.head
    .querySelectorAll("link[href*='playhtml']")
    .forEach((n) => n.remove());
  document
    .querySelectorAll("#playhtml-cursor-styles")
    .forEach((n) => n.remove());

  delete (window as any).playhtml;
  delete document.documentElement.dataset.playhtml;

  // idle is the canonical "not initialized" state; runHandleNavigation checks
  // it to skip navigation after a reset.
  lifecycle = INITIAL_LIFECYCLE;
  trackedElementAwarenessKeys.clear();
  readyPromise = createReadyPromise();
  __currentRoomId = "";
  __currentHost = "";
  presenceFacade = null;
  pagePeople = null;
  // The facade is discarded here without unsubscribing its cursor-channel
  // subscriptions (unlike navigation, which re-attaches via setInner), so
  // clear the hub's subscriber set too — otherwise stale wrappers pointing at
  // the destroyed presence client survive into the next init.
  cursorPresenceHub.subscribers.clear();
  roomResetPromise = null;
  pendingRoomResetEpoch = null;
  // The next init starts from an empty doc, so it may read stored epochs again.
  resetEpochByRoom.clear();
  configuredOptions = null;
}

// Expose big variables to the window object for debugging purposes.
export const playhtml: PlayHTMLComponents = {
  init: initPlayHTML,
  configure: configurePlayHTML,
  get isLoading() {
    return isLifecycleLoading(lifecycle);
  },
  get ready() {
    return readyPromise;
  },
  handleNavigation: async function handleNavigation(): Promise<void> {
    if (!navigationController) return;
    await navigationController.trigger();
  },
  setupPlayElements: setupElements,
  setupPlayElement,
  removePlayElement,
  deleteElementData,
  setupPlayElementForTag,
  register: registerPlayElement,
  define: definePlayCapability,
  getHandle: createPlayElementHandle,
  get syncedStore() {
    return publicSyncedStore;
  },
  // Internal debugging handle for the v2 protocol path; not public API.
  get __v2Store() {
    return v2Store;
  },
  elementHandlers,
  dispatchPlayEvent,
  registerPlayEventListener,
  removePlayEventListener,
  get cursorClient() {
    return cursorClient;
  },
  get presence() {
    if (!presenceFacade) {
      throw new Error("playhtml.presence is not available before init()");
    }
    warnDeprecated("playhtml.presence", "playhtml.people");
    return presenceFacade;
  },
  get people() {
    if (!pagePeople) {
      throw new Error("playhtml.people is not available before init()");
    }
    return pagePeople;
  },
  get users() {
    if (!usersAPI) {
      throw new Error("playhtml.users is not available before init()");
    }
    return usersAPI;
  },
  // Filled after init
  get roomId() {
    return __currentRoomId;
  },
  get host() {
    return __currentHost;
  },
  createPageData,
  createPresenceRoom,
  listSharedElements: devListSharedElements,
};

/**
 * Performs any necessary setup for a playhtml TagType. Safe to call repeatedly.
 */
function maybeSetupTag(tag: TagType | string): void {
  if (tag === PAGE_TAG) {
    throw new Error(`"${PAGE_TAG}" is a reserved tag name for page-level data`);
  }

  if (elementHandlers.has(tag)) {
    return;
  }

  if (!hasRoomSynced(lifecycle)) {
    return;
  }

  if (!elementHandlers.has(tag)) {
    elementHandlers.set(tag, new Map<string, ElementHandler>());
  }

  if (!configuredOptions?.v2) {
    store.play[tag] ??= {};
  }
}

/**
 * Returns true if the given element is set up properly for the given tag, false otherwise.
 * Checks both built-in and custom (DOM element) validators, preferring the custom one.
 */
function isElementValidForTag(
  element: HTMLElement,
  tag: TagType | string,
): boolean {
  const registeredValidator =
    tag === TagType.CanPlay
      ? elementInitializersById.get(element.id)?.isValidElementForTag
      : undefined;
  if (registeredValidator) {
    return registeredValidator(element);
  }

  const customValidator = shouldReadElementPropsForTag(tag, element)
    ? (element as any).isValidElementForTag
    : undefined;
  if (typeof customValidator === "function") {
    return customValidator(element);
  }
  return (
    capabilitiesToInitializer[tag]?.isValidElementForTag?.(element) ?? true
  );
}

function describeElementForError(element: HTMLElement): string {
  const tagName = element.tagName.toLowerCase();
  const id = element.id ? `#${element.id}` : "";
  const classes = Array.from(element.classList)
    .map((className) => `.${className}`)
    .join("");

  return `<${tagName}${id}${classes}>`;
}

function reportDuplicateElementId(
  tag: TagType | string,
  elementId: string,
  existingElement: HTMLElement,
  duplicateElement: HTMLElement,
): void {
  console.error(
    `[playhtml] Duplicate element id "${elementId}" for ${tag}. Element IDs must be unique per capability tag because playhtml stores shared data by tag and ID. Keeping ${describeElementForError(existingElement)} and ignoring ${describeElementForError(duplicateElement)}.`,
    { existingElement, duplicateElement },
  );
}

function removeDisconnectedElementHandlerForReplacement(
  tag: TagType | string,
  elementId: string,
  replacementElement: HTMLElement,
): void {
  const existingHandler = elementHandlers.get(tag)?.get(elementId);
  if (
    !existingHandler ||
    existingHandler.element === replacementElement ||
    existingHandler.element.isConnected
  ) {
    return;
  }

  removePlayElement(existingHandler.element);
}

/**
 * The ids an element with a hashed id may already have data under for `tag`.
 * Empty when the element already has a record under its current id, or reads
 * its data from another page.
 */
async function getPreviousIdsForNewRecord(
  element: HTMLElement,
  tag: string,
  hashed: HashedElementId,
): Promise<string[]> {
  if (element.hasAttribute("data-source")) return [];
  if (element.id !== (await hashed.id)) return [];
  if (store.play[tag]?.[element.id] !== undefined) return [];
  return hashed.previousIds(tag);
}

/**
 * A plain copy of the data saved for `tag` under the first of `previousIds`
 * that has any, when the element has no record under `elementId` yet. Seeding
 * the new record with it carries the element's saved state over to its
 * current id. The earlier record is left in place.
 */
function findDataSavedUnderPreviousId(
  tag: string,
  elementId: string,
  previousIds: string[],
): unknown {
  const tagRecord = store.play[tag];
  if (!tagRecord || tagRecord[elementId] !== undefined) return undefined;
  for (const previousId of previousIds) {
    const saved = tagRecord[previousId];
    if (saved !== undefined) return cloneStoreValue(saved);
  }
  return undefined;
}

/**
 * Sets up a playhtml element to handle the given tag's capabilities.
 */
async function setupPlayElementForTag<T extends TagType | string>(
  element: HTMLElement,
  tag: T,
): Promise<void> {
  if (VERBOSE) {
    console.log(`Setting up playhtml element for tag ${tag}`);
  }

  if (!isElementValidForTag(element, tag)) {
    return;
  }

  if (!hasRoomSynced(lifecycle)) {
    return;
  }

  const setupDoc = doc;
  let hashed = findHashedElementId(element);
  if (!element.id) {
    // TODO: better way for unique ID here? but actually having it reversible is a nice property
    const selectorId = element.getAttribute("selector-id");
    if (selectorId) {
      const selectorIdx = selectorIdsToAvailableIdx.get(selectorId) ?? 0;

      element.id = btoa(`${tag}-${selectorId}-${selectorIdx}`);
      selectorIdsToAvailableIdx.set(selectorId, selectorIdx + 1);
    } else {
      if (isDevMode()) warnHashedElementId(tag, element);
      const elementTags = getTagTypes().filter((tagType) =>
        element.hasAttribute(tagType),
      );
      if (!elementTags.includes(tag)) elementTags.push(tag);
      hashed = getHashedElementId(element, elementTags, {
        mark: markElementAsLoading,
        clear: markElementAsReady,
      });
      const hashedId = await hashed.id;
      if (!element.id) element.id = hashedId;
    }
  }
  // Looked up on every setup, not only when the id is first assigned: after a
  // move to another room, or for a capability added later, the element keeps
  // its id but has no record under it yet.
  const previousElementIds = hashed
    ? await getPreviousIdsForNewRecord(element, tag, hashed)
    : [];
  // The room changed while the id was hashed. Its own setup pass covers this
  // element; seeding data before that room syncs could replace its records.
  if (doc !== setupDoc) return;
  const elementId = getIdForElement(element);

  if (!elementId && element.hasAttribute("data-source")) {
    console.error(
      `[playhtml] Ignoring an element with an invalid data-source "${element.getAttribute("data-source")}". Use the form data-source="domain/path#elementId".`,
    );
    return;
  }

  if (!elementId) {
    console.error(
      `Element ${element} does not have an acceptable ID. Please add an ID to the element to register it as a playhtml element.`,
    );
    return;
  }

  maybeSetupTag(tag);
  const tagElementHandlers = elementHandlers.get(tag)!;
  removeDisconnectedElementHandlerForReplacement(tag, elementId, element);

  const elementInitializerInfo = getElementInitializerInfoForElement(
    tag,
    element,
  );
  if (!isCorrectElementInitializer(elementInitializerInfo)) {
    const initializerIssues = getElementInitializerValidationIssues(
      elementInitializerInfo,
    );
    console.error(
      `Element ${elementId} does not have proper info to initialize a playhtml element. Missing or invalid initializer properties: ${initializerIssues.join(", ")}. Please refer to https://github.com/spencerc99/playhtml#can-play for troubleshooting help.`,
    );
    return;
  }

  const elementData = createPlayElementData(
    element,
    tag as TagType,
    elementInitializerInfo,
    elementId,
    findDataSavedUnderPreviousId(tag, elementId, previousElementIds),
  );
  const existingHandler = tagElementHandlers.get(elementId);
  if (existingHandler) {
    if (existingHandler.element !== element) {
      reportDuplicateElementId(
        tag,
        elementId,
        existingHandler.element,
        element,
      );
      return;
    }

    existingHandler.reinitializeElementData(elementData);
    applySharedElementDataToHandler(tag as string, elementId, existingHandler);
    // ensure observer is attached
    attachSyncedStoreObserver(tag as string, elementId);
    return;
  } else {
    let wroteDataOnMount = false;
    const { onChange } = elementData;
    elementData.onChange = (newData) => {
      wroteDataOnMount = true;
      onChange(newData);
    };
    const handler = new ElementHandler(elementData, {
      getUsers: getElementUsers,
      getMe: getElementMe,
      onPresenceChange: () => notifyElementPresenceListeners(elementId),
      ...(tag === TagType.CanMirror
        ? { scheduleSetupDataWrite: (write) => canMirrorDataQueue.queue(write) }
        : {}),
    });
    tagElementHandlers.set(elementId, handler);
    // Nothing observes the record until setup finishes, so draw what onMount wrote.
    if (wroteDataOnMount) {
      applySharedElementDataToHandler(tag as string, elementId, handler);
    }
    // View handlers can emit capability descendants (mount points for
    // `define`d capabilities / `register`ed ids). Bind the current children and
    // re-bind only when the subtree's child structure changes (observer-driven,
    // so a ticking view doesn't re-scan every frame).
    if (elementInitializerInfo.view) {
      handler.onAfterRender = setupViewDescendants;
      handler.observeDescendants();
    }
    if (tag === TagType.CanMirror) {
      setupPlayElementDescendants(element);
    }
  }

  const initialAwareness = elementAwarenessClient?.getAwareness(tag, elementId);
  if (initialAwareness) {
    tagElementHandlers
      .get(elementId)
      ?.updateAwareness(initialAwareness.array, initialAwareness.byStableId);
  } else {
    elementData.triggerAwarenessUpdate?.();
  }
  // Set up the common classes for affected elements.
  element.classList.add(`__playhtml-element`);
  element.style.setProperty("--jiggle-delay", `${Math.random().toFixed(2)}s`);

  attachSyncedStoreObserver(tag as string, elementId);
}

function applySharedElementDataToHandler(
  tag: string,
  elementId: string,
  handler: ElementHandler,
): boolean {
  const isV2 = Boolean(configuredOptions?.v2);
  const proxy = isV2
    ? v2Store?.getSnapshot().state[tag]?.[elementId]
    : store.play[tag]?.[elementId];
  if (proxy === undefined) return false;

  // Push a plain snapshot into the handler for stable rendering.
  // @ts-ignore private usage intended
  handler.__data = isV2 ? cloneJson(proxy) : cloneStoreValue(proxy);
  if (tag === TagType.CanMirror) {
    setupPlayElementDescendants(handler.element);
  }
  return true;
}

type ElementRecordObserver = (() => void) & { target?: unknown };

function detachElementObserver(key: string): void {
  const existing = yObserverByKey.get(key) as ElementRecordObserver | undefined;
  if (!existing) return;
  (existing.target as any)?.unobserveDeep?.(existing);
  yObserverByKey.delete(key);
}

// Y.Maps already watched for replaced child records, so each gets one observer.
const watchedRecordParents = new WeakSet<object>();

/**
 * When two clients create the same record (a tag map or an element record)
 * before seeing each other's, the Yjs merge keeps only one. The losing client
 * still holds a proxy and deep observer on its discarded copy. Watch the parent
 * maps and re-point affected elements at the surviving record.
 */
function watchElementRecordReplacement(tag: string): void {
  watchPlayMapReplacement();
  const tagMap = getYjsValue(store.play[tag]) as YMap<unknown> | undefined;
  if (tagMap && !watchedRecordParents.has(tagMap)) {
    watchedRecordParents.add(tagMap);
    tagMap.observe((event) => {
      // A tag map discarded by a merge can still fire; only the live one counts.
      if (getYjsValue(store.play[tag]) !== tagMap) return;
      for (const elementId of event.keysChanged) {
        rebindElementRecord(tag, elementId);
      }
    });
  }
}

/** Watches the root `play` map for replaced tag maps (including page data). */
function watchPlayMapReplacement(): void {
  const playMap = getYjsValue(store.play) as YMap<unknown> | undefined;
  if (!playMap || watchedRecordParents.has(playMap)) return;
  watchedRecordParents.add(playMap);
  playMap.observe((event) => {
    for (const changedTag of event.keysChanged) {
      if (changedTag === PAGE_TAG) {
        rebindPageDataChannels(getPageDataDeps());
        continue;
      }
      const handlers = elementHandlers.get(changedTag);
      if (!handlers) continue;
      for (const elementId of handlers.keys()) {
        rebindElementRecord(changedTag, elementId, { restoreMissing: true });
      }
    }
  });
}

/**
 * Points an element at its live record. With `restoreMissing`, used when the
 * whole tag map was replaced, an element whose id is absent from the winning
 * map is written back from its local data: its record was only discarded by
 * the merge, not deleted by anyone. Not used for single-key changes, where a
 * missing record means another client deleted it.
 */
function rebindElementRecord(
  tag: string,
  elementId: string,
  { restoreMissing = false }: { restoreMissing?: boolean } = {},
): void {
  const handler = elementHandlers.get(tag)?.get(elementId);
  if (!handler) return;
  const tagRecord = store.play[tag];
  if (
    restoreMissing &&
    tagRecord !== undefined &&
    tagRecord[elementId] === undefined &&
    handler.data !== undefined &&
    canWriteElementData(handler.element)
  ) {
    doc.transact(() => {
      tagRecord[elementId] = clonePlain(handler.data);
    });
  }
  const record = tagRecord?.[elementId];
  if (record === undefined) return;
  const key = `${tag}:${elementId}`;
  const observed = (
    yObserverByKey.get(key) as ElementRecordObserver | undefined
  )?.target;
  if (observed === getYjsValue(record)) return;
  if (!proxyByTagAndId.has(tag)) proxyByTagAndId.set(tag, new Map());
  proxyByTagAndId.get(tag)!.set(elementId, record);
  attachSyncedStoreObserver(tag, elementId);
  applySharedElementDataToHandler(tag, elementId, handler);
}

function attachSyncedStoreObserver(tag: string, elementId: string) {
  const key = `${tag}:${elementId}`;
  const tagHandlers = elementHandlers.get(tag);
  if (!tagHandlers) return;
  const handler = tagHandlers.get(elementId);
  if (!handler) return;

  if (configuredOptions?.v2) {
    v2ElementUnsubscribeByKey.get(key)?.();
    const pendingFrame = v2ElementApplyFrameByKey.get(key);
    if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
    v2ElementApplyFrameByKey.delete(key);
    v2ElementLocalApplyQueued.delete(key);
    v2ElementLocalCopy.delete(key);
    if (!v2Store) return;
    const unsubscribe = v2Store.subscribe(tag, elementId, () => {
      // A local write must be readable in the same tick: drag math reads
      // `data` right after `setData`, and a frame-stale base means movement
      // never accumulates. Update the handler's state silently now; the
      // render (and React notification) still happens on the batched frame,
      // which also avoids re-entrant write-backs during the mutation.
      if (v2Store?.isNotifyingLocalMutation()) {
        const value = v2Store.getSnapshot().state[tag]?.[elementId];
        if (value !== undefined) {
          // @ts-ignore private usage intended
          const copy = cloneJson(value);
          handler.__dataSilent = copy;
          v2ElementLocalCopy.set(key, { source: value, copy });
        }
        // The writer's own change renders as soon as the write finishes, so
        // a click is not held back a frame. Running after the write, never
        // during it, is what keeps this free of re-entrant write-backs.
        if (v2ElementLocalApplyQueued.has(key)) return;
        v2ElementLocalApplyQueued.add(key);
        queueMicrotask(() => {
          if (!v2ElementLocalApplyQueued.delete(key)) return;
          const pendingRemoteFrame = v2ElementApplyFrameByKey.get(key);
          if (pendingRemoteFrame !== undefined) {
            cancelAnimationFrame(pendingRemoteFrame);
            v2ElementApplyFrameByKey.delete(key);
          }
          // The copy made during the write is still current unless another
          // update landed since, so the render can use it instead of copying
          // the element a second time.
          const local = v2ElementLocalCopy.get(key);
          v2ElementLocalCopy.delete(key);
          if (
            local !== undefined &&
            local.source === v2Store?.getSnapshot().state[tag]?.[elementId] &&
            local.copy === handler.data
          ) {
            // @ts-ignore private usage intended
            handler.__data = local.copy;
            if (tag === TagType.CanMirror) {
              setupPlayElementDescendants(handler.element);
            }
            return;
          }
          applySharedElementDataToHandler(tag, elementId, handler);
        });
        return;
      }
      if (v2ElementApplyFrameByKey.has(key)) return;
      const frame = requestAnimationFrame(() => {
        v2ElementApplyFrameByKey.delete(key);
        applySharedElementDataToHandler(tag, elementId, handler);
      });
      v2ElementApplyFrameByKey.set(key, frame);
    });
    v2ElementUnsubscribeByKey.set(key, unsubscribe);
    return;
  }

  watchElementRecordReplacement(tag);

  const yVal = getYjsValue(store.play[tag]?.[elementId]);
  if (!yVal || typeof (yVal as any).observeDeep !== "function") return;
  detachElementObserver(key);
  let scheduled = false;
  const observer: ElementRecordObserver = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      // Shared data is about to be drawn over the DOM, so save this visitor's
      // pending edits first or they'd be overwritten and lost.
      if (tag === TagType.CanMirror) canMirrorDataQueue.flush();
      if (!applySharedElementDataToHandler(tag, elementId, handler)) return;
      // Mark that this shared reference has received data
      sharedUpdateSeen.add(key);
      // Debug: log updates for shared elements
      if (VERBOSE) {
        console.log(
          `[PLAYHTML] updated shared element ${tag}:${elementId} via SyncedStore observer`,
        );
      }
    });
  };
  observer.target = yVal;
  // @ts-ignore
  (yVal as any).observeDeep(observer);
  yObserverByKey.set(key, observer);

  if (configuredOptions?.developmentMode) {
    // Dev hydration warning for shared references
    const el = handler.element;
    if (el && el.hasAttribute && el.hasAttribute("data-source")) {
      if (!sharedHydrationTimers.has(key)) {
        const timeoutId = window.setTimeout(() => {
          if (!sharedUpdateSeen.has(key)) {
            console.warn(
              `[playhtml] Shared reference ${tag}:${elementId} has not received data. Check data-source and source availability.`,
            );
          }
          sharedHydrationTimers.delete(key);
        }, 3000);
        sharedHydrationTimers.set(key, timeoutId);
      }
    }
  }
}

// TODO: make async and run it after synced
function setupPlayElement(
  element: Element,
  { ignoreIfAlreadySetup }: { ignoreIfAlreadySetup?: boolean } = {},
) {
  // Prevent invalid configuration: element cannot be both a source and a consumer
  if (
    (element as HTMLElement).hasAttribute?.("data-source") &&
    (element as HTMLElement).hasAttribute?.("shared")
  ) {
    const id = (element as HTMLElement).id || "<no-id>";
    console.error(
      `[playhtml] Element ${id} has both 'data-source' and 'shared'. Ignoring. A single element cannot be both a consumer and a source.`,
    );
    return;
  }
  if (
    ignoreIfAlreadySetup &&
    Array.from(elementHandlers.values()).some((handlers) =>
      handlers.has(element.id),
    )
  ) {
    return;
  }

  if (!isHTMLElement(element)) {
    console.log(`Element ${element.id} not an HTML element. Ignoring.`);
    return;
  }

  // Check for data-source attribute and handle dynamic discovery
  if (element.hasAttribute("data-source")) {
    handleNewSharedReference(element);
  }

  // Check for shared attribute and register as shared element
  if (element.hasAttribute("shared")) {
    handleNewSharedElement(element);
  }

  // Handle loading state for dynamically added elements
  const tags = new Set(
    getTagTypes().filter((tag) => element.hasAttribute(tag)),
  );
  if (element.id && elementInitializersById.has(element.id)) {
    tags.add(TagType.CanPlay);
  }

  if (tags.size > 0) {
    if (hasRoomSynced(lifecycle)) {
      // If already synced, element will be ready immediately
      markElementAsReady(element);
    } else {
      // If not synced yet, element should start loading
      markElementAsLoading(element);
    }
  }

  void Promise.all(
    Array.from(tags).map((tag) => setupPlayElementForTag(element, tag)),
  );
}

function setupPlayElementDescendants(element: HTMLElement): void {
  const descendants = new Set<HTMLElement>();
  const currentDescendants = new Map<string, HTMLElement>();
  for (const tag of getTagTypes()) {
    element.querySelectorAll(`[${tag}]`).forEach((descendant) => {
      if (isHTMLElement(descendant)) {
        descendants.add(descendant);
        const descendantId = getIdForElement(descendant);
        if (descendantId) {
          currentDescendants.set(`${tag}:${descendantId}`, descendant);
        }
      }
    });
  }

  const previousDescendants = mirrorDescendantElementsByRoot.get(element);
  previousDescendants?.forEach((previousElement, key) => {
    if (currentDescendants.get(key) !== previousElement) {
      removePlayElement(previousElement);
    }
  });

  descendants.forEach((descendant) => {
    // Already bound on the last pass: re-apply its own shared data (this
    // root's update may have written a stale copy of its subtree) instead of
    // re-running full setup, which rebuilt every nested handler on every
    // update of the root.
    if (
      previousDescendants &&
      reapplyBoundDescendant(descendant, previousDescendants)
    ) {
      return;
    }
    setupPlayElement(descendant);
  });
  mirrorDescendantElementsByRoot.set(element, currentDescendants);
}

/**
 * Re-applies shared data to a descendant whose every tag was bound to this
 * same DOM element on the previous pass. Returns false when it needs a full
 * setup instead (new element, new tag, or a handler that went away).
 */
function reapplyBoundDescendant(
  descendant: HTMLElement,
  previousDescendants: Map<string, HTMLElement>,
): boolean {
  const descendantId = getIdForElement(descendant);
  if (!descendantId) return false;
  const bound: Array<[string, ElementHandler]> = [];
  for (const tag of getTagTypes()) {
    if (!descendant.hasAttribute(tag)) continue;
    if (previousDescendants.get(`${tag}:${descendantId}`) !== descendant) {
      return false;
    }
    const handler = elementHandlers.get(tag)?.get(descendantId);
    if (!handler || handler.element !== descendant) return false;
    bound.push([tag, handler]);
  }
  if (bound.length === 0) return false;
  for (const [tag, handler] of bound) {
    applySharedElementDataToHandler(tag, descendantId, handler);
  }
  return true;
}

/**
 * Removes the element handler for a DOM element from local state.
 * This unregisters the element but preserves all shared collaborative data.
 * Use this when a DOM element is removed/unmounted but you want to keep the data.
 *
 * @param element - The DOM element to unregister
 */
function removePlayElement(element: Element | null) {
  if (!element || !element.id) {
    return;
  }

  const elementId = getIdForElement(element as HTMLElement);
  if (!elementId) {
    return;
  }

  for (const [tag, tagElementHandler] of elementHandlers) {
    const handler = tagElementHandler.get(elementId);
    if (!handler || handler.element !== element) {
      continue;
    }

    const key = `${tag}:${elementId}`;
    if (configuredOptions?.v2) {
      v2ElementUnsubscribeByKey.get(key)?.();
      v2ElementUnsubscribeByKey.delete(key);
      const pendingFrame = v2ElementApplyFrameByKey.get(key);
      if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
      v2ElementApplyFrameByKey.delete(key);
      v2ElementLocalApplyQueued.delete(key);
      v2ElementLocalCopy.delete(key);
    } else {
      detachElementObserver(key);
    }
    sharedUpdateSeen.delete(key);
    const timerId = sharedHydrationTimers.get(key);
    if (timerId !== undefined) {
      clearTimeout(timerId);
      sharedHydrationTimers.delete(key);
    }
    // Run onMount cleanup (rAF loops, timers, event listeners) and disconnect
    // the descendant observer so view elements don't leak after removal.
    handler.destroy?.();
    elementAwarenessClient?.removeLocalAwareness(tag, elementId);
    tagElementHandler.delete(elementId);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// Programmatic registration (`register` / `define`) + `view`
// ───────────────────────────────────────────────────────────────────────────

/**
 * Handle returned by `playhtml.register`, and by `playhtml.getHandle` for any
 * bound element. Reads/writes resolve the live handler lazily, so a handle
 * obtained before the element binds still works once it does.
 *
 */
export interface PlayElementHandle<T = any, U = any, V = any> {
  id: string;
  /** The bound DOM element, or null until it exists and binds. */
  getElement(): HTMLElement | null;
  /** Current shared data. Do not mutate it directly — mutations are not synced and may corrupt state; write via setData. */
  getData(): T | undefined;
  setData(next: T | ((draft: T) => void)): void;
  setLocalData(next: U | ((draft: U) => void)): void;
  /**
   * Everyone with presence on this element (including you), in join order.
   * Each person's `presence` is their value for this element. Empty until the
   * element binds.
   */
  readonly everyone: ElementPerson<V>[];
  /** You, with your presence on this element in `me.presence` (undefined until it binds). */
  readonly me: Person<V | undefined>;
  /**
   * Sets your presence on this element: the whole value, or a function that
   * edits a copy of your current value (like `setData`).
   */
  setMyPresence(next: V | ((draft: V) => V | void)): void;
  /**
   * Calls back with `everyone` now and whenever someone's presence on this
   * element changes, or someone joins or leaves it. Pass a key or a list of
   * keys first to fire only when those keys change. Works before the element
   * binds.
   */
  onEveryoneChange(
    callback: (everyone: ElementPerson<V>[]) => void,
  ): () => void;
  onEveryoneChange(
    keys: PresenceKeys,
    callback: (everyone: ElementPerson<V>[]) => void,
  ): () => void;
  /** @deprecated Use `setMyPresence`. */
  setLive(next: V): void;
  /** @deprecated Use `setMyPresence`. */
  setMyAwareness(next: V): void;
  /** Re-run the view now (for clock-driven views). No-op without a view. */
  requestUpdate(): void;
  /** Detach the handler (shared data is preserved) and drop the registration. */
  unregister(): void;
}

/**
 * Enforces initializer invariants before register/define stores a capability.
 */
function validateRegisteredInitializer(
  name: string,
  init: ElementInitializer,
): void {
  if (init.update && init.updateElement) {
    throw new Error(
      `[playhtml] "${name}" defines both \`update\` and \`updateElement\`. Pick one imperative renderer.`,
    );
  }
  const presenceDefaults = (
    ["defaultPresence", "live", "myDefaultAwareness"] as const
  ).filter((key) => init[key] !== undefined);
  if (presenceDefaults.length > 1) {
    throw new Error(
      `[playhtml] "${name}" defines ${presenceDefaults.map((key) => `\`${key}\``).join(" and ")}. Pick one presence default (\`defaultPresence\`).`,
    );
  }
  if (init.myDefaultAwareness !== undefined)
    warnDeprecated("myDefaultAwareness", "defaultPresence");
  if (init.updateElement) warnDeprecated("updateElement", "update");
  if (init.updateElementAwareness)
    warnDeprecated("updateElementAwareness", "update");
  if (init.view && (init.update || init.updateElement)) {
    throw new Error(
      `[playhtml] "${name}" defines both \`view\` and an imperative update renderer. They are mutually exclusive. Pick one.`,
    );
  }
  if (init.view && (init.onClick || init.onDrag || init.onDragStart)) {
    throw new Error(
      `[playhtml] "${name}" defines \`view\` alongside an element event handler (onClick/onDrag/onDragStart). ` +
        `In view mode, attach events inside the template (e.g. \`@click=\${...}\`) instead.`,
    );
  }
  // Shared data must be an object (or a factory returning one), never a bare
  // primitive. An object shape stays robust as the data evolves — you can add
  // fields without a migration, where `defaultData: 0` can't grow.
  if (
    init.defaultData !== undefined &&
    typeof init.defaultData !== "function" &&
    (typeof init.defaultData !== "object" || init.defaultData === null)
  ) {
    throw new Error(
      `[playhtml] "${name}" has a non-object \`defaultData\`. Use an object ` +
        `(e.g. \`{ count: 0 }\`) so the shape can grow without a data migration.`,
    );
  }
  const issues = getElementInitializerValidationIssues(init);
  if (issues.length > 0) {
    throw new Error(
      `[playhtml] "${name}" has an invalid initializer: ${issues.join(", ")}.`,
    );
  }
}

/**
 * Finds the live handler for an element id. An element can carry several
 * capabilities at once, all sharing one id, so pass the capability tag (e.g.
 * "can-toggle") to disambiguate. Without a tag, prefers the can-play handler
 * and otherwise returns the first match.
 */
function findHandlerForElementId(
  elementId: string,
  tag?: string,
): ElementHandler | undefined {
  if (tag !== undefined) {
    return elementHandlers.get(tag)?.get(elementId);
  }
  const canPlay = elementHandlers.get(TagType.CanPlay)?.get(elementId);
  if (canPlay) return canPlay;
  for (const [, map] of elementHandlers) {
    const handler = map.get(elementId);
    if (handler) return handler;
  }
  return undefined;
}

/**
 * Emits a development-only warning when a handle write lands on an element
 * that has not bound yet (wrong id, or the element does not exist). Writes are
 * dropped silently otherwise; reads stay quiet.
 */
function warnUnboundHandleWrite(method: string, elementId: string): void {
  if (!configuredOptions?.developmentMode) return;
  console.warn(
    `[playhtml] ${method}("${elementId}") — no bound element with that id yet; the write was dropped. ` +
      `Register/add the element first, or check the id.`,
  );
}

function createPlayElementHandle(
  elementId: string,
  tag?: string,
): PlayElementHandle {
  return {
    id: elementId,
    getElement: () => document.getElementById(elementId),
    getData: () => findHandlerForElementId(elementId, tag)?.data,
    setData: (next) => {
      const handler = findHandlerForElementId(elementId, tag);
      if (!handler) return warnUnboundHandleWrite("setData", elementId);
      handler.setData(next);
    },
    setLocalData: (next) => {
      const handler = findHandlerForElementId(elementId, tag);
      if (!handler) return warnUnboundHandleWrite("setLocalData", elementId);
      handler.setLocalData(next);
    },
    get everyone() {
      return findHandlerForElementId(elementId, tag)?.getEveryone() ?? [];
    },
    get me() {
      return getElementMe(
        findHandlerForElementId(elementId, tag)?.selfAwareness,
      );
    },
    setMyPresence: (next) => {
      const handler = findHandlerForElementId(elementId, tag);
      if (!handler) return warnUnboundHandleWrite("setMyPresence", elementId);
      handler.setMyPresence(next);
    },
    onEveryoneChange: (
      first: PresenceKeys | ((everyone: ElementPerson<any>[]) => void),
      second?: (everyone: ElementPerson<any>[]) => void,
    ) => {
      const callback = (second ?? first) as (
        everyone: ElementPerson<any>[],
      ) => void;
      const keys = second
        ? typeof first === "string"
          ? [first]
          : Array.from(first as readonly string[])
        : null;
      const select = (presence: unknown) => {
        if (!keys) return presence;
        if (presence === null || typeof presence !== "object") return presence;
        return keys.map(
          (key) => (presence as Record<string, unknown>)[key] ?? null,
        );
      };
      let lastFingerprint: string | null = null;
      const listener = () => {
        const everyone =
          findHandlerForElementId(elementId, tag)?.getEveryone() ?? [];
        const next = presenceFingerprint(
          everyone.map((person) => [
            person.pid,
            person.name,
            person.color,
            select(person.presence),
          ]),
        );
        if (next === lastFingerprint) return;
        if (safeInvoke(() => callback(everyone), "element people subscriber")) {
          lastFingerprint = next;
        }
      };
      let listeners = elementPresenceListeners.get(elementId);
      if (!listeners) {
        listeners = new Set();
        elementPresenceListeners.set(elementId, listeners);
      }
      listeners.add(listener);
      listener();
      return () => {
        listeners!.delete(listener);
        if (listeners!.size === 0) elementPresenceListeners.delete(elementId);
      };
    },
    setLive: (next) => {
      const handler = findHandlerForElementId(elementId, tag);
      if (!handler) return warnUnboundHandleWrite("setLive", elementId);
      handler.replaceMyPresence(next);
    },
    setMyAwareness: (next) => {
      warnDeprecated("setMyAwareness", "setMyPresence");
      const handler = findHandlerForElementId(elementId, tag);
      if (!handler) return warnUnboundHandleWrite("setMyAwareness", elementId);
      handler.replaceMyPresence(next);
    },
    requestUpdate: () => {
      const handler = findHandlerForElementId(elementId, tag);
      if (!handler) return warnUnboundHandleWrite("requestUpdate", elementId);
      handler.requestUpdate();
    },
    unregister: () => {
      const boundElement = findHandlerForElementId(elementId, tag)?.element;
      elementInitializersById.delete(elementId);
      if (elementInitializersById.size === 0) {
        disconnectRegisteredElementObserver();
      }
      const element = boundElement ?? document.getElementById(elementId);
      if (element) removePlayElement(element);
    },
  };
}

/**
 * Registers a `view`/`update` initializer for a single element by id or
 * DOM reference. Callable before or after `init()`. An id registration binds
 * once the element exists; an element registration binds the provided node.
 * Returns a handle for reads/writes from outside the view.
 */
function registerPlayElement<T = any, U = any, V = any>(
  elementId: string,
  init: ElementInitializer<T, U, V>,
): PlayElementHandle<T, U, V>;
function registerPlayElement<T = any, U = any, V = any>(
  element: HTMLElement,
  init: ElementInitializer<T, U, V>,
): PlayElementHandle<T, U, V>;
function registerPlayElement<T = any, U = any, V = any>(
  elementOrId: string | Element,
  init: ElementInitializer<T, U, V>,
): PlayElementHandle<T, U, V> {
  let element: HTMLElement | null;
  let elementId: string;
  if (typeof elementOrId === "string") {
    elementId = elementOrId;
    element = document.getElementById(elementId);
  } else {
    if (!isHTMLElement(elementOrId)) {
      throw new Error(
        "[playhtml] register(element, initializer) requires an HTML element.",
      );
    }
    if (!elementOrId.id) {
      throw new Error(
        "[playhtml] register(element, initializer) requires an element with a non-empty id.",
      );
    }
    element = elementOrId;
    elementId = element.id;
  }

  validateRegisteredInitializer(elementId, init as ElementInitializer);
  elementInitializersById.set(elementId, init as ElementInitializer);
  if (hasRoomSynced(lifecycle)) {
    observeRegisteredElements();
  }
  if (element && isHTMLElement(element)) {
    setupPlayElement(element);
  }
  if (
    configuredOptions?.developmentMode &&
    hasRoomSynced(lifecycle) &&
    !element
  ) {
    console.warn(
      `[playhtml] register("${elementId}") — no element with that id is in the DOM yet. ` +
        `It will bind automatically when the element appears.`,
    );
  }
  // register always binds via can-play, so scope the handle to that tag.
  return createPlayElementHandle(
    elementId,
    TagType.CanPlay,
  ) as PlayElementHandle<T, U, V>;
}

/**
 * Registers a reusable capability under an attribute name (e.g. "can-note").
 * Upgrades matching elements already in the DOM. Matching descendants rendered
 * by a view bind through the view's observer. The imperative counterpart of
 * `init({ extraCapabilities })`; other elements added later still use
 * `setupPlayElement`.
 *
 * @param capabilityName - The attribute name elements use to opt in (used in an
 *   attribute selector, e.g. `[can-note]`).
 */
function definePlayCapability<T = any, U = any, V = any>(
  capabilityName: string,
  init: ElementInitializer<T, U, V>,
): void {
  registerCapability(capabilityName, init as ElementInitializer);
}

function registerCapability(
  capabilityName: string,
  init: ElementInitializer,
): void {
  validateCapability(capabilityName, init);
  capabilitiesToInitializer[capabilityName] = init;
  // Upgrade any elements already on the page (no-op before init()).
  if (hasRoomSynced(lifecycle)) {
    const els = Array.from(
      document.querySelectorAll(`[${capabilityName}]`),
    ).filter(isHTMLElement);
    void Promise.all(
      els.map((el) => setupPlayElementForTag(el, capabilityName)),
    );
  }
}

function validateCapability(
  capabilityName: string,
  init: ElementInitializer,
): void {
  if (capabilityName === PAGE_TAG) {
    throw new Error(`"${PAGE_TAG}" is a reserved tag name for page-level data`);
  }
  if (capabilityName === TagType.CanPlay) {
    throw new Error(
      `[playhtml] "${TagType.CanPlay}" is reserved — use register(elementOrId, init) for single elements.`,
    );
  }
  if (Object.prototype.hasOwnProperty.call(TagTypeToElement, capabilityName)) {
    throw new Error(
      `[playhtml] "${capabilityName}" is a built-in capability and cannot be redefined.`,
    );
  }
  validateRegisteredInitializer(capabilityName, init);
}

/**
 * After a view renders, reconcile the capability descendants it produced —
 * mount points for `define`d capabilities or `register`ed ids. This is what
 * makes data-driven lists of collaborative children (e.g. a chat list
 * rendering `<div can-chat>` per room) work. Driven by a MutationObserver on
 * the view root (see ElementHandler.observeDescendants), so it runs when the
 * child structure changes — not on every render.
 *
 * Reconciliation, not just binding: newly-present descendants are bound, and
 * descendants this root previously bound that are now gone (a keyed list item
 * was removed) are torn down via removePlayElement — which runs their onMount
 * cleanup and disconnects their observers, so churning lists don't leak
 * handlers pointing at detached DOM. Shared data is preserved.
 */
const viewDescendants = new WeakMap<HTMLElement, Map<string, HTMLElement>>();

function setupViewDescendants(root: HTMLElement): void {
  const present = new Map<string, HTMLElement>();

  // Registered elements do not need a can-play attribute, so include matching
  // descendants by id before scanning capability attributes.
  for (const id of elementInitializersById.keys()) {
    if (id === root.id) continue;
    const element = document.getElementById(id);
    if (element && root.contains(element) && isHTMLElement(element)) {
      present.set(`${TagType.CanPlay}:${id}`, element);
    }
  }

  // Capability descendants present in this render, keyed by `tag:id`. The scan
  // is subtree-wide, so each view-root tracks its full descendant set
  // (including nested ones) — teardown below covers every depth.
  for (const tag of getTagTypes()) {
    const els = Array.from(root.querySelectorAll(`[${tag}]`)).filter(
      isHTMLElement,
    );
    for (const el of els) {
      if (el === root) continue;
      if (!el.id) {
        if (configuredOptions?.developmentMode) {
          console.warn(
            `[playhtml] a view rendered a "${tag}" element with no id; it won't bind. ` +
              `Give capability children a stable, unique id (key keyed lists by it).`,
          );
        }
        continue;
      }
      present.set(`${tag}:${el.id}`, el);
    }
  }

  for (const [key, element] of present) {
    const tag = key.slice(0, key.indexOf(":"));
    const existing = elementHandlers.get(tag)?.get(element.id);
    if (existing?.element === element) continue;
    void setupPlayElementForTag(element, tag);
  }

  // Tear down descendants this root bound previously that are gone now.
  const previous = viewDescendants.get(root);
  if (previous) {
    for (const [key, el] of previous) {
      if (!present.has(key)) {
        // removePlayElement runs the handler's destroy() (onMount cleanup +
        // observer disconnect) and preserves the shared data.
        removePlayElement(el);
      }
    }
  }
  viewDescendants.set(root, present);
}

/**
 * Completely deletes all shared collaborative data for an element.
 * This is a destructive operation that removes data across all clients.
 * This includes:
 * - SyncedStore data (store.play[tag][elementId])
 * - Observer subscriptions
 * - Element handlers
 *
 * Use this when you want to permanently delete an element's data.
 * For just removing a DOM element while keeping data, use removePlayElement instead.
 *
 * @param tag - The capability tag (e.g., "can-move", "can-toggle")
 * @param elementId - The element ID
 */
function deleteElementData(tag: string, elementId: string): void {
  if (!hasRoomSynced(lifecycle)) {
    console.warn(
      `[PLAYHTML] Cannot remove element data before sync: ${tag}:${elementId}`,
    );
    return;
  }

  const key = `${tag}:${elementId}`;

  if (configuredOptions?.v2) {
    if (!v2Store) {
      throw new Error("playhtml version 2 store is not connected");
    }
    if (
      findSharedReferencesOnPage().some(
        (reference) => reference.elementId === elementId,
      )
    ) {
      console.warn(
        `[PLAYHTML] Cannot remove data for ${key}: a shared element can only be deleted from the page that owns it`,
      );
      return;
    }
    v2ElementUnsubscribeByKey.get(key)?.();
    v2ElementUnsubscribeByKey.delete(key);
    const pendingFrame = v2ElementApplyFrameByKey.get(key);
    if (pendingFrame !== undefined) cancelAnimationFrame(pendingFrame);
    v2ElementApplyFrameByKey.delete(key);
    v2ElementLocalApplyQueued.delete(key);
    v2ElementLocalCopy.delete(key);
    const handler = elementHandlers.get(tag)?.get(elementId);
    handler?.destroy();
    elementHandlers.get(tag)?.delete(elementId);
    v2Store.deleteElement(tag, elementId);
    return;
  }

  // 1. Remove observer
  try {
    detachElementObserver(key);
  } catch (error) {
    console.warn(`[PLAYHTML] Failed to remove observer for ${key}:`, error);
  }

  // 2. Remove from SyncedStore
  const tagRecord = store.play[tag];
  if (tagRecord && elementId in tagRecord) {
    try {
      doc.transact(() => {
        delete tagRecord[elementId];
      });
    } catch (error) {
      console.warn(
        `[PLAYHTML] Failed to remove SyncedStore data for ${key}:`,
        error,
      );
    }
  }

  // 3. Remove from proxy cache
  const tagMap = proxyByTagAndId.get(tag);
  if (tagMap) {
    tagMap.delete(elementId);
    if (tagMap.size === 0) {
      proxyByTagAndId.delete(tag);
    }
  }

  // 4. Tear down and remove the element handler. Runs onMount cleanup (rAF
  // loops, timers, listeners) and disconnects the descendant observer so
  // nothing keeps writing to the deleted record.
  const tagElementHandlers = elementHandlers.get(tag);
  const handler = tagElementHandlers?.get(elementId);
  if (handler) {
    handler.destroy?.();
    elementAwarenessClient?.removeLocalAwareness(tag, elementId);
    tagElementHandlers!.delete(elementId);
  }

  // 5. Clean up shared reference tracking
  sharedUpdateSeen.delete(key);
  const timerId = sharedHydrationTimers.get(key);
  if (timerId !== undefined) {
    clearTimeout(timerId);
    sharedHydrationTimers.delete(key);
  }
}

function dispatchPlayEvent(message: EventMessage) {
  const { type } = message;
  if (!eventHandlers.has(type)) {
    console.error(`[playhtml] event "${type}" not registered.`);
    return;
  }

  sendPlayEvent(message);
}

/**
 * Registers the given event listener.
 * Returns a unique ID corresponding to the listener.
 */
// TODO: allow duplicates or not..
// duplicates are good for registering a lot of logic.. but why wouldn't you just put it all in one call?
// duplicates bad when you want to handle deduping the same logic, so this would be useful to expose one helper function in the react context
// to register a listener for a type and provide a callback and it returns you a function that triggers that event.
function registerPlayEventListener(
  type: string,
  event: Omit<PlayEvent, "type">,
): string {
  const id = String(eventCount++);

  eventHandlers.set(type, [
    ...(eventHandlers.get(type) ?? []),
    { type, ...event, id },
  ]);

  return id;
}

/**
 * Removes the event listener with the given type and id.
 */
function removePlayEventListener(type: string, id: string) {
  const handlers = eventHandlers.get(type);
  if (!handlers) {
    return;
  }

  const index = handlers.findIndex((handler) => handler.id === id);
  if (index === -1) {
    return;
  }

  // Replace the array rather than splicing it, so a dispatch already iterating
  // the previous array (a listener removing itself) still reaches the rest.
  const remaining = handlers.filter((handler) => handler.id !== id);
  if (remaining.length === 0) {
    eventHandlers.delete(type);
  } else {
    eventHandlers.set(type, remaining);
  }
}

export {
  TagType,
  TagTypeToElement,
  getIdForElement,
  CanDuplicateTo,
  CanMoveBounds,
  CanMoveBoundsMinVisible,
  CanMoveBoundsMinVisiblePx,
} from "@playhtml/common";

export type {
  ElementAwarenessEventHandlerData,
  ElementInitializer,
  ElementUser,
  PageDataChannel,
  PageDataSetter,
  PlayerIdentity,
  Cursor,
  CursorPresence,
  CursorEvents,
  CursorPresenceView,
  ElementPerson,
  ElementPresenceSetter,
  Me,
  PagePresence,
  People,
  Person,
  PersonCursor,
  PresenceKeys,
  PresenceRoom,
  PresenceView,
  User,
} from "@playhtml/common";

// Re-export a curated subset of lit-html for `view` authoring, so
// script-tag and module users can `import { html, repeat } from "playhtml"`.
// Intentionally NO `unsafeHTML` — auto-escaping of interpolated values is a
// core safety property of the view API.
export { html, svg, nothing } from "lit-html";
export { repeat } from "lit-html/directives/repeat.js";
export { classMap } from "lit-html/directives/class-map.js";
export { styleMap } from "lit-html/directives/style-map.js";
