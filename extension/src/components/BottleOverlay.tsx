// ABOUTME: Shadow-DOM React root that positions and renders bottles for the extension.
// ABOUTME: Tracks each bottle's page anchor across scroll/resize; forwards seal events to the manager.

import { useEffect, useRef, useState } from "react";
import { MessageBottle } from "./MessageBottle";
import type { BottleAnchor, ResolvedPosition } from "../features/bottle-anchor";
import { resolveBottlePosition } from "../features/bottle-anchor";
import type { RenderedBottle } from "../features/BottleManager";
import { isExtensionPageUi } from "../features/extensionPageUi";

interface BottleOverlayProps {
  bottles: RenderedBottle[];
  /** Whether the open letter can still be left on the page it is about. */
  canSeal: () => boolean;
  onSeal: (
    bottleId: string,
    text: string,
    anchor: BottleAnchor,
    meta: { authorName?: string; styleId?: string },
  ) => void;
  onOpened: (bottleId: string) => void;
  onClosed: (bottleId: string) => void;
  /** A just-placed bottle was closed without a note being sealed — the manager
   *  drops it (the user "took it back"). */
  onDismissPlaced: (bottleId: string) => void;
  /** A bottle's anchor element is genuinely gone from the DOM (not merely
   *  scrolled off-screen) — lets the manager re-place a cached empty bottle
   *  rather than letting it silently vanish. */
  onAnchorLost: (bottleId: string) => void;
  /** Shadow root used as the portal target for the open dialog. */
  portalContainer: Element | null;
}

interface ResolvedBottleSlot extends RenderedBottle {
  x: number;
  y: number;
  rotate: number;
}

/**
 * True when a DOM mutation can move page content a bottle is anchored to.
 * Changes to the extension's own injected UI (shadow hosts, peer cursors)
 * never do, and peer cursors mutate continuously while people move.
 */
export function movesPageLayout(record: MutationRecord): boolean {
  if (isExtensionPageUi(record.target)) return false;
  const changed = [
    ...Array.from(record.addedNodes),
    ...Array.from(record.removedNodes),
  ];
  return changed.length === 0 || !changed.every(isExtensionPageUi);
}

export function BottleOverlay({
  bottles,
  canSeal,
  onSeal,
  onOpened,
  onClosed,
  onDismissPlaced,
  onAnchorLost,
  portalContainer,
}: BottleOverlayProps) {
  const [tick, setTick] = useState(0);
  const rafRef = useRef<number | null>(null);
  const openIdRef = useRef<string | null>(null);
  const lastPositionsRef = useRef(new Map<string, ResolvedPosition>());

  // Re-resolve positions on scroll/resize/layout mutations, coalesced to one
  // per animation frame; a change after a frame runs schedules the next one.
  // Also re-tick periodically for the first few seconds in case content
  // loads in (images, lazy DOM) and shifts anchor positions.
  useEffect(() => {
    const onChange = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        setTick((t) => t + 1);
      });
    };
    // Capture, because a page's own scrolling panels do not bubble scroll.
    const scrollOptions = { passive: true, capture: true };
    window.addEventListener("scroll", onChange, scrollOptions);
    window.addEventListener("resize", onChange);

    // Layout-shift observer: re-resolve when major DOM changes happen.
    let mo: MutationObserver | null = null;
    if (typeof MutationObserver !== "undefined") {
      mo = new MutationObserver((records) => {
        if (records.some(movesPageLayout)) onChange();
      });
      // The root rather than the body, which some sites replace.
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        // Skip attribute/character changes to keep it cheap
      });
    }

    // Belt-and-suspenders periodic re-ticks during the first 6s after
    // mount — covers cases where MutationObserver fires before layout
    // settles or where images load asynchronously.
    const intervals = [500, 1500, 3000, 6000].map((ms) =>
      setTimeout(onChange, ms),
    );

    return () => {
      window.removeEventListener("scroll", onChange, scrollOptions);
      window.removeEventListener("resize", onChange);
      if (mo) mo.disconnect();
      for (const t of intervals) clearTimeout(t);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // Each bottle is pinned to a page spot (its anchor), so its viewport
  // position is recomputed every tick to follow that spot as the page
  // scrolls — this is the bottle "staying put on the page," not a re-pick.
  // resolveBottlePosition only returns null when the anchor element itself
  // is gone (not merely off-screen), so scrolling never drops a bottle here.
  const resolved: ResolvedBottleSlot[] = [];
  const lost: string[] = [];
  for (const b of bottles) {
    // An open letter outlives its anchor: the page can redraw underneath
    // someone who is still writing.
    const pos =
      resolveBottlePosition(b.anchor) ??
      (openIdRef.current === b.id
        ? lastPositionsRef.current.get(b.id)
        : undefined);
    if (!pos) {
      lost.push(b.id);
      continue;
    }
    lastPositionsRef.current.set(b.id, pos);
    resolved.push({ ...b, x: pos.x, y: pos.y, rotate: pos.rotate });
  }

  // Notify the manager of bottles whose anchor element was actually removed
  // from the DOM (after the commit, not during render) so it can re-place a
  // cached empty bottle.
  const lostKey = lost.join(",");
  useEffect(() => {
    for (const id of lost) onAnchorLost(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lostKey]);

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        pointerEvents: "none",
        zIndex: 2147483645,
      }}
      data-tick={tick}
    >
      {resolved.map((slot) => (
        <div
          key={slot.id}
          style={{
            position: "fixed",
            left: `${slot.x}px`,
            top: `${slot.y}px`,
            transform: "translate(-50%, -50%)",
            pointerEvents: "auto",
          }}
        >
          <MessageBottle
            notes={slot.isEmpty ? [] : (slot.notes ?? [])}
            authorColor={slot.authorColor}
            canReply={slot.canReply}
            justPlaced={slot.justPlaced}
            canSeal={canSeal}
            onSeal={(text, meta) => onSeal(slot.id, text, slot.anchor, meta)}
            onOpened={() => {
              openIdRef.current = slot.id;
              onOpened(slot.id);
            }}
            onClosed={() => {
              openIdRef.current = null;
              onClosed(slot.id);
            }}
            onDismissPlaced={() => {
              openIdRef.current = null;
              onDismissPlaced(slot.id);
            }}
            rotateDeg={slot.rotate}
            portalContainer={portalContainer}
          />
        </div>
      ))}
    </div>
  );
}
