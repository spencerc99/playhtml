// ABOUTME: Provides React context for playhtml state and lifecycle readiness.
// ABOUTME: Bootstraps the playhtml singleton and exposes cursor/presence helpers.
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type * as React from "react";
import playhtml from "./playhtml-singleton";
import {
  InitOptions,
  CursorContainer,
  CursorOptions,
  CursorZoneOptions,
} from "playhtml";
import { useLocation } from "./hooks/useLocation";
import { CursorEvents, CursorPresenceView, Person, PlayerIdentity } from "playhtml";

type PlayProviderCursorContainer = CursorContainer | React.RefObject<HTMLElement>;

function normalizeCursorContainer(
  c: PlayProviderCursorContainer | undefined,
): CursorContainer | undefined {
  if (!c) return undefined;
  if (typeof c === "object" && "current" in (c as object)) {
    const ref = c as React.RefObject<HTMLElement>;
    return () => ref.current;
  }
  return c as CursorContainer;
}

function isReadyPromise(value: unknown): value is Promise<void> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

type PlayProviderCursorOptions = Omit<CursorOptions, "container"> & {
  container?: CursorContainer | React.RefObject<HTMLElement>;
};

type PlayProviderInitOptions = Omit<InitOptions, "cursors"> & {
  cursors?: PlayProviderCursorOptions;
};

export interface PlayContextInfo
  extends Pick<
    typeof playhtml,
    | "setupPlayElements"
    | "dispatchPlayEvent"
    | "registerPlayEventListener"
    | "removePlayEventListener"
    | "deleteElementData"
  > {
  /** @deprecated Use `isLoading` instead. */
  hasSynced: boolean;
  isLoading: boolean;
  isProviderMissing: boolean;
  configureCursors: (options: Partial<CursorOptions>) => void;
  /** @deprecated Use `usePeople().me` or `playhtml.people.me`. */
  getMyPlayerIdentity: () => PlayerIdentity | null;
  /**
   * Apply a CSS class to the actual cursor DOM element for the given stableId.
   * Returns true if applied; false if cursor not found.
   */
  triggerCursorAnimation: (stableId: string, animationClass: string, durationMs?: number) => boolean;
  registerCursorZone: (element: HTMLElement, options?: CursorZoneOptions) => void;
  unregisterCursorZone: (elementId: string) => void;
  cursors: CursorEvents;
  cursorPresences: Map<string, CursorPresenceView>;
}

/** The people on this page, as `usePlayContext().people` and `usePeople()` return them. */
export interface PlayContextPeople {
  /** Everyone on this page (including you), each with their page `presence`. */
  everyone: Person[];
  /** You. Before sync, `pid` is empty. */
  me: Person;
  /** Sets one key of your page presence (`null` clears it). */
  setMyPresence: (key: string, value: unknown) => void;
}

/** Stands in for `me` until the first sync, when `everyone` is still empty. */
export const PRE_SYNC_ME: Person = { pid: "", color: "", isMe: true, presence: {} };

function setMyPresenceBeforeSync(): void {
  console.warn("[@playhtml/react] people.setMyPresence called before init — ignored.");
}

const PRE_SYNC_PEOPLE: PlayContextPeople = {
  everyone: [],
  me: PRE_SYNC_ME,
  setMyPresence: setMyPresenceBeforeSync,
};

function setMyPagePresence(key: string, value: unknown): void {
  playhtml.people.setMyPresence(key, value);
}

/**
 * People live in their own context so a presence change re-renders only the
 * components that read them (through `usePlayContext()`), not every playhtml
 * element on the page.
 */
export const PeopleContext = createContext<PlayContextPeople>(PRE_SYNC_PEOPLE);

export const PlayContext = createContext<PlayContextInfo>({
  setupPlayElements: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  dispatchPlayEvent: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  registerPlayEventListener: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  removePlayEventListener: () => {},
  hasSynced: false,
  isLoading: true,
  isProviderMissing: true,
  configureCursors: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  getMyPlayerIdentity: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  triggerCursorAnimation: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  deleteElementData: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  registerCursorZone: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  unregisterCursorZone: () => {
    throw new Error(
      "[@playhtml/react]: PlayProvider element missing. please render it at the top-level or use the `standalone` prop"
    );
  },
  cursors: {
    allColors: [],
    color: "",
    name: undefined,
  },
  cursorPresences: new Map(),
});

interface Props {
  initOptions?: PlayProviderInitOptions;
  pathname?: string;
}

// Matches playhtml's LOADING_CHANGE_EVENT. Spelled out rather than imported so
// an older playhtml without the export does not register an "undefined" event.
const LOADING_CHANGE_EVENT = "playhtml:loading-change";

export function PlayProvider({
  children,
  initOptions,
  pathname: pathnameProp,
}: React.PropsWithChildren<Props>) {
  const previousPathname = useRef<string | undefined>(pathnameProp);

  useEffect(() => {
    if (previousPathname.current === undefined) {
      // First render with a pathname — capture, don't trigger.
      previousPathname.current = pathnameProp;
      return;
    }
    if (previousPathname.current !== pathnameProp) {
      previousPathname.current = pathnameProp;
      void playhtml.handleNavigation();
    }
  }, [pathnameProp]);

  const { pathname, search } = useLocation();
  useEffect(() => {
    // in future migrate this to a more "reactful" way by having all the elements rely state on this context
    playhtml.setupPlayElements();
  }, [pathname, search]);

  const [hasSynced, setHasSynced] = useState(playhtml.isLoading === false);
  const [initError, setInitError] = useState<unknown>(null);

  if (initError) {
    throw initError;
  }

  const processedInitOptions = useMemo<InitOptions | undefined>(() => {
    if (!initOptions) return initOptions as InitOptions | undefined;
    if (!initOptions.cursors) return initOptions as InitOptions;
    return {
      ...initOptions,
      cursors: {
        ...initOptions.cursors,
        container: normalizeCursorContainer(initOptions.cursors.container),
      },
    } as InitOptions;
  }, [initOptions]);

  useEffect(() => {
    let cancelled = false;
    // Declare config before connecting so it's the single source of truth even
    // if a `standalone` component elsewhere calls init() (with no options)
    // first. configure() is a no-op once config is locked, so this is safe to
    // run regardless of ordering.
    if (processedInitOptions) {
      playhtml.configure(processedInitOptions);
    }
    const initPromise = playhtml.init(processedInitOptions);
    const readyPromise = isReadyPromise(playhtml.ready) ? playhtml.ready : initPromise;

    readyPromise.then(
      () => {
        if (!cancelled) setHasSynced(true);
      },
      (err) => {
        console.error(err);
        if (!cancelled) setInitError(err);
      }
    );

    return () => {
      cancelled = true;
    };
  }, []);

  // A room switch (client-side navigation to a new room, or a server room
  // reset) makes playhtml load again; follow it so hasSynced is false until
  // the new room's data is in, not just until the first room synced.
  useEffect(() => {
    const onLoadingChange = (event: Event) => {
      const detail = (event as CustomEvent<{ isLoading?: unknown }>).detail;
      if (typeof detail?.isLoading !== "boolean") return;
      setHasSynced(!detail.isLoading);
    };
    document.addEventListener(LOADING_CHANGE_EVENT, onLoadingChange);
    return () =>
      document.removeEventListener(LOADING_CHANGE_EVENT, onLoadingChange);
  }, []);

  // Cursors load lazily, so configureCursors can run before a cursor client
  // exists, and playhtml rebuilds the client on a room change or reset. Keep
  // every option set here and apply them to each new client. playerIdentity is
  // a one-time handoff to the users module, not a cursor setting, so it is
  // held only until a client exists.
  const savedCursorOptionsRef = useRef<Partial<CursorOptions>>({});
  const pendingPlayerIdentityRef =
    useRef<CursorOptions["playerIdentity"]>(undefined);
  const configuredCursorClientRef = useRef<unknown>(null);
  const warnedCursorsDisabledRef = useRef(false);

  const applySavedCursorOptions = useCallback(() => {
    const client = playhtml.cursorClient;
    if (!client || client === configuredCursorClientRef.current) return;
    configuredCursorClientRef.current = client;
    const pendingIdentity = pendingPlayerIdentityRef.current;
    pendingPlayerIdentityRef.current = undefined;
    const options: Partial<CursorOptions> = {
      ...savedCursorOptionsRef.current,
      ...(pendingIdentity !== undefined
        ? { playerIdentity: pendingIdentity }
        : {}),
    };
    if (Object.keys(options).length > 0) client.configure(options);
  }, []);

  const configureCursors = useCallback(
    (options: Partial<CursorOptions>) => {
      const { playerIdentity, ...cursorOptions } = options;
      savedCursorOptionsRef.current = {
        ...savedCursorOptionsRef.current,
        ...cursorOptions,
      };
      const client = playhtml.cursorClient;
      if (client && client === configuredCursorClientRef.current) {
        client.configure(options);
        return;
      }
      if (playerIdentity !== undefined) {
        pendingPlayerIdentityRef.current = playerIdentity;
      }
      // A client that appeared since the last check gets everything saved,
      // including the options from this call.
      applySavedCursorOptions();
    },
    [applySavedCursorOptions],
  );

  // Apply saved options once cursors load, and again whenever playhtml builds
  // a new cursor client (room change, reset).
  useEffect(() => {
    if (!hasSynced) return;
    applySavedCursorOptions();
    if (
      !playhtml.cursorClient &&
      !warnedCursorsDisabledRef.current &&
      (Object.keys(savedCursorOptionsRef.current).length > 0 ||
        pendingPlayerIdentityRef.current !== undefined)
    ) {
      warnedCursorsDisabledRef.current = true;
      console.warn(
        "[@playhtml/react]: configureCursors was called, but cursors are not enabled. Set cursors.enabled in initOptions.",
      );
    }
  }, [hasSynced, applySavedCursorOptions]);

  useEffect(() => {
    const onNavigated = () => applySavedCursorOptions();
    document.addEventListener("playhtml:navigated", onNavigated);
    return () => document.removeEventListener("playhtml:navigated", onNavigated);
  }, [applySavedCursorOptions]);

  const getMyPlayerIdentity = (): PlayerIdentity | null => {
    return playhtml.cursorClient?.getMyPlayerIdentity() ?? null;
  };

  const triggerCursorAnimation = (
    stableId: string,
    animationClass: string,
    durationMs?: number,
  ): boolean => {
    if (!playhtml.cursorClient) return false;
    return playhtml.cursorClient.triggerCursorAnimation(stableId, animationClass, durationMs);
  };

  const registerCursorZone = useCallback((element: HTMLElement, options?: CursorZoneOptions) => {
    playhtml.cursorClient?.registerZone(element, options);
  }, []);

  const unregisterCursorZone = useCallback((elementId: string) => {
    playhtml.cursorClient?.unregisterZone(elementId);
  }, []);

  const [cursorsState, setCursorsState] = useState<CursorEvents>({
    allColors: [],
    color: "",
    name: undefined,
  });

  // Live cursor positions are per-frame data. Every playhtml component reads
  // this context, so putting them in state re-rendered every element on the
  // page on every presence tick (~3,000 components x ~120 ticks during a
  // one-second drag on a large room). The Map identity stays stable and is
  // mutated in place; reactive consumers use the useCursorPresences hook,
  // which subscribes to the cursor client directly.
  const cursorPresencesRef = useRef<Map<string, CursorPresenceView>>(new Map());

  useEffect(() => {
    if (!hasSynced) return;
    return playhtml.users.onChange((users) => {
      const me = playhtml.users.me;
      const next = {
        allColors: Array.from(new Set(users.map((user) => user.color))),
        color: me.color,
        name: me.name,
      };
      // Presence churn fires this on every tick with identical values; only
      // re-render when the roster actually changed.
      setCursorsState((prev) =>
        prev.color === next.color &&
        prev.name === next.name &&
        prev.allColors.length === next.allColors.length &&
        prev.allColors.every((color, i) => color === next.allColors[i])
          ? prev
          : next,
      );
    });
  }, [hasSynced]);

  useEffect(() => {
    const client = playhtml.cursorClient;
    if (!client) return;

    const applyPresences = (presences: Map<string, CursorPresenceView>) => {
      const target = cursorPresencesRef.current;
      target.clear();
      for (const [key, value] of presences) target.set(key, value);
    };
    applyPresences(client.getCursorPresences());
    return client.onCursorPresencesChange(applyPresences);
  }, [hasSynced]);

  const [everyone, setEveryone] = useState<Person[]>([]);
  useEffect(() => {
    if (!hasSynced) {
      setEveryone([]);
      return;
    }
    // Cursor moves are skipped here (they'd re-render every reader on every
    // frame); read them with usePeople("cursor").
    return playhtml.people.onChange(setEveryone);
  }, [hasSynced]);

  const people = useMemo<PlayContextPeople>(
    () =>
      hasSynced
        ? {
            everyone,
            me: everyone.find((person) => person.isMe) ?? PRE_SYNC_ME,
            setMyPresence: setMyPagePresence,
          }
        : PRE_SYNC_PEOPLE,
    [hasSynced, everyone],
  );

  const contextValue = useMemo<PlayContextInfo>(
    () => ({
      setupPlayElements: playhtml.setupPlayElements,
      dispatchPlayEvent: playhtml.dispatchPlayEvent,
      registerPlayEventListener: playhtml.registerPlayEventListener,
      removePlayEventListener: playhtml.removePlayEventListener,
      deleteElementData: playhtml.deleteElementData,
      hasSynced,
      isLoading: !hasSynced,
      isProviderMissing: false,
      configureCursors,
      getMyPlayerIdentity,
      triggerCursorAnimation,
      registerCursorZone,
      unregisterCursorZone,
      cursors: cursorsState,
      cursorPresences: cursorPresencesRef.current,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasSynced, cursorsState, registerCursorZone, unregisterCursorZone],
  );

  return (
    <PlayContext.Provider value={contextValue}>
      <PeopleContext.Provider value={people}>{children}</PeopleContext.Provider>
    </PlayContext.Provider>
  );
}
