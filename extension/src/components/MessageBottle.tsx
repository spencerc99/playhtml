// ABOUTME: A message-bottle visual. Half-buried card that lifts and opens onto the letter scroll.
// ABOUTME: Pure controlled component — accepts a thread of notes and an onSeal callback; storage is owned by the parent.

import { CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FoldCeremony } from "./sealing/FoldCeremony";
import { LetterScroll } from "./bottle/LetterScroll";
import { WaxSeal } from "./bottle/WaxSeal";
import { segmentStyle } from "./bottle/segmentStyles";
import type { StampedLetter } from "./bottle/WriteSegment";
import type { BottleNote } from "../features/BottleManager";

// Compiled stylesheet as a string, injected into the bottle's Shadow DOM root
// by the extension (features/social/bottles.ts). We deliberately do NOT import
// the .scss as a global side effect: the content script's CSS is injected into
// every page via the manifest, which would leak these .mb-* rules onto every
// host page and defeat the shadow-DOM isolation.
export { default as MESSAGE_BOTTLE_CSS } from "./MessageBottle.scss?inline";

interface MessageBottleProps {
  /** The bottle's thread, oldest first. Empty for an unwritten prompt. */
  notes: BottleNote[];
  authorColor?: string;
  /** Whether the current viewer may write a reply (false if they left the
   * bottle's latest note themselves). Defaults to true. */
  canReply?: boolean;
  /** A bottle the user just placed from the inventory: it opens straight into
   * the write scroll, and its leave CTA reads "take it back" — backing out
   * without writing calls onDismissPlaced instead of leaving it behind. */
  justPlaced?: boolean;
  /** Checked when the letter is stamped. False keeps it open and unsent. */
  canSeal?: () => boolean;
  onSeal: (
    text: string,
    meta: { authorName?: string; styleId?: string },
  ) => void;
  onOpened?: () => void;
  /** Fires when the scroll fully closes (after read/write/cancel). */
  onClosed?: () => void;
  /** A just-placed bottle was closed without sealing a note — remove it. */
  onDismissPlaced?: () => void;
  rotateDeg?: number;
  pageBg?: string;
  /**
   * Where to portal the overlay/scroll. Defaults to document.body for the
   * website; pass a Shadow DOM node for the extension.
   */
  portalContainer?: Element | null;
}

type Stage =
  | "sealed"
  | "unrolling"
  | "expanding"
  | "scroll"
  | "sealing"
  | "closing";

export function MessageBottle({
  notes,
  authorColor,
  canReply = true,
  justPlaced = false,
  canSeal,
  onSeal,
  onOpened,
  onClosed,
  onDismissPlaced,
  rotateDeg = 0,
  pageBg = "#ffffff",
  portalContainer,
}: MessageBottleProps) {
  const [stage, setStage] = useState<Stage>("sealed");
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [pendingLetter, setPendingLetter] = useState<StampedLetter | null>(
    null,
  );
  // How many times this letter was stamped but could not be left here.
  const [turnedBack, setTurnedBack] = useState(0);
  // During the in-place sealing handoff the scroll overlay stays MOUNTED (its
  // backdrop is the ceremony's single backdrop) but the DOM scroll content is
  // hidden once the fold strip has rendered over it. Until then the real scroll
  // shows through, so the ceremony mounts with no blank gap / jump.
  const [scrollHidden, setScrollHidden] = useState(false);
  const capsuleRef = useRef<HTMLButtonElement>(null);
  // Whether this bottle got a sealed note during its lifetime. Guards the
  // just-placed dismiss: closing after a real seal must not "take back" the
  // bottle the user just wrote.
  const sealedRef = useRef(false);
  // Stage-transition timers, tracked so they can be cleared on unmount and at
  // the start of each new transition (otherwise an unmount mid-open/close runs
  // setStage on a gone component, resurrecting or mutating a closed scroll).
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clearTimers = useCallback(() => {
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const open = useCallback(() => {
    if (capsuleRef.current) {
      const r = capsuleRef.current.getBoundingClientRect();
      setOrigin({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    }
    setTurnedBack(0);
    setStage("unrolling");
    clearTimers();
    timersRef.current.push(setTimeout(() => setStage("expanding"), 700));
    timersRef.current.push(setTimeout(() => setStage("scroll"), 700 + 480));
    if (onOpened) onOpened();
  }, [onOpened, clearTimers]);

  // A just-placed bottle opens straight into the write scroll on mount, so the
  // user goes from "click to place" to "write your letter" in one motion.
  useEffect(() => {
    if (justPlaced) open();
    // Mount-only: opening is the placement's whole point; re-running on prop
    // changes would re-trigger the animation mid-write.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = useCallback(() => {
    setStage("closing");
    clearTimers();
    timersRef.current.push(
      setTimeout(() => {
        setStage("sealed");
        setOrigin(null);
        // A just-placed bottle closed without a note ever being sealed is
        // "taken back" — tell the parent to drop it rather than leaving a
        // sealed-empty prompt on the page.
        if (justPlaced && !sealedRef.current) {
          if (onDismissPlaced) onDismissPlaced();
        } else if (onClosed) {
          onClosed();
        }
      }, 360),
    );
  }, [onClosed, onDismissPlaced, justPlaced, clearTimers]);

  const handleStamped = useCallback(
    (letter: StampedLetter) => {
      if (!letter.text) {
        close();
        return;
      }
      if (canSeal && !canSeal()) {
        setTurnedBack((n) => n + 1);
        return;
      }
      // Defer the actual onSeal + close to the ceremony onComplete so the
      // shadow DOM doesn't tear down the ceremony mid-flight.
      setPendingLetter(letter);
      // Clear any pending open-stage timers; otherwise a stale timer fires and
      // snaps the stage back mid-ceremony.
      clearTimers();
      setStage("sealing");
      // The scroll stays visible until the ceremony's first frame lands
      // (handleCeremonyFirstFrame). Fallback: if that signal doesn't arrive in
      // ~500ms, hide anyway so a slow mount can't strand the reader on the DOM
      // scroll with the ceremony invisibly on top.
      timersRef.current.push(setTimeout(() => setScrollHidden(true), 500));
    },
    [canSeal, close, clearTimers],
  );

  const handleCeremonyFirstFrame = useCallback(() => {
    setScrollHidden(true);
  }, []);

  const finishCeremony = useCallback(() => {
    // The page can also change while the letter is folding: unfold it again.
    if (pendingLetter && canSeal && !canSeal()) {
      clearTimers();
      setPendingLetter(null);
      setScrollHidden(false);
      setStage("scroll");
      setTurnedBack((n) => n + 1);
      return;
    }
    if (pendingLetter) {
      sealedRef.current = true;
      onSeal(pendingLetter.text, {
        authorName: pendingLetter.authorName,
        styleId: pendingLetter.styleId,
      });
    }
    setPendingLetter(null);
    setScrollHidden(false);
    // The bottle has already plunged into the page — reset straight to sealed.
    // Routing through close() would remount the overlay for its closing
    // animation, flashing the scroll after the ceremony ends.
    clearTimers();
    setStage("sealed");
    setOrigin(null);
    if (onClosed) onClosed();
  }, [pendingLetter, canSeal, onSeal, clearTimers, onClosed]);

  // Escape mid-ceremony discards the stamped letter and tears down cleanly:
  // unmount the ceremony (pendingLetter cleared), un-hide the scroll state, and
  // route through the overlay's closing animation.
  const abortSealing = useCallback(() => {
    setPendingLetter(null);
    setScrollHidden(false);
    close();
  }, [close]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (stage === "sealed" || stage === "closing") return;
      if (e.key !== "Escape") return;
      if (stage === "sealing") abortSealing();
      else close();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stage, close, abortSealing]);

  // The overlay stays mounted THROUGH sealing so its backdrop is the ceremony's
  // single backdrop (the ceremony container is transparent). The scroll content
  // inside is hidden once the fold strip has rendered over it.
  const overlayVisible =
    stage === "expanding" ||
    stage === "scroll" ||
    stage === "sealing" ||
    stage === "closing";

  // The capsule wears the top letter's own paper; an unwritten bottle stays the
  // plain blank card (an invitation).
  const topNote = notes.length > 0 ? notes[notes.length - 1] : undefined;
  const capsuleClass = [
    "mb-capsule",
    "mb-variant-foldedLetter",
    topNote ? `mb-paper-${segmentStyle(topNote.styleId).id}` : "",
    stage === "unrolling" ? "mb-capsuleUnrolling" : "",
    stage === "expanding" || stage === "scroll" || stage === "sealing"
      ? "mb-capsuleOpen"
      : "",
  ]
    .filter(Boolean)
    .join(" ");

  const capsuleStyle: CSSProperties = {
    transform: `rotate(${rotateDeg}deg)`,
    ["--page-bg" as string]: pageBg,
  };

  const overlayClass = [
    "mb-overlay",
    stage === "closing" ? "mb-overlayClosing" : "",
    // Hide the scroll frame (but keep the backdrop) once the ceremony's fold
    // strip has taken over in place.
    scrollHidden ? "mb-overlayScrollHidden" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <div className="mb-mound" style={capsuleStyle}>
        <span className="mb-castShadow" aria-hidden="true" />
        <div className="mb-capsuleMask">
          <button
            ref={capsuleRef}
            type="button"
            className={capsuleClass}
            onClick={open}
            aria-label="open message bottle"
            title="something tucked into the page"
          >
            {topNote && (
              <span className="mb-sealMark" aria-hidden="true">
                <WaxSeal color={topNote.authorColor} />
              </span>
            )}
          </button>
        </div>
        <span className="mb-slotCrack" aria-hidden="true" />
      </div>

      {overlayVisible &&
        createPortal(
          <div className={overlayClass}>
            <LetterScroll
              notes={notes}
              canReply={canReply}
              justPlaced={justPlaced}
              authorColor={authorColor ?? "#4a9a8a"}
              turnedBack={turnedBack}
              onStamped={handleStamped}
              onClose={close}
            />
          </div>,
          portalContainer ?? document.body,
        )}

      {stage === "sealing" &&
        pendingLetter &&
        origin &&
        createPortal(
          <FoldCeremony
            text={pendingLetter.text}
            authorColor={authorColor ?? "#4a9a8a"}
            slotX={origin.x}
            slotY={origin.y}
            styleId={pendingLetter.styleId}
            notes={notes}
            newNote={{
              text: pendingLetter.text,
              createdAt: Date.now(),
              createdBy: "",
              authorColor: authorColor ?? "#4a9a8a",
              ...(pendingLetter.authorName
                ? { authorName: pendingLetter.authorName }
                : {}),
              styleId: pendingLetter.styleId,
            }}
            portalContainer={portalContainer ?? document.body}
            onFirstFrame={handleCeremonyFirstFrame}
            onComplete={finishCeremony}
          />,
          portalContainer ?? document.body,
        )}
    </>
  );
}
