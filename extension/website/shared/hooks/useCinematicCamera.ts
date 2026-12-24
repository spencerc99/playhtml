// ABOUTME: Keeps one cinematic camera alive for a component that draws trails.
// ABOUTME: Follows changes to its settings and to the "next subject" signal.

import { useEffect, useRef, type MutableRefObject } from "react";
import { CinematicCamera, type CinematicConfig } from "../utils/cinematicCamera";

/** The camera, or null in the ref while the view is the whole canvas. */
export function useCinematicCamera(
  config: CinematicConfig | null,
  nextSignal: number,
): MutableRefObject<CinematicCamera | null> {
  const cameraRef = useRef<CinematicCamera | null>(null);
  useEffect(() => {
    if (!config) cameraRef.current = null;
    else if (cameraRef.current) cameraRef.current.setConfig(config);
    else cameraRef.current = new CinematicCamera(config);
  }, [config]);
  useEffect(() => {
    if (nextSignal > 0) cameraRef.current?.requestNext();
  }, [nextSignal]);
  return cameraRef;
}
