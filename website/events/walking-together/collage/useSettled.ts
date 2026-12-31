// ABOUTME: Shows a value as it is being changed, and writes it once the changing stops.
// ABOUTME: Keeps typing a title or dragging through a color picker from writing to the room on every step.
import { useCallback, useEffect, useRef, useState } from "react";

const SETTLE_MS = 400;

/**
 * A shared value and a way to change it. A change shows here at once and is
 * written after a pause, or right away if this unmounts first.
 */
export function useSettled<T>(
  shared: T,
  write: (value: T) => void,
): [T, (value: T) => void] {
  const [pending, setPending] = useState<{ value: T } | null>(null);
  const pendingRef = useRef<{ value: T } | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const writeRef = useRef(write);
  writeRef.current = write;

  const settle = useCallback(() => {
    window.clearTimeout(timerRef.current);
    const waiting = pendingRef.current;
    if (!waiting) return;
    pendingRef.current = null;
    writeRef.current(waiting.value);
    setPending(null);
  }, []);

  const change = useCallback(
    (value: T) => {
      pendingRef.current = { value };
      setPending(pendingRef.current);
      window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(settle, SETTLE_MS);
    },
    [settle],
  );

  useEffect(() => settle, [settle]);

  return [pending ? pending.value : shared, change];
}
