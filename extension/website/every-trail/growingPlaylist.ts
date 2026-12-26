// ABOUTME: Adds newly loaded trails to the end of a loop that is already playing.
// ABOUTME: Trails already in it keep their place and timing, so playback never starts over.

import type { TrailState } from "@movement/types";

export interface Playlist {
  trails: TrailState[];
  loopMs: number;
}

export const EMPTY_PLAYLIST: Playlist = { trails: [], loopMs: 1000 };

export function appendTrails(
  playlist: Playlist,
  added: readonly TrailState[],
): Playlist {
  const { trails } = playlist;
  const lastStart = trails.reduce(
    (last, { startOffsetMs }) => Math.max(last, startOffsetMs),
    0,
  );
  const spacing = trails.length > 1 ? lastStart / (trails.length - 1) : 0;
  const from = trails.length > 0 ? lastStart + spacing : 0;
  const taken = new Set(trails.map(({ trail }) => trail.id));
  const placed = added.map((state) => {
    const { trail } = state;
    // A visit split between two loads has the same id in both.
    const id = taken.has(trail.id) ? `${trail.id}|${trails.length}` : trail.id;
    return {
      ...state,
      trail: { ...trail, id },
      startOffsetMs: state.startOffsetMs + from,
    };
  });
  return {
    trails: [...trails, ...placed],
    loopMs: placed.reduce(
      (end, { startOffsetMs, durationMs }) =>
        Math.max(end, startOffsetMs + durationMs),
      playlist.loopMs,
    ),
  };
}
