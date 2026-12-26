// ABOUTME: "Join the walk": people opt in, and their pages draw as trails behind the walk stage.
// ABOUTME: Trails reuse the portrait's live cursor-trail drawing, with URL stops as the path.
import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { usePageData, usePlayContext } from "@playhtml/react";
import { useMe } from "../../../utils/useMe";
import { LiveTrails } from "@movement/components/LiveTrails";
import { DEFAULT_SETTINGS } from "@movement/components/settingsDefaults";
import { useLiveEvents } from "@movement/hooks/useLiveEvents";
import { RECENT_EVENTS_URL } from "@movement/config";
import type { CollectionEvent } from "@movement/types";
import { useStickyState } from "../../../hooks/useStickyState";
import {
  activeWalkers,
  freezeSteps,
  refreshedWalker,
  reopenWalk,
  spreadLabels,
  stepsByWalker,
  stopPoint,
  walkerTrailState,
  walkSteps,
  type WalkersData,
  type WalkStep,
} from "./walkTrails";
import { extensionStatus, onExtensionDetected } from "./extensionSignal";
import { isAdmin } from "../admin";
import "./walk.scss";

const WALKERS_DATA_NAME = "walking-together-walkers";
const EMPTY_WALKERS: WalkersData = { walkers: {} };
/** How often to re-read each walker's pages from storage, in case the live
 * stream dropped some while this tab was asleep. */
const BACKFILL_MS = 60_000;

const TRAIL_SETTINGS = {
  ...DEFAULT_SETTINGS,
  strokeWidth: 3,
  trailOpacity: 0.8,
  clickMaxRadius: 36,
};

function isEventPage(raw: string): boolean {
  try {
    const url = new URL(raw);
    return (
      url.host === window.location.host &&
      url.pathname.startsWith("/events/walking-together")
    );
  } catch {
    return false;
  }
}

function useViewportSize() {
  const [size, setSize] = useState({
    width: window.innerWidth,
    height: window.innerHeight,
  });
  useEffect(() => {
    const read = () =>
      setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return size;
}

/** Each walker's stored pages since they joined, refreshed now and then.
 * Pass no walkers to skip fetching (an ended walk draws from its snapshot). */
function useBackfill(walkerKey: string, walkers: WalkersData["walkers"]) {
  const [events, setEvents] = useState<CollectionEvent[]>([]);
  useEffect(() => {
    const list = Object.values(walkers);
    if (list.length === 0) {
      setEvents([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      const batches = await Promise.all(
        list.map((w) => {
          const params = new URLSearchParams({
            pid: w.pid,
            type: "navigation",
            from: new Date(w.joinedAt).toISOString(),
            limit: "500",
          });
          return fetch(`${RECENT_EVENTS_URL}?${params}`)
            .then((r) => (r.ok ? (r.json() as Promise<CollectionEvent[]>) : []))
            .catch(() => [] as CollectionEvent[]);
        }),
      );
      if (!cancelled) setEvents(batches.flat());
    };
    void load();
    const timer = window.setInterval(load, BACKFILL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // walkerKey captures who joined and when; the object itself changes identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [walkerKey]);
  return events;
}

export function WalkStage({ active }: { active: boolean }) {
  const [data, setData] = usePageData<WalkersData>(
    WALKERS_DATA_NAME,
    EMPTY_WALKERS,
  );
  const walkers = data?.walkers ?? {};
  const { endedAt, frozen } = data ?? EMPTY_WALKERS;
  const ended = endedAt !== undefined;
  // Until the room syncs, the page data is the empty default, so an ended
  // walk would briefly read as open and offer "join the walk".
  const { hasSynced } = usePlayContext();
  // An ended walk lands fully drawn; each replay remounts the trails so they
  // trace in again from the start.
  const [replays, setReplays] = useState(0);
  const { pid, name, color } = useMe();
  const extension = useSyncExternalStore(onExtensionDetected, extensionStatus);
  const [watching, setWatching] = useStickyState<boolean>(
    "walk-just-watching",
    false,
  );
  const size = useViewportSize();

  const sharing = activeWalkers(walkers);
  const walkerKey = Object.values(sharing)
    .map((w) => `${w.pid}:${w.joinedAt}`)
    .sort()
    .join(",");
  const backfill = useBackfill(ended ? "" : walkerKey, ended ? {} : sharing);
  const { events: live } = useLiveEvents({
    types: ["navigation"],
    maxEvents: 2000,
  });

  const liveSteps = useMemo(
    () => stepsByWalker([...backfill, ...live], sharing, isEventPage),
    // walkerKey stands in for sharing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [backfill, live, walkerKey],
  );
  const steps = useMemo(
    () => walkSteps({ endedAt, frozen }, liveSteps),
    [endedAt, frozen, liveSteps],
  );
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const walkerColors = Object.values(walkers)
    .map((w) => `${w.pid}:${w.color}`)
    .sort()
    .join(",");

  const trailStates = useMemo(
    () =>
      Object.values(walkers).flatMap((w) => {
        const state = walkerTrailState(w, steps[w.pid] ?? [], size);
        return state ? [state] : [];
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [steps, walkerKey, walkerColors, size.width, size.height],
  );

  const joined = !!pid && !!sharing[pid];
  // A trail kept from before the walk ended is still theirs to remove, without
  // having to share again first.
  const ownKeptTrail = !!pid && !!frozen?.[pid]?.length && (ended || !joined);

  // Changing your name or color mid-walk updates your trail too. Reads the
  // walkers through a ref so other people's writes never re-run this.
  const walkersRef = useRef(walkers);
  walkersRef.current = walkers;
  useEffect(() => {
    if (!pid || !joined || ended) return;
    const next = refreshedWalker(walkersRef.current[pid], name, color);
    if (!next) return;
    setData((draft) => {
      const mine = draft.walkers?.[pid];
      if (!mine) return;
      mine.name = next.name;
      mine.color = next.color;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, name, color, joined, ended]);

  const shown = ended ? walkers : sharing;
  const walkingCount = Object.keys(shown).length;
  const hasWalkers = Object.keys(walkers).length > 0;

  // One label per stop, even when several walkers passed it. A stop someone
  // is on right now is named by their pill instead.
  const heads = Object.values(shown).flatMap((w) => {
    const last = steps[w.pid]?.at(-1);
    return last ? [{ walker: w, step: last }] : [];
  });
  const current = new Set(heads.map((head) => head.step.url));
  const stops = new Map<string, WalkStep>();
  for (const list of Object.values(steps)) {
    for (const step of list)
      if (!current.has(step.url)) stops.set(step.url, step);
  }

  // Walkers who meet on one page, and pages near each other, would print
  // their names on top of one another; nudge every label clear. Sizes are
  // estimated from the monospace face so this needs no measuring.
  const at = (url: string) => {
    const p = stopPoint(url);
    return { x: p.x * size.width, y: p.y * size.height };
  };
  const labelSpots = spreadLabels([
    ...heads.map(({ walker, step }) => {
      const p = at(step.url);
      return {
        key: `head:${walker.pid}`,
        x: p.x + 10,
        y: p.y + 10,
        width: (walker.name.length + 1 + step.label.length) * 6.7 + 22,
        height: 24,
      };
    }),
    ...Array.from(stops.values()).map((step) => {
      const p = at(step.url);
      return {
        key: `stop:${step.url}`,
        x: p.x + 8,
        y: p.y - 7,
        width: step.label.length * 6.1,
        height: 14,
      };
    }),
  ]);
  /** How far a label moved down (or up) to stay clear of the others. */
  const shift = (key: string, y: number) => (labelSpots[key]?.y ?? y) - y;

  const join = () => {
    if (!pid || ended) return;
    setData((draft) => {
      const me = {
        pid,
        name: name || "someone",
        color: color || "#888888",
        joinedAt: Date.now(),
      };
      // A room from before this channel had a value has no map to key into.
      if (!draft.walkers) {
        draft.walkers = { [pid]: me };
        return;
      }
      draft.walkers[pid] = me;
    });
  };

  const admin = isAdmin(name, color);

  /** Admin only: freeze every trail as it is now. Pages visited afterward
   * never join the walk, and nobody new can join. */
  const endWalk = () => {
    if (!window.confirm("End the walk? Trails stay as they are now.")) return;
    setData((draft) => {
      draft.endedAt = Date.now();
      // Freeze what this screen shows now, so every viewer keeps the same
      // trails no matter what their (or the walkers') clocks say.
      draft.frozen = freezeSteps(stepsRef.current);
    });
  };

  /** Admin only: the trails so far stay, and everyone joins again to go on. */
  const reopen = () => setData(reopenWalk);

  /** Admin only: everyone off the walk and the walk reopened, for testing. */
  const resetWalk = () => {
    if (!window.confirm("Reset the walk? This clears everyone's trails."))
      return;
    setData((draft) => {
      for (const key of Object.keys(draft.walkers ?? {}))
        delete draft.walkers[key];
      // Deleting a field that isn't there throws and skips the rest.
      if (draft.endedAt !== undefined) delete draft.endedAt;
      if (draft.frozen) delete draft.frozen;
    });
  };

  const leave = () => {
    if (!pid) return;
    setData((draft) => {
      if (draft.walkers?.[pid]) delete draft.walkers[pid];
      if (draft.frozen?.[pid]) delete draft.frozen[pid];
    });
  };

  const removeTrail = () => {
    if (
      window.confirm("Remove your trail from this walk? You can't undo this.")
    )
      leave();
  };

  if (!active) return null;

  return (
    <>
      <div className="walk-layer" aria-hidden="true">
        <LiveTrails
          key={replays}
          trailStates={trailStates}
          startDrawn={ended && replays === 0}
          settings={TRAIL_SETTINGS}
          showClickRipples
          // A walker who lingers on one page still walked here; keep their
          // trail until they leave the walk.
          keepSettled
        />
        {size.width > 0 &&
          Array.from(stops.values()).map((step) => {
            const p = at(step.url);
            return (
              <span
                key={step.url}
                className="walk-stop"
                style={{
                  left: p.x,
                  top: p.y + shift(`stop:${step.url}`, p.y - 7),
                }}
              >
                {step.label}
              </span>
            );
          })}
        {heads.map(({ walker: w, step: last }) => {
          const p = at(last.url);
          return (
            <span
              key={w.pid}
              className="walk-head"
              style={{
                left: p.x,
                top: p.y + shift(`head:${w.pid}`, p.y + 10),
                background: w.color,
              }}
            >
              <b>{w.name}</b> {last.label}
            </span>
          );
        })}
      </div>

      <div className="walk-status">
        {walkingCount > 0 && (
          <span className="walk-pill">
            {walkingCount} {ended ? "walked" : "walking"}
          </span>
        )}
        {ended && <span className="walk-pill">the walk has ended</span>}
        {ended && (
          <button
            className="walk-pill walk-pill--button"
            onClick={() => setReplays((n) => n + 1)}
          >
            replay the walk
          </button>
        )}
        {admin &&
          (ended ? (
            <button
              className="walk-pill walk-pill--button"
              data-admin-control
              onClick={reopen}
            >
              reopen walk
            </button>
          ) : (
            hasWalkers && (
              <button
                className="walk-pill walk-pill--button"
                data-admin-control
                onClick={endWalk}
              >
                end walk
              </button>
            )
          ))}
        {admin && (hasWalkers || ended) && (
          <button
            className="walk-pill walk-pill--button"
            data-admin-control
            onClick={resetWalk}
          >
            reset walk
          </button>
        )}
        {!hasSynced && <span className="walk-pill">loading the walk…</span>}
        {hasSynced && ownKeptTrail && (
          <button className="walk-pill walk-pill--button" onClick={removeTrail}>
            remove my trail
          </button>
        )}
        {!hasSynced || ended ? null : joined ? (
          <button className="walk-pill walk-pill--button" onClick={leave}>
            leave the walk
          </button>
        ) : (
          watching && (
            <button
              className="walk-pill walk-pill--button walk-pill--dark"
              onClick={() => setWatching(false)}
            >
              join the walk
            </button>
          )
        )}
      </div>

      {hasSynced && !joined && !watching && !ended && (
        <div
          className="walk-join"
          role="dialog"
          aria-labelledby="walk-join-title"
        >
          <h2 id="walk-join-title">join the walk</h2>
          <p>Every page you visit draws your trail onto this page.</p>
          <ul>
            <li>shows the site and path you're on, like html.energy/zines</li>
            <li>never page contents, never what you type</li>
            <li>leave the walk anytime from this page</li>
          </ul>
          <div className="walk-join__actions">
            {extension === "ready" ? (
              <button className="walk-join__primary" onClick={join}>
                join the walk
              </button>
            ) : extension === "checking" ? (
              <button className="walk-join__primary" disabled>
                looking for we were online…
              </button>
            ) : (
              <a
                className="walk-join__primary"
                href="https://wewere.online"
                target="_blank"
                rel="noreferrer"
              >
                {extension === "update"
                  ? "update we were online to join"
                  : "get we were online to join"}
              </a>
            )}
            <button onClick={() => setWatching(true)}>just watch</button>
          </div>
        </div>
      )}
    </>
  );
}
