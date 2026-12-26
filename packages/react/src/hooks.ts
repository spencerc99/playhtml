// ABOUTME: Custom React hooks for playhtml functionality
// ABOUTME: People, cursor, page-data, and presence-room hooks that safely no-op pre-sync

import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type * as React from "react";
import { PlayContext, PRE_SYNC_ME } from "./PlayProvider";
import playhtml from "./playhtml-singleton";
import { isEditingText } from "./utils";
import {
  CursorPresenceView,
  PageDataChannel,
  PageDataSetter,
  Person,
  PlayerIdentity,
  PresenceKeys,
  PresenceRoom,
  PresenceView,
  User,
} from "playhtml";
import type { CursorZoneOptions } from "playhtml";

type SelectedPresenceView<
  Channel extends string,
  Payload extends Record<string, unknown>,
> = PresenceView<Partial<Record<Channel, Payload>>>;
type SelectedPresences<
  Channel extends string,
  Payload extends Record<string, unknown>,
> = Map<string, SelectedPresenceView<Channel, Payload>>;

function warnPreInit(call: string): void {
  console.warn(`[@playhtml/react] ${call} called before init — ignored.`);
}

function usePlayhtmlSubscription<T>(
  isLoading: boolean,
  initialValue: () => T,
  subscribe: (setValue: (value: T) => void) => void | (() => void),
  dependencies: React.DependencyList,
): T {
  const [value, setValue] = useState<T>(initialValue);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    setValue(initialValue());
    if (isLoading) return;
    // A router can change the URL in the same commit that mounts the next
    // page. playhtml is then already loading that page's room while this
    // render still saw the previous one as ready, so wait for the new room.
    if (playhtml.isLoading) {
      let cancelled = false;
      void playhtml.ready.then(
        () => {
          if (!cancelled) setRetryCount((count) => count + 1);
        },
        () => {},
      );
      return () => {
        cancelled = true;
      };
    }
    return subscribe(setValue);
  }, [isLoading, retryCount, ...dependencies]);

  return value;
}

function identityEquals(
  a: PlayerIdentity | null,
  b: PlayerIdentity | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.publicKey === b.publicKey &&
    a.name === b.name &&
    a.createdAt === b.createdAt &&
    a.playerStyle.cursorStyle === b.playerStyle.cursorStyle &&
    a.playerStyle.colorPalette.length === b.playerStyle.colorPalette.length &&
    a.playerStyle.colorPalette.every(
      (color, i) => color === b.playerStyle.colorPalette[i],
    )
  );
}

function isPresenceRoomNotReadyError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === "playhtml.createPresenceRoom is not available before init()"
  );
}

/**
 * @deprecated Use `usePeople("cursor")` and read `person.presence.cursor`.
 *
 * Cursor presences from the playhtml context, as a Map of pid -> CursorPresenceView.
 */
export function useCursorPresences(): Map<string, CursorPresenceView> {
  const { isLoading } = useContext(PlayContext);
  return usePlayhtmlSubscription(
    isLoading,
    () => new Map(),
    (setPresences) => {
      const client = playhtml.cursorClient;
      if (!client) return;
      setPresences(client.getCursorPresences());
      return client.onCursorPresencesChange((next) => setPresences(new Map(next)));
    },
    [],
  );
}

/**
 * Register an element as a cursor zone. When the local user's cursor enters
 * this element, other clients see the cursor positioned relative to their
 * own copy of the same element (matched by element id).
 */
export function useCursorZone(
  ref: React.RefObject<HTMLElement | null>,
  options?: CursorZoneOptions,
): void {
  const { registerCursorZone, unregisterCursorZone } = useContext(PlayContext);

  useEffect(() => {
    const element = ref.current;
    if (!element || !element.id) return;
    const elementId = element.id;

    registerCursorZone(element, options);

    return () => {
      unregisterCursorZone(elementId);
    };
  }, [ref, options, registerCursorZone, unregisterCursorZone]);
}

/**
 * @deprecated Use `usePeople(key)`: read `person.presence[key]` on each person
 * in `everyone`, and write with `setMyPresence(key, value)`.
 *
 * Subscribe to a presence channel. Safe to call before playhtml has initialized:
 * returns an empty map, a setter that warns and no-ops, and `null` identity
 * until sync completes — then wires up automatically.
 *
 * Type parameters describe the selected channel and its payload. No runtime
 * validation is performed.
 */
export function usePresence<
  Channel extends string,
  Payload extends Record<string, unknown> = Record<string, unknown>,
>(
  channel: Channel,
): {
  presences: SelectedPresences<Channel, Payload>;
  setMyPresence: (data: Payload) => void;
  myIdentity: PlayerIdentity | null;
} {
  const { isLoading } = useContext(PlayContext);
  const presences = usePlayhtmlSubscription(
    isLoading,
    () => new Map() as SelectedPresences<Channel, Payload>,
    (setPresences) => {
      setPresences(
        playhtml.presence.getPresences() as SelectedPresences<Channel, Payload>,
      );
      return playhtml.presence.onPresenceChange(channel, (next) => {
        setPresences(new Map(next) as SelectedPresences<Channel, Payload>);
      });
    },
    [channel],
  );

  const setMyPresence = useCallback(
    (data: Payload) => {
      if (isLoading) {
        warnPreInit(`usePresence("${channel}").setMyPresence`);
        return;
      }
      playhtml.presence.setMyPresence(channel, data);
    },
    [isLoading, channel],
  );

  // Re-derived on every identity change (not just once at sync completion) —
  // e.g. the "we were online" extension can inject identity post-sync via the
  // `playhtml:configure-identity` event. `users.onChange` fires on every
  // presence tick, so dedupe by value to avoid re-rendering consumers when the
  // identity itself hasn't changed.
  const [myIdentity, setMyIdentity] = useState<PlayerIdentity | null>(null);
  useEffect(() => {
    if (isLoading) {
      setMyIdentity(null);
      return;
    }
    const readIdentity = () => {
      const next = playhtml.presence.getMyIdentity();
      setMyIdentity((prev) => (identityEquals(prev, next) ? prev : next));
    };
    readIdentity();
    return playhtml.users.onChange(readIdentity);
  }, [isLoading]);

  return { presences, setMyPresence, myIdentity };
}

/**
 * Subscribe to a page-data channel. Safe to call before playhtml has initialized:
 * returns the default value and a setter that warns and no-ops until sync
 * completes — then wires up automatically.
 *
 * Shape mirrors `useState` — `[data, setData]`.
 *
 * `defaultValue` is only read on first mount and when `name` changes.
 */
export function usePageData<T>(
  name: string,
  defaultValue: T,
): [T, (data: PageDataSetter<T>) => void] {
  const { isLoading } = useContext(PlayContext);
  const channelRef = useRef<PageDataChannel<T> | null>(null);
  const setDataStateRef = useRef<((data: T) => void) | null>(null);
  const data = usePlayhtmlSubscription(
    isLoading,
    () => defaultValue,
    (setDataState) => {
      setDataStateRef.current = setDataState;
      const channel = playhtml.createPageData<T>(name, defaultValue);
      channelRef.current = channel;
      setDataState(channel.getData());
      const unsubscribe = channel.onUpdate(setDataState);
      return () => {
        unsubscribe();
        channel.destroy();
        channelRef.current = null;
      };
    },
    [name],
  );

  const setData = useCallback(
    (next: PageDataSetter<T>) => {
      const channel = channelRef.current;
      if (isLoading || !channel) {
        warnPreInit(`usePageData("${name}").setData`);
        return;
      }
      channel.setData(next);
      // A controlled input needs its new value before the event ends, or React
      // puts the old one back and the caret jumps to the end.
      if (isEditingText()) setDataStateRef.current?.(channel.getData());
    },
    [isLoading, name],
  );

  return [data, setData];
}

/**
 * Join a presence room. Safe to call before playhtml has initialized:
 * returns `null` until sync completes. When `name` changes, briefly returns
 * `null` during the transition between rooms.
 */
export function usePresenceRoom(name: string): PresenceRoom | null {
  const { isLoading } = useContext(PlayContext);
  const [room, setRoom] = useState<PresenceRoom | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const readyRetryRef = useRef<{
    name: string;
    ready: Promise<void>;
  } | null>(null);

  useEffect(() => {
    if (isLoading) {
      setRoom(null);
      return;
    }

    let r: PresenceRoom;
    try {
      r = playhtml.createPresenceRoom(name);
    } catch (error) {
      if (!isPresenceRoomNotReadyError(error)) {
        throw error;
      }

      let cancelled = false;
      const retry = () => {
        if (!cancelled) {
          setRetryCount((count) => count + 1);
        }
      };
      const ready = playhtml.ready;
      const readyRetry = readyRetryRef.current;
      if (readyRetry?.ready !== ready || readyRetry.name !== name) {
        readyRetryRef.current = { name, ready };
        void ready.then(retry, () => {});
      }
      document.addEventListener("playhtml:navigated", retry, { once: true });
      setRoom(null);
      return () => {
        cancelled = true;
        document.removeEventListener("playhtml:navigated", retry);
      };
    }

    setRoom(r);
    return () => {
      r.destroy();
      setRoom(null);
    };
  }, [isLoading, name, retryCount]);

  return room;
}

const EMPTY_PLAYER_IDENTITY = {
  color: "",
  pid: undefined as string | undefined,
  name: undefined as string | undefined,
};

/**
 * @deprecated Use `usePeople().me` (`pid`, `name`, `color`). Set your name or
 * color with `playhtml.people.me.name = "..."`.
 *
 * Read the local player's identity — color, participant id (PID), and name —
 * from `playhtml.users`. Values update reactively:
 * `playhtml.users` notifies on any self identity change, including when the
 * "we were online" extension injects its identity via the
 * `playhtml:configure-identity` event.
 *
 * Backed by the users module, so it works without `cursors: { enabled: true }`.
 * Returns empty/undefined values until playhtml has synced.
 */
export function usePlayerIdentity(): {
  color: string;
  pid: string | undefined;
  name: string | undefined;
} {
  const { isLoading } = useContext(PlayContext);
  const [identity, setIdentity] = useState(EMPTY_PLAYER_IDENTITY);

  useEffect(() => {
    if (isLoading) {
      setIdentity(EMPTY_PLAYER_IDENTITY);
      return;
    }
    const readIdentity = () => {
      const me = playhtml.users.me;
      // users.onChange fires on every presence tick; only re-render consumers
      // when the identity itself changed.
      setIdentity((prev) =>
        prev.color === me.color && prev.pid === me.pid && prev.name === me.name
          ? prev
          : { color: me.color, pid: me.pid, name: me.name },
      );
    };
    readIdentity();
    return playhtml.users.onChange(readIdentity);
  }, [isLoading]);

  return identity;
}

/**
 * @deprecated Use `usePeople().everyone`, which also carries each person's presence.
 *
 * Subscribe to all known users — the union of main-room awareness identities
 * and (when cursors are enabled) cursor-room identities. Self is always
 * present. Returns an empty array until playhtml has synced.
 */
export function useUsers(): User[] {
  const { isLoading } = useContext(PlayContext);
  return usePlayhtmlSubscription<User[]>(
    isLoading,
    () => [],
    (setUsers) => playhtml.users.onChange(setUsers),
    [],
  );
}

/**
 * The people on this page, the React form of `playhtml.people`:
 *
 * - `everyone`: each person (`pid`, `name`, `color`, `isMe`) with their page
 *   `presence`, in join order.
 * - `me`: you, from `everyone`.
 * - `setMyPresence(key, value)`: sets one key of your presence (`null` clears it).
 *
 * Re-renders when someone joins, leaves, or changes name, color, or presence.
 * Pass a key or a list of keys to re-render only when those keys change, and
 * pass `"cursor"` to re-render on cursor moves (they're skipped otherwise).
 *
 * Before playhtml has synced, `everyone` is empty, `me` has an empty `pid`,
 * and `setMyPresence` warns and does nothing. Set your name or color with
 * `playhtml.people.me.name = "..."`.
 */
export function usePeople(keys?: PresenceKeys): {
  everyone: Person[];
  me: Person;
  setMyPresence: (key: string, value: unknown) => void;
} {
  const { isLoading } = useContext(PlayContext);
  const keysDependency =
    keys === undefined ? "" : JSON.stringify(typeof keys === "string" ? [keys] : keys);

  const everyone = usePlayhtmlSubscription<Person[]>(
    isLoading,
    () => [],
    (setEveryone) =>
      keys === undefined
        ? playhtml.people.onChange(setEveryone)
        : playhtml.people.onChange(keys, setEveryone),
    [keysDependency],
  );

  const setMyPresence = useCallback(
    (key: string, value: unknown) => {
      if (isLoading) {
        warnPreInit("usePeople().setMyPresence");
        return;
      }
      playhtml.people.setMyPresence(key, value);
    },
    [isLoading],
  );

  const me = everyone.find((person) => person.isMe) ?? PRE_SYNC_ME;
  return { everyone, me, setMyPresence };
}
