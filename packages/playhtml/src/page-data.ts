// ABOUTME: Implements PageDataChannel — named persistent data channels
// ABOUTME: not tied to DOM elements, backed by existing SyncedStore/Yjs.

import type { PageDataChannel, PageDataSetter } from "@playhtml/common";
import { clonePlain, deepReplaceIntoProxy } from "@playhtml/common";
import { getYjsValue } from "@syncedstore/core";
import { cloneStoreValue } from "./utils";
import type * as Y from "yjs";
import { safeInvoke } from "./presence-utils";

const PAGE_TAG = "__page__";

export { PAGE_TAG };

interface PageDataDeps {
  ensureProxy: <T>(tag: string, id: string, defaultData: T) => T;
  // doc + store are read through getters so a channel handle held across a room
  // change (which recreates both) sees the CURRENT doc/store, not a stale one
  // captured at channel-creation time.
  getDoc: () => Y.Doc;
  getStorePlay: () => Partial<Record<string, Record<string, unknown>>>;
  proxyByTagAndId: Map<string, Map<string, any>>;
  yObserverByKey: Map<string, (...args: unknown[]) => void>;
  // Per-init-cycle tracking, scoped to avoid leaking across init() calls
  channelRefCounts: Map<string, number>;
  channelListeners: Map<string, Set<(data: any) => void>>;
  // What a channel reads as in a room that has nothing saved for it.
  channelDefaults: Map<string, unknown>;
  hasRoomSynced: () => boolean;
  // Writes made while a room loads, applied by refreshPageDataChannels.
  pendingWrites: Array<() => void>;
}

function pageDataObserverKey(name: string): string {
  return `${PAGE_TAG}:${name}`;
}

type PageDataObserver = ((...args: unknown[]) => void) & {
  target?: any;
  mode?: "deep" | "shallow";
  parentTarget?: any;
  parentObserver?: (...args: unknown[]) => void;
};

function applyPageDataUpdate<T>(data: PageDataSetter<T>, value: T): T {
  if (typeof data !== "function") return data as T;
  if (value !== null && typeof value === "object") {
    const result = (data as (draft: T) => T | void)(value);
    return result === null ? result : value;
  }
  return (data as (value: T) => T)(value);
}

function notifyPageDataListeners<T>(
  name: string,
  deps: PageDataDeps,
  listeners: Set<(data: T) => void>,
): void {
  if (listeners.size === 0) return;
  const currentProxy = deps.getStorePlay()[PAGE_TAG]?.[name];
  const plain = cloneStoreValue(
    currentProxy === undefined ? deps.channelDefaults.get(name) : currentProxy,
  ) as T;
  for (const cb of listeners) {
    safeInvoke(() => cb(plain), `page data "${name}" subscriber`);
  }
}

function detachPageDataObserver(name: string, deps: PageDataDeps): void {
  const observerKey = pageDataObserverKey(name);
  const observer = yObserverByKeyGet(deps, observerKey);
  if (!observer) return;
  if (observer.mode === "deep") observer.target?.unobserveDeep(observer);
  if (observer.mode === "shallow") observer.target?.unobserve(observer);
  observer.parentTarget?.unobserve(observer.parentObserver);
  deps.yObserverByKey.delete(observerKey);
}

function yObserverByKeyGet(
  deps: PageDataDeps,
  observerKey: string,
): PageDataObserver | undefined {
  return deps.yObserverByKey.get(observerKey) as PageDataObserver | undefined;
}

// Channels with a notification queued. Kept per channel, not per observer, so
// a write that also re-attaches the observer still notifies once.
const scheduledNotifications = new WeakSet<object>();

function attachPageDataObserver<T>(
  name: string,
  deps: PageDataDeps,
  listeners: Set<(data: T) => void>
): void {
  const { getStorePlay, yObserverByKey } = deps;
  const observerKey = pageDataObserverKey(name);
  if (yObserverByKey.has(observerKey)) return;
  const currentValue = getStorePlay()[PAGE_TAG]?.[name];
  const yVal = getYjsValue(currentValue);
  const notify = () => {
    if (scheduledNotifications.has(listeners)) return;
    scheduledNotifications.add(listeners);
    queueMicrotask(() => {
      scheduledNotifications.delete(listeners);
      notifyPageDataListeners(name, deps, listeners);
    });
  };
  if (yVal && typeof (yVal as any).observeDeep === "function") {
    const observer = notify as PageDataObserver;
    const pageData = getYjsValue(getStorePlay()[PAGE_TAG]);
    const parentObserver = ((event: { keysChanged?: Set<string> }) => {
      if (!event.keysChanged?.has(name)) return;
      notify();
      detachPageDataObserver(name, deps);
      attachPageDataObserver(name, deps, listeners);
    }) as PageDataObserver;
    observer.target = yVal;
    observer.mode = "deep";
    observer.parentTarget = pageData;
    observer.parentObserver = parentObserver;
    (yVal as any).observeDeep(observer);
    (pageData as any).observe(parentObserver);
    yObserverByKey.set(observerKey, observer);
    return;
  }

  const pageData = getYjsValue(getStorePlay()[PAGE_TAG]);
  if (!pageData || typeof (pageData as any).observe !== "function") return;
  const observer = ((event: { keysChanged?: Set<string> }) => {
    if (!event.keysChanged?.has(name)) return;
    notify();
    const nextValue = getStorePlay()[PAGE_TAG]?.[name];
    const nextYVal = getYjsValue(nextValue);
    if (nextYVal && typeof (nextYVal as any).observeDeep === "function") {
      detachPageDataObserver(name, deps);
      attachPageDataObserver(name, deps, listeners);
    }
  }) as PageDataObserver;
  observer.target = pageData;
  observer.mode = "shallow";
  (pageData as any).observe(observer);
  yObserverByKey.set(observerKey, observer);
}

/**
 * Re-attaches every open channel after the page-data map itself was replaced
 * (another client created it at the same moment and won the merge). The old
 * observers sit on the discarded map and would never fire again.
 */
export function rebindPageDataChannels(deps: PageDataDeps): void {
  for (const [name, listeners] of deps.channelListeners) {
    detachPageDataObserver(name, deps);
    deps.proxyByTagAndId.get(PAGE_TAG)?.delete(name);
    attachPageDataObserver(name, deps, listeners);
    notifyPageDataListeners(name, deps, listeners);
  }
}

export function refreshPageDataChannels(deps: PageDataDeps): void {
  for (const [name, listeners] of deps.channelListeners) {
    attachPageDataObserver(name, deps, listeners);
    notifyPageDataListeners(name, deps, listeners);
  }

  for (const write of deps.pendingWrites.splice(0)) {
    safeInvoke(write, "page data write");
  }
}

export function createPageDataChannel<T>(
  name: string,
  defaultValue: T,
  deps: PageDataDeps,
): PageDataChannel<T> {
  const {
    ensureProxy, getDoc, getStorePlay, proxyByTagAndId,
    channelRefCounts, channelListeners, channelDefaults, hasRoomSynced,
    pendingWrites,
  } = deps;
  // Read live each use so we follow a room-change store/doc swap.
  const storePlay = () => getStorePlay();
  const doc = () => getDoc();

  // Ensure the store entry and proxy exist
  storePlay()[PAGE_TAG] ??= {};
  ensureProxy<T>(PAGE_TAG, name, defaultValue);

  // Set up shared listener set for this channel if it doesn't exist
  if (!channelListeners.has(name)) {
    channelListeners.set(name, new Set());
    channelDefaults.set(name, defaultValue);
  }
  const listeners = channelListeners.get(name)!;

  // Track this handle's own listeners for cleanup
  const handleListeners = new Set<(data: T) => void>();

  // Attach a deep observer to the current Yjs value for this channel, wired to
  // notify `listeners`. No-op if one is already attached. Called when the first
  // handle opens the channel, and again if setData re-seeds the proxy after a
  // room change (otherwise the re-seeded value has no observer and onUpdate
  // goes silently dead for handles that survived the reset).
  function attachObserver(): void {
    attachPageDataObserver(name, deps, listeners);
  }

  const refCount = (channelRefCounts.get(name) ?? 0) + 1;
  channelRefCounts.set(name, refCount);

  // Ensure an observer is attached for this channel. attachObserver is
  // idempotent, so this is safe whether this is the first handle or a handle
  // re-opening a channel whose observer was detached by a room-change reset
  // (where refCount may already be > 1 from a sibling handle that survived).
  attachObserver();

  let destroyed = false;

  const channel: PageDataChannel<T> = {
    getData(): T {
      if (destroyed) throw new Error(`PageDataChannel "${name}" has been destroyed`);
      const value = storePlay()[PAGE_TAG]?.[name];
      return cloneStoreValue(value === undefined ? defaultValue : value) as T;
    },

    setData(data: PageDataSetter<T>): void {
      if (destroyed) throw new Error(`PageDataChannel "${name}" has been destroyed`);
      // A page-data map created before the room's own has arrived can win the
      // merge and discard every channel saved there, so hold the write.
      if (!hasRoomSynced()) {
        pendingWrites.push(() => {
          if (!destroyed) channel.setData(data);
        });
        return;
      }
      // Read the live value, not a cached proxy: another client creating this
      // channel at the same moment can replace the value in a merge.
      // If it's gone (e.g. a room change cleared page-data out from under this
      // still-alive handle), ensureProxy re-seeds the default into a fresh
      // value and attachObserver re-attaches the deep observer, wired to this
      // channel's preserved listener set — so the handle keeps both writing AND
      // notifying after the reset.
      let currentProxy = storePlay()[PAGE_TAG]?.[name] as T | undefined;
      if (currentProxy === undefined) {
        currentProxy = ensureProxy<T>(PAGE_TAG, name, defaultValue) as T;
        attachObserver();
      } else {
        proxyByTagAndId.get(PAGE_TAG)?.set(name, currentProxy);
      }
      const proxy = currentProxy;
      const isObjectRoot = proxy !== null && typeof proxy === "object";
      const currentValue = isObjectRoot
        ? proxy
        : storePlay()[PAGE_TAG]?.[name] as T;
      let nextValue = currentValue;
      if (typeof data === "function" && isObjectRoot) {
        doc().transact(() => {
          nextValue = applyPageDataUpdate<T>(data, proxy);
        });
        if (nextValue === proxy) return;
      } else {
        nextValue = applyPageDataUpdate(data, currentValue);
      }

      if (
        isObjectRoot && nextValue !== null && typeof nextValue === "object" &&
        Array.isArray(proxy) === Array.isArray(nextValue)
      ) {
        doc().transact(() => {
          deepReplaceIntoProxy(proxy, nextValue);
        });
        return;
      }

      doc().transact(() => {
        storePlay()[PAGE_TAG] ??= {};
        storePlay()[PAGE_TAG]![name] = clonePlain(nextValue);
        proxyByTagAndId.get(PAGE_TAG)?.set(name, storePlay()[PAGE_TAG]![name]);
      });
    },

    onUpdate(callback: (data: T) => void): () => void {
      if (destroyed) throw new Error(`PageDataChannel "${name}" has been destroyed`);
      listeners.add(callback);
      handleListeners.add(callback);
      return () => {
        listeners.delete(callback);
        handleListeners.delete(callback);
      };
    },

    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      for (const cb of handleListeners) {
        listeners.delete(cb);
      }
      handleListeners.clear();

      const remaining = (channelRefCounts.get(name) ?? 1) - 1;
      channelRefCounts.set(name, remaining);

      if (remaining <= 0) {
        channelRefCounts.delete(name);
        channelListeners.delete(name);
        channelDefaults.delete(name);

        detachPageDataObserver(name, deps);

        const tagMap = proxyByTagAndId.get(PAGE_TAG);
        if (tagMap) {
          tagMap.delete(name);
        }
      }
    },
  };
  return channel;
}
