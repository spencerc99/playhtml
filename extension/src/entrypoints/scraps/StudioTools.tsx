// ABOUTME: The studio's controls around the canvas: the way back and undo/redo at the top-left,
// ABOUTME: the views (front/back, sources) at the top-right, and the shortcut list's button.

import type { BackShows } from "./collageRecord";
import React from "react";
import { ACCEL_KEY_NAME } from "./studioKeymap";

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.3,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

function Glyph({ children }: { children: React.ReactNode }) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      {children}
    </svg>
  );
}

const UNDO = (
  <Glyph>
    <path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H6" {...STROKE} />
    <path d="M5.5 3.5l-3 3 3 3" {...STROKE} />
  </Glyph>
);

const REDO = (
  <Glyph>
    <path d="M13.5 6.5h-7a3.5 3.5 0 0 0 0 7H10" {...STROKE} />
    <path d="M10.5 3.5l3 3-3 3" {...STROKE} />
  </Glyph>
);

const KEYS = (
  <Glyph>
    <rect x="1.5" y="4.5" width="13" height="8" rx="1.5" {...STROKE} />
    <path d="M4 7h.01M6.5 7h.01M9 7h.01M11.5 7h.01M5 10h6" {...STROKE} />
  </Glyph>
);

/** A small speaker, with sound waves when sounds are on. */
const SOUND_ON = (
  <Glyph>
    <path d="M2.5 6h2.5l3.5-3v10L5 10H2.5z" {...STROKE} />
    <path d="M10.5 5.8a3 3 0 0 1 0 4.4M12.3 4a5.5 5.5 0 0 1 0 8" {...STROKE} />
  </Glyph>
);

const SOUND_OFF = (
  <Glyph>
    <path d="M2.5 6h2.5l3.5-3v10L5 10H2.5z" {...STROKE} />
    <path d="M11 6.2l3 3.6M14 6.2l-3 3.6" {...STROKE} />
  </Glyph>
);

/** Two links of a chain: each piece has a page behind it. */
const SOURCES = (
  <Glyph>
    <path d="M7 9a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2L8.2 3.6" {...STROKE} />
    <path d="M9 7a3 3 0 0 0-4.2 0L2.5 9.3a3 3 0 0 0 4.2 4.2l1.1-1.1" {...STROKE} />
  </Glyph>
);

/** A card with an arrow swinging around it: turn the collage over. */
const TURN_OVER = (
  <Glyph>
    <rect x="4.5" y="3.5" width="7" height="9" rx="0.8" {...STROKE} />
    <path d="M2 9.5a6 3 0 0 0 12 0" {...STROKE} />
    <path d="M12.2 11.4l1.8-1.9.5 2.4" {...STROKE} />
  </Glyph>
);

interface StudioToolsProps {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /**
   * Leaves the studio for the history, writing pending work first. Absent
   * where there is nowhere to go back to, such as a shared collage.
   */
  onBack?: () => void;
}

export function StudioTools({
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onBack,
}: StudioToolsProps) {
  return (
    <div className="collage-stage-top">
      {onBack && (
        <button
          type="button"
          className="collage-leave"
          aria-label="back to collages"
          onClick={onBack}
        >
          &#8592;<span className="collage-leave__word"> collages</span>
        </button>
      )}
      <div className="collage-tools" role="toolbar" aria-label="History">
        <button
          type="button"
          className="collage-glyph"
          title={`Undo (${ACCEL_KEY_NAME} + Z)`}
          aria-label="Undo"
          disabled={!canUndo}
          onClick={onUndo}
        >
          {UNDO}
        </button>
        <button
          type="button"
          className="collage-glyph"
          title={`Redo (${ACCEL_KEY_NAME} + shift + Z)`}
          aria-label="Redo"
          disabled={!canRedo}
          onClick={onRedo}
        >
          {REDO}
        </button>
      </div>
    </div>
  );
}

interface StudioViewsProps {
  /** Whether the collage is showing its back. */
  turnedOver: boolean;
  /** Whether the sources view is left on. */
  sourcesOn: boolean;
  canShowSources: boolean;
  onTurnOver: () => void;
  onSources: () => void;
  /**
   * What the back lists under each site, and how to change it. Offered only
   * while the back is showing, where the choice can be seen taking effect.
   */
  backShows?: BackShows;
  onBackShows?: (shows: BackShows) => void;
}

const BACK_CHOICES: { shows: BackShows; label: string; title: string }[] = [
  { shows: "pieces", label: "pieces", title: "List each site's pieces on the back" },
  { shows: "titles", label: "titles", title: "List each site's page titles on the back" },
];

/**
 * Ways of looking at the collage: its back, and where each piece came from.
 * While the back is showing, the second place holds what the back lists.
 */
export function StudioViews({
  turnedOver,
  sourcesOn,
  canShowSources,
  onTurnOver,
  onSources,
  backShows,
  onBackShows,
}: StudioViewsProps) {
  const choosingBack = turnedOver && backShows !== undefined && onBackShows !== undefined;
  return (
    <div className="collage-views" role="toolbar" aria-label="Views">
      <button
        type="button"
        className={`collage-view${turnedOver ? " collage-view--on" : ""}`}
        title={turnedOver ? "Turn face up (T or esc)" : "Turn over to read the sources (T)"}
        aria-label="Turn the collage over"
        aria-pressed={turnedOver}
        onClick={onTurnOver}
      >
        {TURN_OVER}
        <span>front / back</span>
      </button>
      <span className="collage-piece-actions__rule" aria-hidden="true" />
      {choosingBack ? (
        <div role="group" aria-label="The back lists" style={{ display: "contents" }}>
          {BACK_CHOICES.map((choice) => (
            <button
              key={choice.shows}
              type="button"
              className={`collage-view${backShows === choice.shows ? " collage-view--on" : ""}`}
              title={choice.title}
              aria-pressed={backShows === choice.shows}
              onClick={() => onBackShows(choice.shows)}
            >
              <span>{choice.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <button
          type="button"
          className={`collage-view${sourcesOn && canShowSources ? " collage-view--on" : ""}`}
          title="Show where each piece came from (or hold i)"
          aria-label="Show sources"
          aria-pressed={sourcesOn && canShowSources}
          disabled={!canShowSources}
          onClick={onSources}
        >
          {SOURCES}
          <span>sources</span>
        </button>
      )}
    </div>
  );
}

/** Opens the list of keyboard shortcuts; it sits with saving and export. */
export function KeysButton({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`collage-keys-button${open ? " collage-keys-button--on" : ""}`}
      title="Keyboard shortcuts (?)"
      aria-label="Keyboard shortcuts"
      aria-pressed={open}
      onClick={onToggle}
    >
      {KEYS}
      <span>keys</span>
    </button>
  );
}

/** Turns the collage's sounds on or off; it sits beside the shortcut list. */
export function SoundButton({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className="collage-keys-button"
      title={on ? "Turn sounds off" : "Turn sounds on"}
      aria-label="Sounds"
      aria-pressed={on}
      onClick={onToggle}
    >
      {on ? SOUND_ON : SOUND_OFF}
      <span>{on ? "sound" : "muted"}</span>
    </button>
  );
}
