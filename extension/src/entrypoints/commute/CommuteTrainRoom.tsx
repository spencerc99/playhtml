// ABOUTME: Keeps the rider's playhtml connection in the room of the train they are on.
// ABOUTME: Stays mounted between trains so boarding the next one switches rooms.

import { type JSX, useRef, useState } from "react";
import type { PlayerIdentity } from "@playhtml/common";
import { PlayProvider } from "@playhtml/react";
import { createCommuteInitOptions } from "./commuteIdentity";

export function CommuteTrainRoom({
  playerIdentity,
  trainId,
  children,
}: {
  playerIdentity: PlayerIdentity | null;
  trainId: string;
  children: JSX.Element;
}) {
  const currentTrainId = useRef(trainId);
  currentTrainId.current = trainId;
  const [initOptions] = useState(() =>
    createCommuteInitOptions(playerIdentity, () => currentTrainId.current),
  );

  // A new pathname makes PlayProvider read the room again and move to it.
  return (
    <PlayProvider initOptions={initOptions} pathname={trainId}>
      {children}
    </PlayProvider>
  );
}
