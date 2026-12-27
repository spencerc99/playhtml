// ABOUTME: Builds PlayHTML configuration for the shared Internet Commute room.
// ABOUTME: Reuses the extension identity when one is available to keep cursor color stable.

import type { PlayerIdentity } from "@playhtml/common";

export function getCommuteTrainRoom(trainId: string): string {
  return `wwo-internet-commute-train-${trainId}`;
}

/**
 * playhtml connects once per page, so the room is read again whenever the
 * rider changes trains instead of being fixed to the first one.
 */
export function createCommuteInitOptions(
  playerIdentity: PlayerIdentity | null,
  getTrainId: () => string,
) {
  return {
    room: () => getCommuteTrainRoom(getTrainId()),
    cursors: {
      enabled: true,
      enableChat: false,
      coordinateMode: "absolute" as const,
    },
    ...(playerIdentity ? { playerIdentity } : {}),
  };
}
