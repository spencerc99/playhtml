// ABOUTME: "When" selector for the movement page: a collapsed pill that opens the shared WhenPanel.
// ABOUTME: Picks a day span and time of day over the calendar heatmap, plus playback and capture controls.

import React, { useRef, useEffect, useMemo, useState } from "react";
import type { TimeOfDayFilter } from "../config";
import type { DayRange } from "../utils/dayRange";
import { formatDateRange } from "./DayGrid";
import { describeWhen, WHEN_PANEL_WIDTH, WhenPanel } from "./WhenPanel";

const ACCENT_TEAL = "var(--wwo-accent-teal, #4a9a8a)";
const TEXT = "var(--wwo-text, #3d3833)";
const TEXT_MUTED = "color-mix(in srgb, var(--wwo-ink, #3d3833) 55%, transparent)";
const TEXT_FAINT = "color-mix(in srgb, var(--wwo-ink, #3d3833) 35%, transparent)";

interface DaySelectorProps {
  dayCounts: Map<string, number>;
  selectedDays: DayRange | null;
  onSelectDays: (days: DayRange | null) => void;
  timeOfDay: TimeOfDayFilter | null;
  onSetTimeOfDay: (timeOfDay: TimeOfDayFilter | null) => void;
  playbackMode: "cycle" | "loop";
  onTogglePlaybackMode: () => void;
  onCapture: () => void;
}

export const DaySelector: React.FC<DaySelectorProps> = ({
  dayCounts,
  selectedDays,
  onSelectDays,
  timeOfDay,
  onSetTimeOfDay,
  playbackMode,
  onTogglePlaybackMode,
  onCapture,
}) => {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const sortedDays = useMemo(() => [...dayCounts.keys()].sort(), [dayCounts]);

  // Close on click outside
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const collapsedLabel = describeWhen(
    selectedDays,
    timeOfDay,
    sortedDays.length > 0
      ? formatDateRange(sortedDays[0], sortedDays[sortedDays.length - 1])
      : "",
  );
  const narrowed = selectedDays !== null || timeOfDay !== null;

  if (sortedDays.length === 0) return null;

  return (
    <div
      ref={panelRef}
      style={{
        position: "absolute",
        bottom: 16,
        left: 16,
        zIndex: 100,
        pointerEvents: "auto",
      }}
    >
      {open ? (
        <div
          style={{
            background: "color-mix(in srgb, var(--wwo-bg, #faf9f6) 95%, transparent)",
            border: "1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 12%, transparent)",
            borderRadius: 6,
            backdropFilter: "blur(8px)",
            display: "flex",
            flexDirection: "column",
            width: WHEN_PANEL_WIDTH,
            maxHeight: "calc(100vh - 32px)",
            overflowY: "auto",
          }}
        >
          {/* Header */}
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "6px 10px 4px",
              borderBottom: "1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 8%, transparent)",
            }}
          >
            <span
              style={{
                fontFamily: "'Lora', Georgia, serif",
                fontSize: 12,
                fontWeight: 600,
                color: TEXT,
              }}
            >
              when
            </span>
            <button
              onClick={() => setOpen(false)}
              style={{
                ...btnStyle,
                padding: "1px 5px",
                fontSize: 11,
                lineHeight: 1,
              }}
            >
              {"\u00D7"}
            </button>
          </div>

          <WhenPanel
            dayCounts={dayCounts}
            days={selectedDays}
            onDays={onSelectDays}
            timeOfDay={timeOfDay}
            onTimeOfDay={onSetTimeOfDay}
            gridStyle={{ flex: "none", maxHeight: "min(300px, 40vh)" }}
          />

          {/* Controls row */}
          <div
            style={{
              display: "flex",
              gap: 6,
              padding: "5px 10px 6px",
              borderTop: "1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 8%, transparent)",
              alignItems: "center",
            }}
          >
            <button onClick={onTogglePlaybackMode} style={btnStyle}>
              {playbackMode === "loop" ? "loop" : "cycle"}
            </button>
            <button onClick={onCapture} style={btnStyle}>
              capture
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setOpen(true)}
          style={{
            background: "color-mix(in srgb, var(--wwo-bg, #faf9f6) 92%, transparent)",
            border: "1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 12%, transparent)",
            borderRadius: 4,
            padding: "6px 12px",
            backdropFilter: "blur(6px)",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 6,
          }}
        >
          <span
            style={{
              fontFamily: "'Martian Mono', monospace",
              fontSize: 10,
              fontWeight: 500,
              color: narrowed ? ACCENT_TEAL : TEXT_MUTED,
            }}
          >
            {collapsedLabel}
          </span>
          <span
            style={{
              fontFamily: "'Martian Mono', monospace",
              fontSize: 8,
              color: TEXT_FAINT,
            }}
          >
            {"\u25BC"}
          </span>
        </button>
      )}
    </div>
  );
};

const btnStyle: React.CSSProperties = {
  background: "color-mix(in srgb, var(--wwo-bg, #faf9f6) 92%, transparent)",
  border: "1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 12%, transparent)",
  borderRadius: 3,
  padding: "3px 8px",
  fontFamily: "'Martian Mono', monospace",
  fontSize: 9,
  cursor: "pointer",
  color: TEXT_MUTED,
  letterSpacing: "0.3px",
};
