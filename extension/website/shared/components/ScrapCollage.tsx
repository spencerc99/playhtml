// ABOUTME: Curates collected image scraps and arranges them in a deterministic scatter collage.
// ABOUTME: Shows source provenance on hover and links each surviving image to its page.

import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useSwipe } from "../hooks/useSwipe";
import { usePrefersReducedMotion } from "../hooks/usePrefersReducedMotion";
import {
  backingFor,
  hasOwnFill,
  inkNeedsBacking,
  fadedIconInk,
  type ScrapGround,
} from "../utils/scrapLegibility";
import {
  ANY_TIME,
  isAnyTime,
  ScrapFilters,
  scrapPassesFilters,
  type ScrapKindFilter,
  type ScrapShapeFilter,
  type ScrapWhenFilter,
} from "./ScrapFilters";
import type { FilterChip } from "../utils/eventUtils";
import { hasExactScrapSearch } from "../utils/scrapFilters";
import { hashString, seededRandom } from "../utils/styleUtils";
import { packField } from "../utils/scrapPacking";
import { buttonIconStyle, iconSizedInEms } from "../utils/buttonIcon";
import { ScrapLightbox, type ScrapOrigin } from "./ScrapLightbox";
import {
  prioritizeScrapPreviews,
  useScrapImageSrc,
} from "../utils/scrapImageSource";
import {
  canonicalButtonKey,
  canonicalCursorKey,
  canonicalHeadingKey,
  canonicalImageKey,
  canonicalSvgIconKey,
} from "../utils/scrapIdentity";

import {
  groupScrapEncounters,
  photoKey,
  type ScrapSource,
} from "../utils/scrapPhotoGroups";
import {
  orderScrapArchive,
  SCRAP_GROUP_OPTIONS,
  scrapEncounters,
  type ScrapGroupBy,
} from "../utils/scrapArchiveOrder";
import { traceGroupOutline } from "../utils/scrapGroupOutline";

/**
 * Where a scrap sat on the page it was taken from: its centre in document
 * coordinates, plus that document's scroll size. Absent on scraps collected
 * before the extension recorded it.
 */
export interface ScrapPosition {
  pageX: number;
  pageY: number;
  pageWidth: number;
  pageHeight: number;
}

interface ScrapItemBase {
  sources?: ScrapSource[];
  encounterCount?: number;
  encounterDay?: string;
  id: string;
  key: string;
  pageTitle: string;
  faviconUrl?: string;
  domain: string;
  pageUrl: string;
  ts: number;
  position?: ScrapPosition;
}

export type ScrapItem = ScrapItemBase &
  (
    | {
        kind: "image";
        src: string;
        contentHash?: string;
        /** The picture it shows, shared by versions of it from the same site. */
        picture?: string;
        alt?: string;
        naturalWidth: number;
        naturalHeight: number;
      }
    | {
        kind: "button";
        text: string;
        styles: Record<string, string>;
        innerSvg?: string;
        trailingSvg?: string;
        backdropColor?: string;
      }
    | {
        kind: "svg-icon";
        markup: string;
        width: number;
        height: number;
      }
    | {
        kind: "heading";
        text: string;
        level: 1 | 2 | 3;
        styles: Record<string, string>;
        /** A heading is words-material: it never carries a backdrop. */
        backdropColor?: never;
      }
    | {
        kind: "cursor";
        url: string;
        hotspotX?: number;
        hotspotY?: number;
      }
  );

interface CurateScrapsOptions {
  perDomainCap?: number;
  targetCount?: number;
  seed: number;
}

interface ScrapCollageProps {
  items: ScrapItem[];
  seed: number;
  targetCount?: number;
  perDomainCap?: number;
  showKindFilter?: boolean;
  /** Which view the collage opens in; the drifting tide unless told otherwise. */
  initialView?: ScrapView;
  /**
   * Holds the drift to one layout, for a collage shown without the view
   * switch. Left out, the drift opens in the layout the reader last chose.
   */
  fixedDriftLayout?: DriftLayout;
  /**
   * Permanently removes these scraps. When given, the examine view offers to
   * delete a scrap and the controls offer to delete whatever the filters show.
   */
  onDeleteScraps?: (items: ScrapItem[]) => Promise<void>;
  /**
   * How closely a scrap matches the search by what it shows rather than by its
   * words, or undefined when it does not. Scraps it scores join the keyword
   * matches, and the archive lists them closest first.
   */
  meaningScore?: (item: ScrapItem, search: string) => number | undefined;
  /** Hears the search words as they are typed, for a page that scores them. */
  onSearchChange?: (search: string) => void;
  /** Sits under the filters, for controls that change how search works. */
  searchTools?: React.ReactNode;
  /**
   * Saves the drifting arrangement as it stands. When given, the drift view's
   * controls offer to export it. Where the browser only saves from a tap, it
   * resolves to a save the controls run from the next tap.
   */
  onExportDrift?: (
    arrangement: DriftArrangement,
  ) => Promise<void | (() => Promise<void>)>;
}

/** One scrap where the drift has it, in the stage's own pixels. */
export interface DriftPlacement {
  item: ScrapItem;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
}

/** The drift view as it was on screen: the stage's size and every scrap on it. */
export interface DriftArrangement {
  width: number;
  height: number;
  scraps: DriftPlacement[];
}

type DriftExportStep = "idle" | "exporting" | "ready" | "failed";

export type ScrapView = "drift" | "archive";
export type ScrapDisplay = "pile" | "grid";
/** The collage always piles its scraps; the layout helpers still accept "grid". */
const COLLAGE_DISPLAY: ScrapDisplay = "pile";
/**
 * How the drift lays its scraps out: a loose, overlapping pile ("drift" in
 * the view switch), or every scrap packed at its own size, newest first and
 * grouped by page, in a field that scrolls back through history ("packed").
 */
export type DriftLayout = "pile" | "packed";
const DRIFT_LAYOUT_STORAGE_KEY = "scraps-drift-layout";
function readDriftLayout(): DriftLayout {
  try {
    return localStorage.getItem(DRIFT_LAYOUT_STORAGE_KEY) === "packed"
      ? "packed"
      : "pile";
  } catch {
    return "pile";
  }
}
/** Space the packed field keeps clear at its edges. */
const PACKED_INSET = 8;
/** Room under the packed field so its last scraps scroll clear of the controls. */
const PACKED_BOTTOM_ROOM = 160;
/** How many more scraps the packed field takes each time the reader nears its end. */
const PACKED_CHUNK = 160;
/** Space between groups in the packed field, so each outline stands clear. */
const PACKED_GROUP_GAP = 16;
/** How far a group's outline sits outside its scraps in the packed field. */
const PACKED_GROUP_OUTLINE_PAD = 6;
/** Room above the first group in the packed field for its label. */
const PACKED_GROUP_LABEL_ROOM = 10;

/** A group's outline and label in the packed field. */
interface PackedGroupMark {
  group: number;
  path: string;
  labelX: number;
  labelY: number;
}

/**
 * Outlines each group in `groups` around the scraps of it in `layout`, with
 * a label spot at the top of its outline. Tilted scraps are outlined by the
 * box that holds them once turned.
 */
function buildPackedGroupMarks(
  layout: readonly ScrapLayout[],
  groupOf: (item: ScrapItem) => number,
  groups: ReadonlySet<number>,
): PackedGroupMark[] {
  const boxes = new Map<
    number,
    { x: number; y: number; width: number; height: number }[]
  >();
  for (const scrap of layout) {
    const group = groupOf(scrap.item);
    if (!groups.has(group)) continue;
    const turn = (Math.abs(scrap.rotation) * Math.PI) / 180;
    const width = scrap.width * Math.cos(turn) + scrap.height * Math.sin(turn);
    const height = scrap.width * Math.sin(turn) + scrap.height * Math.cos(turn);
    const box = {
      x: scrap.x + (scrap.width - width) / 2,
      y: scrap.y + (scrap.height - height) / 2,
      width,
      height,
    };
    const list = boxes.get(group);
    if (list) list.push(box);
    else boxes.set(group, [box]);
  }
  return [...boxes].flatMap(([group, groupBoxes]) => {
    const outline = traceGroupOutline(groupBoxes, PACKED_GROUP_OUTLINE_PAD);
    return outline ? [{ group, ...outline }] : [];
  });
}
const GROUP_STORAGE_KEY = "scraps-archive-group";
/** Outlines that were turned on before grouping existed meant by site. */
const LEGACY_SOURCES_STORAGE_KEY = "scraps-archive-sources";
/** The archive's saved grouping; a retired choice reopens ungrouped. */
export function readGroupBy(): ScrapGroupBy {
  try {
    const stored = localStorage.getItem(GROUP_STORAGE_KEY);
    if (SCRAP_GROUP_OPTIONS.includes(stored as ScrapGroupBy)) {
      return stored as ScrapGroupBy;
    }
    // Grouping by kind was retired. Anyone who picked it chose grouping
    // over the older outline switch, so that switch no longer applies.
    if (stored !== null) return "none";
    return localStorage.getItem(LEGACY_SOURCES_STORAGE_KEY) === "on"
      ? "site"
      : "none";
  } catch {
    return "none";
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* The archive still regroups when storage is unavailable. */
  }
}
const GROUP_LABELS: Record<ScrapGroupBy, string> = {
  none: "no groups",
  site: "by site",
  day: "by day",
};
/** The grouping a press of the group pill moves on to. */
function nextGroupBy(current: ScrapGroupBy): ScrapGroupBy {
  const index = SCRAP_GROUP_OPTIONS.indexOf(current);
  return SCRAP_GROUP_OPTIONS[(index + 1) % SCRAP_GROUP_OPTIONS.length];
}
function archiveCell(display: ScrapDisplay) {
  return display === "pile"
    ? { width: 76, height: 74 }
    : { width: ARCHIVE_CELL_WIDTH, height: ARCHIVE_ROW_HEIGHT };
}

interface ScrapLayout {
  item: ScrapItem;
  /** Position in the tide's slot array, so a departing scrap keeps its place. */
  slotIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  zIndex: number;
  cardAbove: boolean;
  cardRightAligned: boolean;
}

const DEFAULT_PER_DOMAIN_CAP = 4;
const DEFAULT_TARGET_COUNT = 200;
const SCRAPS_PER_VIEWPORT_AREA = 5_600;
const MIN_AUTO_TARGET_COUNT = 100;
const MAX_AUTO_TARGET_COUNT = 500;
const ARCHIVE_CELL_WIDTH = 160;
const ARCHIVE_ROW_HEIGHT = 112;
const ARCHIVE_OVERSCAN_VIEWPORTS = 0.25;
const ARCHIVE_STACK_LAYER_COUNT = 3;
const TIDE_WASH_OUT_MS = 1400;
/** Bounds of the jittered gap between tide events. */
const TIDE_GAP_MIN_MS = 1000;
const TIDE_GAP_MAX_MS = 7000;
/** Share of events that arrive as a wave rather than a single scrap. */
const TIDE_WAVE_CHANCE = 1 / 6;
const TIDE_WAVE_MIN_COUNT = 2;
const TIDE_WAVE_MAX_COUNT = 4;
/** Spacing between the individual wash-outs inside one wave. */
const TIDE_WAVE_STAGGER_MIN_MS = 100;
const TIDE_WAVE_STAGGER_MAX_MS = 300;
/**
 * How far below the target the ashore count is allowed to drift before the
 * tide starts insisting on wash-ins, and how far above it may sit at all.
 */
const TIDE_BAND_BELOW = 0.15;
const TIDE_BAND_ABOVE = 0.05;
const LONG_EDGE_BY_TIER = [96, 152, 208] as const;
/** The most a piled scrap grows toward filling its cell on the shore. */
const PILE_MAX_GROWTH = 1.5;
/** How far a piled scrap strays from its cell's center, as a share of the cell. */
const PILE_JITTER = 0.35;
const CURSOR_TILE_SIZE = 48;
/** Captured font sizes range from hairline to billboard; display needs a narrower band. */
const MIN_HEADING_DISPLAY_FONT_SIZE = 11;
const MAX_HEADING_DISPLAY_FONT_SIZE = 34;
const HEADING_TILE_HEIGHT = 44;
/** Line spacing headings are drawn at, replacing the page's captured value. */
const HEADING_LINE_HEIGHT = 1.15;

export function responsiveTargetCount(width: number, height: number): number {
  if (width <= 0 || height <= 0) return DEFAULT_TARGET_COUNT;
  return clamp(
    MIN_AUTO_TARGET_COUNT,
    MAX_AUTO_TARGET_COUNT,
    Math.round((width * height) / SCRAPS_PER_VIEWPORT_AREA),
  );
}

function naturalArea(item: ScrapItem): number {
  switch (item.kind) {
    case "image":
      return item.naturalWidth * item.naturalHeight;
    case "button":
      return estimateButtonWidth(item.text) * 40;
    case "svg-icon":
      return item.width * item.height;
    case "heading": {
      const size = headingTileSize(item);
      return size.width * size.height;
    }
    case "cursor":
      return CURSOR_TILE_SIZE * CURSOR_TILE_SIZE;
  }
}

function itemOrder(item: ScrapItem, seed: number): number {
  return seededRandom(seed + hashString(item.key));
}

/**
 * Canonical identity for near-duplicate detection: two scraps with the same
 * canonical key are treated as the same underlying thing even if their raw
 * `key` differs (different computed style values, different rendered size,
 * different CDN query params). Used only for the dedup/count steps in
 * curateScraps -- `item.key` remains the identity used for layout seeding,
 * React keys, and per-item jitter so surviving tiles keep stable placement.
 */
export function canonicalScrapKey(item: ScrapItem): string {
  switch (item.kind) {
    case "image":
      return photoKey(item) ?? canonicalImageKey(item.src);
    case "button":
      return canonicalButtonKey(
        item.domain,
        item.text,
        item.styles.backgroundColor,
      );
    case "svg-icon":
      return canonicalSvgIconKey(item.domain, item.markup);
    case "heading":
      return canonicalHeadingKey(item.domain, item.text);
    case "cursor":
      return canonicalCursorKey(item.url);
  }
}

function compareDomainScraps(a: ScrapItem, b: ScrapItem, seed: number): number {
  const areaDifference = naturalArea(b) - naturalArea(a);
  if (areaDifference !== 0) return areaDifference;

  const recencyDifference = b.ts - a.ts;
  if (recencyDifference !== 0) return recencyDifference;

  const seededDifference = itemOrder(a, seed) - itemOrder(b, seed);
  if (seededDifference !== 0) return seededDifference;

  return a.key.localeCompare(b.key);
}

function newestUniqueScraps(items: ScrapItem[]): ScrapItem[] {
  return newestUniqueGroupedScraps(
    groupScrapEncounters(items, canonicalScrapKey),
  );
}

/** Selects the newest scraps after photo encounters have already been grouped. */
function newestUniqueGroupedScraps(items: ScrapItem[]): ScrapItem[] {
  const newestByCanonicalKey = new Map<string, ScrapItem>();
  for (const item of items) {
    const canonicalKey = canonicalScrapKey(item);
    const current = newestByCanonicalKey.get(canonicalKey);
    if (!current || item.ts > current.ts) {
      newestByCanonicalKey.set(canonicalKey, item);
    }
  }

  const newestByKey = new Map<string, ScrapItem>();
  for (const item of newestByCanonicalKey.values()) {
    const current = newestByKey.get(item.key);
    if (!current || item.ts > current.ts) {
      newestByKey.set(item.key, item);
    }
  }
  return Array.from(newestByKey.values());
}

/** Counts scraps the way the archive lists them, once per scrap however often it was met. */
function countUniqueGroupedScraps(items: ScrapItem[]): number {
  return newestUniqueGroupedScraps(items).length;
}

export function curateScraps(
  items: ScrapItem[],
  opts: CurateScrapsOptions,
): ScrapItem[] {
  return curateUniqueScraps(items, opts, false);
}

function curateUniqueScraps(
  items: ScrapItem[],
  opts: CurateScrapsOptions,
  alreadyUnique = true,
): ScrapItem[] {
  const perDomainCap = Math.max(
    0,
    Math.floor(opts.perDomainCap ?? DEFAULT_PER_DOMAIN_CAP),
  );
  const targetCount = Math.max(
    0,
    Math.floor(opts.targetCount ?? DEFAULT_TARGET_COUNT),
  );
  if (perDomainCap === 0 || targetCount === 0) return [];

  const scrapsByDomain = new Map<string, ScrapItem[]>();
  for (const item of alreadyUnique ? items : newestUniqueScraps(items)) {
    const domainScraps = scrapsByDomain.get(item.domain);
    if (domainScraps) {
      domainScraps.push(item);
    } else {
      scrapsByDomain.set(item.domain, [item]);
    }
  }

  const domains = Array.from(scrapsByDomain.entries())
    .map(([domain, domainScraps]) => ({
      domain,
      scraps: domainScraps
        .slice()
        .sort((a, b) => compareDomainScraps(a, b, opts.seed))
        .slice(0, perDomainCap),
    }))
    .sort((a, b) => {
      const seededDifference =
        itemOrder(a.scraps[0], opts.seed) - itemOrder(b.scraps[0], opts.seed);
      if (seededDifference !== 0) return seededDifference;
      return a.domain.localeCompare(b.domain);
    });

  const curated: ScrapItem[] = [];
  for (let domainIndex = 0; curated.length < targetCount; domainIndex += 1) {
    let addedScrap = false;
    for (const domain of domains) {
      const scrap = domain.scraps[domainIndex];
      if (!scrap) continue;
      curated.push(scrap);
      addedScrap = true;
      if (curated.length === targetCount) break;
    }
    if (!addedScrap) break;
  }

  return curated;
}

/**
 * Rotating window over the curated pool. `ashore` is the slot array currently
 * rendered; a `null` slot is bare sand a scrap has washed off and nothing has
 * yet washed into, so departures never reflow the scraps around them.
 * `offshore` is the queue of keys waiting to wash in. Both hold `item.key`
 * rather than the items themselves so the state survives re-derivation of the
 * pool.
 */
export interface TideState {
  ashore: (string | null)[];
  offshore: string[];
}

/** A tide event: one scrap in, one scrap out, or a wave taking several out. */
export type TideEventKind = "in" | "out" | "wave";

export interface TideEvent {
  kind: TideEventKind;
  /** Scraps this event moves; always 1 for "in" and "out". */
  count: number;
  /** Jittered wait before the event fires. */
  delayMs: number;
  /** Gap between the individual wash-outs of a wave; 0 for single events. */
  staggerMs: number;
}

function tideAshoreCount(state: TideState): number {
  return state.ashore.reduce(
    (count, key) => (key === null ? count : count + 1),
    0,
  );
}

function randomBetween(
  rand: () => number,
  minimum: number,
  maximum: number,
): number {
  return minimum + rand() * (maximum - minimum);
}

/**
 * Decides what the tide does next, given only the current state and a source of
 * randomness, so the rhythm is testable without timers. The ashore count is
 * allowed to breathe inside a band below the target: under the floor the tide
 * insists on bringing scraps back, at or above the target it can only shed, and
 * inside the band it goes either way. Waves only happen on the shedding side,
 * so a burst of departures is always followed by a slow, single-file refill.
 */
export function nextTideEvent(
  state: TideState,
  targetCount: number,
  rand: () => number,
): TideEvent {
  const ashoreCount = tideAshoreCount(state);
  const floor = Math.max(0, Math.floor(targetCount * (1 - TIDE_BAND_BELOW)));
  const ceiling = Math.max(1, Math.round(targetCount * (1 + TIDE_BAND_ABOVE)));
  const canWashIn = state.offshore.length > 0 && ashoreCount < ceiling;
  const canWashOut = ashoreCount > 0;

  const wantsWashIn =
    ashoreCount < floor
      ? true
      : ashoreCount >= targetCount
        ? false
        : rand() < 0.5;
  const kind: TideEventKind =
    wantsWashIn && canWashIn ? "in" : canWashOut ? "out" : "in";

  const delayMs = Math.round(
    randomBetween(rand, TIDE_GAP_MIN_MS, TIDE_GAP_MAX_MS),
  );

  if (
    kind === "out" &&
    ashoreCount > TIDE_WAVE_MIN_COUNT &&
    rand() < TIDE_WAVE_CHANCE
  ) {
    const count = Math.min(
      ashoreCount,
      Math.floor(
        randomBetween(rand, TIDE_WAVE_MIN_COUNT, TIDE_WAVE_MAX_COUNT + 1),
      ),
    );
    return {
      kind: "wave",
      count,
      delayMs,
      staggerMs: Math.round(
        randomBetween(rand, TIDE_WAVE_STAGGER_MIN_MS, TIDE_WAVE_STAGGER_MAX_MS),
      ),
    };
  }

  return { kind, count: 1, delayMs, staggerMs: 0 };
}

/**
 * Re-derives the tide from a pool, preserving the current ashore/offshore
 * ordering for keys that are still present. Keys that disappeared from the pool
 * (filter change, failed load) drop out; new keys join the back of the offshore
 * queue. Bare slots are dropped so a re-derivation starts from a full shore.
 * Used both for the initial tide and whenever the pool changes.
 */
export function deriveTideState(
  poolKeys: string[],
  targetCount: number,
  previous?: TideState,
): TideState {
  const poolKeySet = new Set(poolKeys);
  const seen = new Set<string>();
  const ordered: string[] = [];

  if (previous) {
    for (const key of [...previous.ashore, ...previous.offshore]) {
      if (key === null || !poolKeySet.has(key) || seen.has(key)) continue;
      seen.add(key);
      ordered.push(key);
    }
  }
  for (const key of poolKeys) {
    if (seen.has(key)) continue;
    seen.add(key);
    ordered.push(key);
  }

  const ashoreCount = Math.min(Math.max(0, targetCount), ordered.length);
  return {
    ashore: ordered.slice(0, ashoreCount),
    offshore: ordered.slice(ashoreCount),
  };
}

/**
 * The scrap in `slotIndex` washes out: its slot goes bare and the key joins the
 * back of the offshore queue, so it takes its turn behind everything else
 * waiting. Returns the same state when the slot is already bare or invalid.
 */
export function washOutTide(state: TideState, slotIndex: number): TideState {
  if (slotIndex < 0 || slotIndex >= state.ashore.length) return state;
  const outgoing = state.ashore[slotIndex];
  if (outgoing === null) return state;

  const ashore = state.ashore.slice();
  ashore[slotIndex] = null;
  return { ashore, offshore: [...state.offshore, outgoing] };
}

/**
 * The head of the offshore queue washes into the given bare slot. When
 * `slotIndex` is omitted (or its slot is already occupied) the tide picks the
 * first bare slot, and with no bare slot at all the scrap takes a new slot at
 * the end of the shore. Returns the same state when nothing is offshore.
 */
export function washInTide(state: TideState, slotIndex?: number): TideState {
  if (state.offshore.length === 0) return state;

  const [incoming, ...restOffshore] = state.offshore;
  const ashore = state.ashore.slice();
  const target =
    slotIndex !== undefined &&
    slotIndex >= 0 &&
    slotIndex < ashore.length &&
    ashore[slotIndex] === null
      ? slotIndex
      : ashore.indexOf(null);

  if (target === -1) {
    ashore.push(incoming);
  } else {
    ashore[target] = incoming;
  }
  return { ashore, offshore: restOffshore };
}

/** Slot indices holding a scrap, for picking which one the tide takes next. */
export function occupiedTideSlots(state: TideState): number[] {
  const slots: number[] = [];
  state.ashore.forEach((key, index) => {
    if (key !== null) slots.push(index);
  });
  return slots;
}

function placeholderColor(domain: string): string {
  const hue = hashString(domain) % 360;
  return `hsl(${hue}, 30%, 72%)`;
}

let collectedDateFormatter: Intl.DateTimeFormat | undefined;

function formatCollectedDate(timestamp: number): string {
  collectedDateFormatter ??= new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  return collectedDateFormatter.format(timestamp);
}

function clamp(minimum: number, maximum: number, value: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}

/** Characters drawn as wide as they are tall: Chinese, Japanese, Korean, emoji. */
const FULL_WIDTH_CHARACTER =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;
/** How many letters of room one full-width character takes. */
const FULL_WIDTH_LETTERS = 1.55;

/** How much room words take on a line, counted in letters. */
function letterCount(text: string): number {
  let letters = 0;
  for (const character of text) {
    letters += FULL_WIDTH_CHARACTER.test(character)
      ? FULL_WIDTH_LETTERS
      : character.length;
  }
  return letters;
}

function estimateButtonWidth(text: string): number {
  return clamp(100, 240, 48 + letterCount(text.trim()) * 8);
}

/**
 * Advance per character as a share of font size, wide enough that a broad
 * typeface still fits the tile measured for it.
 */
const HEADING_CHARACTER_ADVANCE = 0.68;
/**
 * Horizontal room a heading's words lose inside its tile: the heading's own
 * 4px sides plus the 8px sides of the patch it sits on.
 */
const HEADING_TILE_PADDING = 24;
const MAX_HEADING_TILE_WIDTH = 340;

/**
 * The size a heading is drawn at: its captured size brought into a band the
 * collage can hold, then reduced so the wording fits the width available to
 * it. A billboard headline and a hairline subhead both end up legible scraps
 * rather than clipped ones. `availableWidth` is the laid-out tile width when
 * the caller knows it, and otherwise the widest tile a heading is given.
 */
export function headingDisplayFontSize(
  styles: Record<string, string>,
  text = "",
  availableWidth = MAX_HEADING_TILE_WIDTH,
): number {
  const capturedSize = Number.parseFloat(styles.fontSize ?? "");
  const bandedSize =
    Number.isFinite(capturedSize) && capturedSize > 0
      ? clamp(
          MIN_HEADING_DISPLAY_FONT_SIZE,
          MAX_HEADING_DISPLAY_FONT_SIZE,
          capturedSize,
        )
      : MIN_HEADING_DISPLAY_FONT_SIZE;

  const characterCount = letterCount(text.trim());
  if (characterCount === 0) return bandedSize;

  const widthBudget = Math.max(
    HEADING_TILE_PADDING,
    availableWidth - HEADING_TILE_PADDING,
  );
  const sizeThatFits =
    widthBudget / (characterCount * HEADING_CHARACTER_ADVANCE);
  return Math.round(
    Math.max(MIN_HEADING_DISPLAY_FONT_SIZE, Math.min(bandedSize, sizeThatFits)),
  );
}

/**
 * The box a heading needs at display size: wide enough for its wording on one
 * line where that fits inside the widest tile a heading gets, and otherwise as
 * wide as that tile and tall enough for the lines the wording wraps onto.
 */
function headingTileSize(item: Extract<ScrapItem, { kind: "heading" }>): {
  width: number;
  height: number;
} {
  const fontSize = headingDisplayFontSize(item.styles, item.text);
  const textWidth =
    letterCount(item.text.trim()) * fontSize * HEADING_CHARACTER_ADVANCE;
  const width = clamp(
    90,
    MAX_HEADING_TILE_WIDTH,
    HEADING_TILE_PADDING + textWidth,
  );
  return { width, height: headingHeightAtWidth(item, width) };
}

/**
 * How tall a heading needs to be once its words wrap to `width`. Used both to
 * size a heading in the tide and to re-derive its height after the archive has
 * scaled its width down to a cell.
 */
function headingHeightAtWidth(
  item: Extract<ScrapItem, { kind: "heading" }>,
  width: number,
): number {
  const fontSize = headingDisplayFontSize(item.styles, item.text, width);
  const textWidth =
    letterCount(item.text.trim()) * fontSize * HEADING_CHARACTER_ADVANCE;
  const lineCount = Math.max(
    1,
    Math.ceil(textWidth / Math.max(1, width - HEADING_TILE_PADDING)),
  );
  return Math.max(
    HEADING_TILE_HEIGHT,
    lineCount * fontSize * HEADING_LINE_HEIGHT + 12,
  );
}

function imageSize(
  item: Extract<ScrapItem, { kind: "image" }>,
  tier: number,
  itemSeed: number,
): { width: number; height: number } {
  const longEdge =
    LONG_EDGE_BY_TIER[tier] * (0.92 + seededRandom(itemSeed, 1) * 0.16);
  const naturalLongEdge = Math.max(item.naturalWidth, item.naturalHeight);
  if (naturalLongEdge <= 0) return { width: 0, height: 0 };

  return {
    width: longEdge * (item.naturalWidth / naturalLongEdge),
    height: longEdge * (item.naturalHeight / naturalLongEdge),
  };
}

function svgIconSize(
  item: Extract<ScrapItem, { kind: "svg-icon" }>,
  itemSeed: number,
): { width: number; height: number } {
  if (item.width <= 0 || item.height <= 0) return { width: 0, height: 0 };

  const longEdge = 56 + seededRandom(itemSeed, 1) * 40;
  const aspect = item.width / item.height;
  if (aspect >= 1) {
    return {
      width: longEdge,
      height: longEdge / clamp(1, 2, aspect),
    };
  }

  return {
    width: longEdge * clamp(0.5, 1, aspect),
    height: longEdge,
  };
}

function itemSize(
  item: ScrapItem,
  tier: number,
  itemSeed: number,
): { width: number; height: number } {
  switch (item.kind) {
    case "image":
      return imageSize(item, tier, itemSeed);
    case "button":
      return { width: estimateButtonWidth(item.text), height: 40 };
    case "svg-icon":
      return svgIconSize(item, itemSeed);
    case "heading":
      return headingTileSize(item);
    case "cursor":
      return { width: CURSOR_TILE_SIZE, height: CURSOR_TILE_SIZE };
  }
}

function tierBounds(items: ScrapItem[]): {
  lowerArea: number;
  upperArea: number;
} {
  const sortedAreas = items
    .filter(
      (item): item is Extract<ScrapItem, { kind: "image" }> =>
        item.kind === "image",
    )
    .map(naturalArea)
    .sort((a, b) => a - b);
  return {
    lowerArea: sortedAreas[Math.floor((sortedAreas.length - 1) / 3)],
    upperArea: sortedAreas[Math.floor(((sortedAreas.length - 1) * 2) / 3)],
  };
}

function tierForItem(
  item: ScrapItem,
  lowerArea: number,
  upperArea: number,
): number {
  const area = naturalArea(item);
  return item.kind !== "image" || area <= lowerArea
    ? 0
    : area <= upperArea
      ? 1
      : 2;
}

export function buildArchiveWindow(
  items: ScrapItem[],
  width: number,
  scrollTop: number,
  viewportHeight: number,
  seed: number,
  sizeBounds = tierBounds(items),
  display: ScrapDisplay = "grid",
): { fieldHeight: number; layout: ScrapLayout[] } {
  if (items.length === 0 || width <= 0 || viewportHeight <= 0) {
    return { fieldHeight: 0, layout: [] };
  }

  const cell = archiveCell(display);
  const columnCount = Math.max(1, Math.floor(width / cell.width));
  const rowCount = Math.ceil(items.length / columnCount);
  const fieldHeight = Math.max(viewportHeight, rowCount * cell.height);
  const overscan = viewportHeight * ARCHIVE_OVERSCAN_VIEWPORTS;
  const firstRow = Math.max(
    0,
    Math.floor((scrollTop - overscan) / cell.height),
  );
  const lastRow = Math.min(
    rowCount - 1,
    Math.ceil((scrollTop + viewportHeight + overscan) / cell.height),
  );
  const layout = layoutArchiveRows(
    items,
    width,
    viewportHeight,
    scrollTop,
    seed,
    sizeBounds,
    display,
    firstRow,
    lastRow,
  );
  return { fieldHeight, layout };
}

/**
 * Lays out the archive scraps in rows `firstRow` through `lastRow`, exactly
 * where the archive window places them.
 */
function layoutArchiveRows(
  items: ScrapItem[],
  width: number,
  viewportHeight: number,
  scrollTop: number,
  seed: number,
  sizeBounds: ReturnType<typeof tierBounds>,
  display: ScrapDisplay,
  firstRow: number,
  lastRow: number,
): ScrapLayout[] {
  const cell = archiveCell(display);
  const columnCount = Math.max(1, Math.floor(width / cell.width));
  const rowCount = Math.ceil(items.length / columnCount);
  const fieldHeight = Math.max(viewportHeight, rowCount * cell.height);
  const cellWidth = width / columnCount;
  const firstIndex = Math.max(0, firstRow) * columnCount;
  const lastIndex = Math.min(items.length, (lastRow + 1) * columnCount);
  const layout: ScrapLayout[] = [];

  for (let index = firstIndex; index < lastIndex; index += 1) {
    const item = items[index];
    const itemSeed = seed + hashString(item.key);
    const tier = tierForItem(item, sizeBounds.lowerArea, sizeBounds.upperArea);
    const dimensions = itemSize(item, tier, itemSeed);
    const rotation =
      display === "pile" ? seededRandom(itemSeed, 4) * 12 - 6 : 0;
    {
      const angle = (Math.abs(rotation) * Math.PI) / 180;
      const rotatedWidth =
        dimensions.width * Math.cos(angle) +
        dimensions.height * Math.sin(angle);
      const rotatedHeight =
        dimensions.height * Math.cos(angle) +
        dimensions.width * Math.sin(angle);
      const scale = Math.min(
        1,
        (cellWidth * (display === "pile" ? 1.05 : 0.8)) / rotatedWidth,
        (cell.height * (display === "pile" ? 1.05 : 0.8)) / rotatedHeight,
      );
      dimensions.width *= scale;
      dimensions.height *= scale;
      if (item.kind === "heading") {
        // A heading's words wrap to whatever width survives the scale, so its
        // height follows from that width rather than scaling with it.
        dimensions.height = Math.min(
          cell.height,
          headingHeightAtWidth(item, dimensions.width),
        );
      }
    }
    const column = index % columnCount;
    const row = Math.floor(index / columnCount);
    const jitterX =
      (display === "pile" ? seededRandom(itemSeed, 2) - 0.5 : 0) *
      cellWidth *
      (item.kind === "image" ? 0.2 : 0.45);
    const jitterY =
      (display === "pile" ? seededRandom(itemSeed, 3) - 0.5 : 0) *
      cell.height *
      (item.kind === "image" ? 0.2 : 0.35);
    const unclampedX =
      (column + 0.5) * cellWidth + jitterX - dimensions.width / 2;
    const unclampedY =
      (row + 0.5) * cell.height + jitterY - dimensions.height / 2;
    const x = Math.max(4, Math.min(width - dimensions.width - 4, unclampedX));
    const y = Math.max(
      4,
      Math.min(fieldHeight - dimensions.height - 4, unclampedY),
    );

    layout.push({
      item,
      slotIndex: index,
      x,
      y,
      width: dimensions.width,
      height: dimensions.height,
      rotation,
      zIndex:
        Math.floor(seededRandom(itemSeed, 5) * ARCHIVE_STACK_LAYER_COUNT) + 1,
      cardAbove: y - scrollTop > viewportHeight * 0.58,
      cardRightAligned: x > width * 0.68,
    });
  }

  return layout;
}

/** A rectangle in the coordinates of a scrolling field, archive or packed. */
export interface FieldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Whether `rect` touches a tile as it is drawn, turned about its middle. */
function touchesTile(
  tile: FieldRect & { rotation: number },
  rect: FieldRect,
): boolean {
  const angle = (tile.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const tileX = tile.width / 2;
  const tileY = tile.height / 2;
  const rectX = rect.width / 2;
  const rectY = rect.height / 2;
  const dx = rect.x + rectX - (tile.x + tileX);
  const dy = rect.y + rectY - (tile.y + tileY);
  const spanCos = Math.abs(cos);
  const spanSin = Math.abs(sin);
  // Two boxes are apart when a line along either one's sides fits between them.
  return (
    Math.abs(dx) < rectX + tileX * spanCos + tileY * spanSin &&
    Math.abs(dy) < rectY + tileX * spanSin + tileY * spanCos &&
    Math.abs(dx * cos + dy * sin) < tileX + rectX * spanCos + rectY * spanSin &&
    Math.abs(dy * cos - dx * sin) < tileY + rectX * spanSin + rectY * spanCos
  );
}

/** The keys of the scraps in `layout` whose tiles touch `rect`. */
export function scrapKeysInRect(
  layout: readonly (FieldRect & {
    rotation: number;
    item: Pick<ScrapItem, "key">;
  })[],
  rect: FieldRect,
): string[] {
  return layout
    .filter((scrap) => touchesTile(scrap, rect))
    .map((scrap) => scrap.item.key);
}

/**
 * The keys of archive scraps whose tiles touch `rect`, wherever the archive
 * has scrolled: rows outside the rendered window are laid out on demand, so a
 * drag that runs past the window still catches everything under it.
 */
export function archiveKeysInRect(
  items: ScrapItem[],
  width: number,
  viewportHeight: number,
  rect: FieldRect,
  seed: number,
  sizeBounds = tierBounds(items),
  display: ScrapDisplay = "grid",
): string[] {
  if (items.length === 0 || width <= 0 || viewportHeight <= 0) return [];
  const cell = archiveCell(display);
  // Jitter and clamping can push a tile a row past its own cell.
  const firstRow = Math.floor(rect.y / cell.height) - 1;
  const lastRow = Math.ceil((rect.y + rect.height) / cell.height) + 1;
  return scrapKeysInRect(
    layoutArchiveRows(
      items,
      width,
      viewportHeight,
      0,
      seed,
      sizeBounds,
      display,
      firstRow,
      lastRow,
    ),
    rect,
  );
}

/**
 * The quiet inks a visit's outline and label are drawn in, from the site's
 * accent palette. Neighbouring visits take different inks so their edges read
 * apart where they meet.
 */
const SOURCE_TINTS = [
  "#4a9a8a",
  "#c4724e",
  "#5b8db8",
  "#d4b85c",
  "#827a72",
] as const;

/** One row's stretch of a group in the archive, outlined in its ink. */
export interface ArchiveSourceMark {
  key: string;
  /** The group this stretch belongs to, by its index in the archive order. */
  group: number;
  x: number;
  y: number;
  width: number;
  height: number;
  tint: string;
  /**
   * The scrap a label names: the visit's first, where the visit begins, or the
   * stretch's own first where a wrapped visit could not be joined to its row
   * above and so needs naming again.
   */
  labelFor: ScrapItem | null;
  /** The label repeats a visit already named on an earlier row. */
  labelRepeats: boolean;
  /**
   * The stretch joins the one on the row above, or below, edge to edge. Rows
   * join only where they sit over each other; a visit that ends at the far
   * right and resumes at the far left keeps two closed outlines instead.
   */
  continuesAbove: boolean;
  continuesBelow: boolean;
}

/**
 * Outlines the groups in the archive's visible rows. `visits` names each
 * scrap's group, and a group's scraps sit next to each other. A group that
 * wraps onto the next row gets a stretch on each row, and only its first
 * stretch is labelled. Stretches follow the archive's cells, so outlines
 * never overlap.
 */
export function buildArchiveSources(
  items: readonly ScrapItem[],
  visits: readonly number[],
  width: number,
  firstIndex: number,
  lastIndex: number,
  display: ScrapDisplay,
): ArchiveSourceMark[] {
  if (items.length === 0 || width <= 0 || lastIndex < firstIndex) return [];
  const cell = archiveCell(display);
  const columnCount = Math.max(1, Math.floor(width / cell.width));
  const cellWidth = width / columnCount;
  const marks: ArchiveSourceMark[] = [];

  let start = firstIndex;
  while (start <= lastIndex) {
    const row = Math.floor(start / columnCount);
    const rowEnd = Math.min(lastIndex, (row + 1) * columnCount - 1);
    let end = start;
    while (end < rowEnd && visits[end + 1] === visits[start]) end += 1;
    const visit = visits[start];
    const begins = start === 0 || visits[start - 1] !== visit;
    const rowStart = row * columnCount;
    const lastInRow = rowStart + columnCount - 1;
    let visitStart = start;
    while (visitStart > 0 && visits[visitStart - 1] === visit) visitStart -= 1;
    let visitEnd = end;
    while (visitEnd + 1 < visits.length && visits[visitEnd + 1] === visit) {
      visitEnd += 1;
    }
    // Columns this stretch spans, and those of its neighbours on the rows
    // above and below, so rows join only where they overlap.
    const fromColumn = start - rowStart;
    const toColumn = end - rowStart;
    const aboveFromColumn =
      Math.max(visitStart, rowStart - columnCount) - (rowStart - columnCount);
    const belowToColumn =
      Math.min(visitEnd, lastInRow + columnCount) - (lastInRow + 1);
    const continuesAbove =
      start === rowStart && !begins && aboveFromColumn <= toColumn;
    const continuesBelow =
      end === lastInRow && visitEnd > end && fromColumn <= belowToColumn;
    const labelRepeats = !begins && !continuesAbove;
    marks.push({
      key: `${visit}-${row}`,
      group: visit,
      x: fromColumn * cellWidth,
      y: row * cell.height,
      width: (end - start + 1) * cellWidth,
      height: cell.height,
      tint: SOURCE_TINTS[visit % SOURCE_TINTS.length],
      labelFor: begins || labelRepeats ? items[start] : null,
      labelRepeats,
      continuesAbove,
      continuesBelow,
    });
    start = end + 1;
  }
  return marks;
}

/**
 * How far below its row's top a group label ends: the outline sits 3px into
 * the row and its label rises 6px above it, 11px tall.
 */
const ARCHIVE_LABEL_BOTTOM = 3 - 6 + 11;

/** The group the archive is scrolled into, for the label pinned above it. */
export interface ArchivePinnedGroup {
  /** The group at the top of the view, by its index in the archive order. */
  group: number;
  /** The group after it, or null at the last group. */
  next: number | null;
  /** Rows between the top of the view and the next group's first row. */
  rowsToNext: number;
}

/**
 * Names the group whose own label has scrolled out of view at the top of the
 * archive, and how far below the next group starts, so a reader scrolling
 * through a long group still knows where they are. Null while the group at
 * the top still shows its own label.
 */
export function archivePinnedGroup(
  visits: readonly number[],
  width: number,
  scrollTop: number,
  display: ScrapDisplay,
): ArchivePinnedGroup | null {
  if (visits.length === 0 || width <= 0) return null;
  const cell = archiveCell(display);
  const columnCount = Math.max(1, Math.floor(width / cell.width));
  const row = Math.floor(Math.max(0, scrollTop) / cell.height);
  const top = Math.min(visits.length - 1, row * columnCount);
  const group = visits[top];
  let start = top;
  while (start > 0 && visits[start - 1] === group) start -= 1;
  // The group's label straddles the top edge of its first row; it is gone
  // once the view has scrolled past the label's bottom.
  const labelBottom =
    Math.floor(start / columnCount) * cell.height + ARCHIVE_LABEL_BOTTOM;
  if (scrollTop <= labelBottom) return null;
  let end = top;
  while (end + 1 < visits.length && visits[end + 1] === group) end += 1;
  const next = end + 1 < visits.length ? visits[end + 1] : null;
  return {
    group,
    next,
    rowsToNext:
      next === null
        ? 0
        : Math.max(0, Math.floor((end + 1) / columnCount) - row),
  };
}

/**
 * Where each slot sits on the shore: the slots are dealt into rows as evenly
 * as the shape allows, and each row spreads its slots across the full width.
 * Unlike a plain grid, no cells are left over at the end of the last row, so
 * the pile covers the whole field instead of leaving a bare corner.
 */
export function shoreCells(
  slotCount: number,
  width: number,
  height: number,
): { x: number; y: number; cellWidth: number; cellHeight: number }[] {
  if (slotCount === 0 || width === 0 || height === 0) return [];
  const rowCount = clamp(
    1,
    slotCount,
    Math.round(Math.sqrt((slotCount * height) / width)),
  );
  const cellHeight = height / rowCount;
  const cells: {
    x: number;
    y: number;
    cellWidth: number;
    cellHeight: number;
  }[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    // Rows differ by at most one slot, with the longer rows spread out.
    const start = Math.round((row * slotCount) / rowCount);
    const end = Math.round(((row + 1) * slotCount) / rowCount);
    const inRow = end - start;
    const cellWidth = width / inRow;
    for (let column = 0; column < inRow; column += 1) {
      cells.push({
        x: (column + 0.5) * cellWidth,
        y: (row + 0.5) * cellHeight,
        cellWidth,
        cellHeight,
      });
    }
  }
  return cells;
}

/**
 * Lays out one scrap per slot. Slots are positional, so passing `null` for a
 * bare slot keeps every other scrap exactly where it was -- the grid is sized
 * from the slot count, not from how many slots currently hold a scrap, and bare
 * slots simply render nothing.
 */
function buildLayout(
  slots: (ScrapItem | null)[],
  width: number,
  height: number,
  seed: number,
  display: ScrapDisplay,
): ScrapLayout[] {
  if (slots.length === 0 || width === 0 || height === 0) return [];

  const items = slots.filter((item): item is ScrapItem => item !== null);
  if (items.length === 0) return [];

  const { lowerArea, upperArea } = tierBounds(items);
  const aspectRatio = width / height;
  const columnCount = Math.max(
    1,
    Math.ceil(Math.sqrt(slots.length * aspectRatio)),
  );
  const rowCount = Math.ceil(slots.length / columnCount);
  const gridCellWidth = width / columnCount;
  const gridCellHeight = height / rowCount;
  const pileCells =
    display === "pile" ? shoreCells(slots.length, width, height) : [];

  return slots.flatMap((item, index) => {
    if (item === null) return [];
    const tier = tierForItem(item, lowerArea, upperArea);
    const itemSeed = seed + hashString(item.key);
    const itemDimensions = itemSize(item, tier, itemSeed);
    const pileCell = pileCells[index];
    const cellWidth = pileCell?.cellWidth ?? gridCellWidth;
    const cellHeight = pileCell?.cellHeight ?? gridCellHeight;
    if (pileCell && item.kind === "image") {
      // An image smaller than its cell grows a little toward covering it, so
      // small scraps do not leave bare paper between their neighbours. Text
      // pieces keep the size their lettering was fitted to.
      const grow = clamp(
        1,
        PILE_MAX_GROWTH,
        Math.min(
          cellWidth / itemDimensions.width,
          cellHeight / itemDimensions.height,
        ),
      );
      itemDimensions.width *= grow;
      itemDimensions.height *= grow;
    }
    if (display === "grid") {
      const scale = Math.min(
        1,
        (cellWidth * 0.8) / itemDimensions.width,
        (cellHeight * 0.8) / itemDimensions.height,
      );
      itemDimensions.width *= scale;
      itemDimensions.height *= scale;
    }
    const column = index % columnCount;
    const row = Math.floor(index / columnCount);
    const centerX = pileCell?.x ?? (column + 0.5) * cellWidth;
    const centerY = pileCell?.y ?? (row + 0.5) * cellHeight;
    // Pieces wander within their own cell rather than into a neighbour's, so
    // the pile stays loose without opening gaps.
    const jitterX =
      (display === "pile" ? seededRandom(itemSeed, 2) - 0.5 : 0) *
      cellWidth *
      PILE_JITTER;
    const jitterY =
      (display === "pile" ? seededRandom(itemSeed, 3) - 0.5 : 0) *
      cellHeight *
      PILE_JITTER;
    const unclampedX = centerX + jitterX - itemDimensions.width / 2;
    const unclampedY = centerY + jitterY - itemDimensions.height / 2;
    const x = Math.max(
      4,
      Math.min(width - itemDimensions.width - 4, unclampedX),
    );
    const y = Math.max(
      4,
      Math.min(height - itemDimensions.height - 4, unclampedY),
    );

    return [
      {
        item,
        slotIndex: index,
        x,
        y,
        width: itemDimensions.width,
        height: itemDimensions.height,
        rotation: display === "pile" ? seededRandom(itemSeed, 4) * 12 - 6 : 0,
        zIndex: Math.floor(seededRandom(itemSeed, 5) * 80) + 1,
        cardAbove: y > height * 0.58,
        cardRightAligned: x > width * 0.68,
      },
    ];
  });
}

/**
 * The packed view: every scrap at its own size, newest first and grouped by
 * the page it came from, filling each gap before the field grows downward.
 * Words keep the size the pile gives them. Positions are in field pixels.
 */
export function buildPackedField(
  items: readonly ScrapItem[],
  width: number,
  seed: number,
  /**
   * The group each scrap belongs to, when the field is grouped by site or
   * day. Groups then pack apart, with room for their outlines and labels.
   */
  groupOf?: (item: ScrapItem) => number,
): { height: number; layout: ScrapLayout[] } {
  const packing = packField(items, {
    width: width - PACKED_INSET * 2,
    seed,
    wordSize: (item) => itemSize(item, 0, seed + hashString(item.key)),
    // The field grows a chunk at a time; scraps already placed keep their spots.
    sizeBlock: PACKED_CHUNK,
    ...(groupOf ? { visitOf: groupOf, visitGap: PACKED_GROUP_GAP } : {}),
  });
  if (packing.scraps.length === 0) return { height: 0, layout: [] };
  const top = PACKED_INSET + (groupOf ? PACKED_GROUP_LABEL_ROOM : 0);
  return {
    height: packing.height + top + PACKED_BOTTOM_ROOM,
    layout: packing.scraps.map((scrap, index) => ({
      item: scrap.item,
      slotIndex: index,
      x: scrap.x + PACKED_INSET,
      y: scrap.y + top,
      width: scrap.width,
      height: scrap.height,
      rotation: scrap.rotation,
      zIndex:
        Math.floor(seededRandom(seed + hashString(scrap.item.key), 5) * 80) + 1,
      cardAbove: false,
      cardRightAligned: scrap.x > width * 0.68,
    })),
  };
}

/**
 * The packed field's scraps near the visible stretch, with their cards
 * opening away from the viewport's bottom edge.
 */
function packedWindow(
  layout: readonly ScrapLayout[],
  scrollTop: number,
  viewportHeight: number,
): ScrapLayout[] {
  const overscan = viewportHeight * ARCHIVE_OVERSCAN_VIEWPORTS;
  const top = scrollTop - overscan;
  const bottom = scrollTop + viewportHeight + overscan;
  return layout.flatMap((scrap) =>
    scrap.y + scrap.height < top || scrap.y > bottom
      ? []
      : [
          {
            ...scrap,
            cardAbove: scrap.y - scrollTop > viewportHeight * 0.58,
          },
        ],
  );
}

export const COLLAGE_STYLES = `
  .scrap-collage__controls {
    position: absolute;
    bottom: 12px;
    left: 50%;
    z-index: 300;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    box-sizing: border-box;
    width: 620px;
    max-width: calc(100% - 24px);
    padding: 8px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 20%, transparent);
    border-radius: 8px;
    background: var(--wwo-surface, #f5f0e8);
    box-shadow: 0 8px 24px color-mix(in srgb, var(--wwo-shade, #3d3833) 20%, transparent);
    pointer-events: auto;
    transform: translateX(-50%);
  }

  .scrap-collage__controls--collapsed {
    width: auto;
    padding: 0;
    border: 0;
    background: transparent;
    box-shadow: none;
  }

  .scrap-collage__controls-header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
  }

  .scrap-collage__controls-header > :not(.scrap-collage__controls-spacer) {
    flex: 0 0 auto;
  }

  /* Shuffle, save and hide share one quiet chip at the right of the panel,
     so the view and the filters lead. It is square-cornered so it reads as
     actions beside the round view and filter pills. When the panel is hidden the chip
     stays, with the way back, so shuffle and save stay at hand. */
  .scrap-collage__toolbar {
    display: flex;
    align-items: center;
    padding: 3px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 20%, transparent);
    border-radius: 8px;
    background: var(--wwo-surface, #f5f0e8);
    box-shadow: 0 4px 14px color-mix(in srgb, var(--wwo-shade, #3d3833) 18%, transparent);
    pointer-events: auto;
  }

  /* Inside the open panel the same chip sits flat, sized to the view switch. */
  .scrap-collage__toolbar--inset {
    box-sizing: border-box;
    height: 34px;
    padding: 2px;
    border-color: color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
    background: color-mix(in srgb, var(--wwo-ink, #3d3833) 5%, transparent);
    box-shadow: none;
  }

  .scrap-collage__toolbar--inset .scrap-collage__tool {
    width: 28px;
    height: 28px;
  }

  .scrap-collage__toolbar-rule {
    align-self: stretch;
    width: 1px;
    margin: 6px 3px;
    background: color-mix(in srgb, var(--wwo-ink, #3d3833) 14%, transparent);
  }

  .scrap-collage__tool {
    position: relative;
    appearance: none;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: var(--wwo-text-muted, #827a72);
    cursor: pointer;
    transition:
      background-color 120ms ease,
      color 120ms ease;
  }

  .scrap-collage__tool:hover,
  .scrap-collage__tool:focus-visible {
    background: color-mix(in srgb, var(--wwo-ink, #3d3833) 8%, transparent);
    color: var(--wwo-text, #3d3833);
    outline: none;
  }

  .scrap-collage__tool:disabled {
    cursor: default;
  }

  .scrap-collage__tool::after {
    content: attr(data-tip);
    position: absolute;
    bottom: calc(100% + 8px);
    left: 50%;
    padding: 5px 7px;
    border-radius: 4px;
    background: var(--wwo-text, #3d3833);
    color: var(--wwo-bg, #faf9f6);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    line-height: 1;
    white-space: nowrap;
    opacity: 0;
    pointer-events: none;
    transform: translateX(-50%);
    transition: opacity 120ms ease;
  }

  .scrap-collage__tool:hover::after,
  .scrap-collage__tool:focus-visible::after,
  .scrap-collage__tool--status::after {
    opacity: 1;
  }

  .scrap-collage__controls-spacer {
    flex: 1 1 auto;
  }

  .scrap-collage__controls-filters {
    padding-top: 8px;
    border-top: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 12%, transparent);
  }

  .scrap-collage__view-switch {
    display: inline-flex;
    align-items: stretch;
    box-sizing: border-box;
    height: 34px;
    padding: 2px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
    border-radius: 999px;
    background: color-mix(in srgb, var(--wwo-ink, #3d3833) 5%, transparent);
  }

  .scrap-collage__view-option {
    appearance: none;
    display: inline-flex;
    align-items: center;
    padding: 0 16px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--wwo-text-muted, #827a72);
    cursor: pointer;
    font-family: "Martian Mono", monospace;
    font-size: 11px;
    line-height: 1;
  }

  .scrap-collage__view-option[aria-pressed="true"] {
    background: var(--wwo-bg, #faf9f6);
    box-shadow: 0 1px 4px color-mix(in srgb, var(--wwo-shade, #3d3833) 18%, transparent);
    color: var(--wwo-text, #3d3833);
  }

  /* The group pick: a pill that wears the switch's edge and moves through
     no groups, by site and by day with each press. It carries the collage
     studio's chain mark and turns teal while its outlines show. */
  .scrap-collage__order-pick {
    appearance: none;
    box-sizing: border-box;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 28px;
    margin: 0;
    padding: 0 10px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
    border-radius: 999px;
    background: color-mix(in srgb, var(--wwo-ink, #3d3833) 5%, transparent);
    color: var(--wwo-text-secondary, #5c554e);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    line-height: 1;
    cursor: pointer;
  }

  .scrap-collage__order-pick:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--wwo-accent-teal, #4a9a8a) 45%, transparent);
    outline-offset: 1px;
  }

  .scrap-collage__order-pick--on {
    border-color: color-mix(in srgb, var(--wwo-accent-teal, #4a9a8a) 70%, transparent);
    background: color-mix(in srgb, var(--wwo-accent-teal, #4a9a8a) 12%, transparent);
    color: var(--wwo-teal-text, #2f6b60);
  }

  .scrap-collage__view-option:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--wwo-accent-teal, #4a9a8a) 45%, transparent);
    outline-offset: 1px;
  }

  .scrap-collage__archive-summary {
    color: var(--wwo-text-muted, #827a72);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    white-space: nowrap;
  }

  .scrap-collage__filter {
    appearance: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    box-sizing: border-box;
    height: 28px;
    padding: 0 11px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
    border-radius: 999px;
    background: transparent;
    color: var(--wwo-text, #3d3833);
    cursor: pointer;
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    line-height: 1;
    white-space: nowrap;
    transition:
      border-color 120ms ease,
      box-shadow 120ms ease,
      background-color 120ms ease;
  }

  .scrap-collage__filter:hover {
    border-color: color-mix(in srgb, var(--wwo-ink, #3d3833) 38%, transparent);
  }

  .scrap-collage__filter:focus-visible {
    outline: none;
    border-color: var(--wwo-accent-teal, #4a9a8a);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--wwo-accent-teal, #4a9a8a) 16%, transparent);
  }

  .scrap-collage__bulk-delete {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: flex-end;
    gap: 8px;
    margin-top: -4px;
    color: var(--wwo-text-faint, #a39b92);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
  }

  .scrap-collage__text-action {
    appearance: none;
    padding: 0;
    border: 0;
    background: none;
    color: var(--wwo-text-faint, #a39b92);
    font: inherit;
    cursor: pointer;
  }

  .scrap-collage__text-action:hover,
  .scrap-collage__text-action:focus-visible {
    color: var(--wwo-text, #3d3833);
    text-decoration: underline;
    outline: none;
  }

  .scrap-collage__text-action--danger {
    color: var(--wwo-error-text, #a8553f);
  }

  .scrap-collage__text-action--danger:hover,
  .scrap-collage__text-action--danger:focus-visible {
    color: var(--wwo-error-text, #91462f);
  }

  .scrap-collage__text-action:disabled {
    cursor: default;
    opacity: 0.6;
    text-decoration: none;
  }

  @media (max-width: 619px) {
    .scrap-collage__view-option {
      padding: 0 11px;
    }
  }

  /* The header takes flicks on a touch screen, so the page must not scroll
     under them. On a phone the panel also gives back some of its padding. */
  @media (pointer: coarse) {
    .scrap-collage__controls-header,
    .scrap-collage__controls--collapsed [aria-expanded="false"] {
      touch-action: none;
    }
  }

  @media (pointer: coarse) and (max-width: 619px) {
    .scrap-collage__controls {
      bottom: 8px;
      gap: 6px;
      max-width: calc(100% - 16px);
      padding: 6px;
    }
  }

  .scrap-collage__scroll {
    position: absolute;
    inset: 0;
    overflow-y: auto;
    overflow-x: hidden;
    height: 100%;
  }

  .scrap-collage__field {
    position: relative;
    width: 100%;
  }

  /* A visit's stretch of the archive: a dotted edge in its ink, under the
     scraps, with the page it came from written on the top edge like a
     fieldset legend. It is a note on the archive, never a control. */
  .scrap-collage__source {
    position: absolute;
    box-sizing: border-box;
    border: 1px dotted var(--source-tint);
    border-radius: 4px;
    pointer-events: none;
  }

  .scrap-collage__source--from-above {
    border-top-color: transparent;
    border-top-left-radius: 0;
    border-top-right-radius: 0;
  }

  .scrap-collage__source--onto-below {
    border-bottom-color: transparent;
    border-bottom-left-radius: 0;
    border-bottom-right-radius: 0;
  }

  /* The packed field's groups: one dotted line traced around each group's
     scraps, in its ink, under the scraps. */
  .scrap-collage__packed-sources {
    position: absolute;
    left: 0;
    top: 0;
    overflow: visible;
    fill: none;
    stroke-width: 1;
    stroke-dasharray: 1 2;
    pointer-events: none;
  }

  /* A group's name, written on its outline like a fieldset legend. It sits
     above the scraps so one leaning over the edge never hides it, and under
     a lifted scrap or a selection. */
  .scrap-collage__source-label {
    position: absolute;
    z-index: 150;
    box-sizing: border-box;
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 0 3px;
    background: var(--wwo-bg, #faf9f6);
    color: var(--wwo-text-muted, #827a72);
    font-family: "Martian Mono", monospace;
    font-size: 8px;
    line-height: 11px;
    letter-spacing: 0.02em;
    white-space: nowrap;
    pointer-events: none;
  }

  /* The group scrolled into, pinned while its own label is out of view,
     with how far below the next group starts. */
  .scrap-collage__pinned-group {
    position: absolute;
    top: 8px;
    left: 10px;
    z-index: 160;
    display: flex;
    align-items: baseline;
    gap: 10px;
    max-width: calc(100% - 20px);
    padding: 4px 9px;
    border: 1px dashed var(--source-tint);
    border-radius: 999px;
    background: color-mix(in srgb, var(--wwo-bg, #faf9f6) 94%, transparent);
    box-shadow: 0 1px 4px color-mix(in srgb, var(--wwo-shade, #3d3833) 12%, transparent);
    color: var(--wwo-text-muted, #827a72);
    font-family: "Martian Mono", monospace;
    font-size: 10px;
    line-height: 1.2;
    white-space: nowrap;
    pointer-events: none;
  }

  .scrap-collage__pinned-current {
    overflow: hidden;
    color: var(--source-tint);
    text-overflow: ellipsis;
  }

  .scrap-collage__pinned-next {
    flex: 0 0 auto;
    font-size: 9px;
  }

  .scrap-collage__source-mark {
    display: block;
    flex: 0 0 auto;
    width: 9px;
    height: 9px;
    object-fit: contain;
  }

  .scrap-collage__source-text {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .scrap-collage__source-domain {
    color: var(--source-tint);
  }

  .scrap-collage__tile {
    position: absolute;
    display: block;
    color: inherit;
    text-decoration: none;
    transform: rotate(var(--scrap-rotation));
    transform-origin: center;
    transition: transform 160ms ease, filter 160ms ease;
  }

  /* Packed scraps glide to their places when the drift switches to packed or
     the set on shore changes, rather than jumping. */
  .scrap-collage__tile--packed {
    transition:
      left 420ms ease,
      top 420ms ease,
      width 420ms ease,
      height 420ms ease,
      transform 160ms ease,
      filter 160ms ease;
  }

  @media (prefers-reduced-motion: reduce) {
    .scrap-collage__tile--packed {
      transition: none;
    }
  }

  .scrap-collage__tile:hover,
  .scrap-collage__tile:focus-visible {
    z-index: 200 !important;
    transform: rotate(var(--scrap-rotation)) scale(1.06) translateY(-4px);
    filter: drop-shadow(0 12px 12px color-mix(in srgb, var(--wwo-shade, #3d3833) 20%, transparent));
    outline: none;
  }

  .scrap-collage__tile--selected,
  .scrap-collage__tile--selected:hover,
  .scrap-collage__tile--selected:focus-visible {
    outline: 2px solid var(--wwo-accent-teal, #4a9a8a);
    outline-offset: 3px;
    border-radius: 2px;
  }

  /* A drag across a selectable field draws a selection, never a text one. */
  .scrap-collage__scroll--selectable {
    user-select: none;
    -webkit-user-select: none;
  }

  /* While a selection is being dragged out, tiles stop answering the pointer
     so their hover lift and provenance cards stay out of the way. */

  .scrap-collage__scroll--selecting .scrap-collage__tile {
    pointer-events: none;
  }

  .scrap-collage__marquee {
    position: absolute;
    z-index: 250;
    box-sizing: border-box;
    border: 1px dashed var(--wwo-accent-teal, #4a9a8a);
    border-radius: 2px;
    background: color-mix(in srgb, var(--wwo-accent-teal, #4a9a8a) 10%, transparent);
    pointer-events: none;
  }

  .scrap-collage__selection-hint {
    margin-right: auto;
  }

  .scrap-collage__image {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
    object-fit: contain;
  }

  .scrap-collage__swatch {
    position: absolute;
    inset: 0;
    display: block;
    pointer-events: none;
    transition: opacity 420ms ease;
  }

  .scrap-collage__swatch--settled {
    opacity: 0;
  }

  .scrap-collage__tile--washing-in {
    animation: scrap-collage-wash-in 900ms ease forwards;
  }

  .scrap-collage__tile--washing-out {
    animation: scrap-collage-wash-out ${TIDE_WASH_OUT_MS}ms ease forwards;
    pointer-events: none;
  }

  @keyframes scrap-collage-wash-in {
    from {
      opacity: 0;
      transform: rotate(var(--scrap-rotation)) translateY(-18px);
    }
    to {
      opacity: 1;
      transform: rotate(var(--scrap-rotation)) translateY(0);
    }
  }

  @keyframes scrap-collage-wash-out {
    from {
      opacity: 1;
      transform: rotate(var(--scrap-rotation)) translateY(0);
    }
    to {
      opacity: 0;
      transform: rotate(var(--scrap-rotation)) translateY(30px);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .scrap-collage__swatch {
      transition: none;
    }

    .scrap-collage__tile--washing-in,
    .scrap-collage__tile--washing-out {
      animation: none;
    }
  }

  .scrap-collage__button {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    pointer-events: none;
  }

  .scrap-collage__button-icon {
    pointer-events: none;
  }

  .scrap-collage__button-icon--legacy > svg {
    width: 100%;
    height: 100%;
    display: block;
  }

  .scrap-collage__svg {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .scrap-collage__svg > svg {
    max-width: 100%;
    max-height: 100%;
    display: block;
  }

  /* The torn-out patch: the element's box plus an even margin, square edges. */
  .scrap-collage__backdrop {
    box-sizing: border-box;
    display: flex;
    width: 100%;
    height: 100%;
    padding: 3px;
    align-items: center;
    justify-content: center;
    pointer-events: none;
  }

  .scrap-collage__backdrop--ink {
    /* A faint checkerboard: the backing is ours, not the page's. */
    background-image: conic-gradient(
      rgba(255, 255, 255, 0.08) 25%,
      transparent 0 50%,
      rgba(255, 255, 255, 0.08) 0 75%,
      transparent 0
    );
    background-size: 8px 8px;
    padding: 4px 8px;
    border-radius: 3px;
    box-shadow: 0 1px 2px rgba(40, 30, 20, 0.25);
  }

  /* The light counterpart of the ink chequer, for dark lettering. */
  .scrap-collage__backdrop--checker {
    background-image: conic-gradient(
      rgba(61, 56, 51, 0.07) 25%,
      transparent 0 50%,
      rgba(61, 56, 51, 0.07) 0 75%,
      transparent 0
    );
    background-size: 8px 8px;
    padding: 4px 8px;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px rgba(61, 56, 51, 0.1);
  }

  .scrap-collage__heading {
    box-sizing: border-box;
    display: flex;
    width: 100%;
    height: 100%;
    padding: 0 4px;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    text-align: center;
    /* Wording too long for its tile at the smallest legible size wraps and
       breaks rather than running off the edge. */
    overflow-wrap: anywhere;
    pointer-events: none;
  }

  .scrap-collage__cursor {
    position: absolute;
    left: 50%;
    top: 50%;
    width: 32px;
    height: 32px;
    display: block;
    object-fit: contain;
    image-rendering: pixelated;
    pointer-events: none;
    transform: translate(-50%, -50%);
  }

  .scrap-collage__provenance {
    position: absolute;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    width: max-content;
    max-width: 240px;
    padding: 9px 10px;
    border: 1px solid color-mix(in srgb, var(--wwo-ink, #3d3833) 18%, transparent);
    border-radius: 3px;
    background: color-mix(in srgb, var(--wwo-bg, #faf9f6) 96%, transparent);
    box-shadow: 0 6px 18px color-mix(in srgb, var(--wwo-shade, #3d3833) 14%, transparent);
    color: var(--wwo-text, #3d3833);
    font-family: "Martian Mono", monospace;
    font-size: 9px;
    line-height: 1.45;
    opacity: 0;
    pointer-events: none;
    transform: translateY(3px);
    transition: opacity 120ms ease, transform 120ms ease;
  }

  .scrap-collage__tile:hover .scrap-collage__provenance,
  .scrap-collage__tile:focus-visible .scrap-collage__provenance {
    opacity: 1;
    transform: translateY(0);
  }

  .scrap-collage__favicon {
    width: 18px;
    height: 18px;
    flex: 0 0 18px;
    border-radius: 3px;
    object-fit: cover;
  }

  .scrap-collage__details {
    display: block;
    min-width: 0;
  }

  .scrap-collage__title {
    display: block;
    max-width: 196px;
    overflow: hidden;
    color: var(--wwo-text, #3d3833);
    font-weight: 600;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .scrap-collage__metadata {
    display: block;
    margin-top: 2px;
    color: var(--wwo-text-muted, #827a72);
  }
`;

function scrapTitle(item: ScrapItem): string {
  if (item.pageTitle.trim()) return item.pageTitle;

  switch (item.kind) {
    case "image":
      return item.alt?.trim() || "image";
    case "button":
      return item.text.trim() || "button";
    case "svg-icon":
      return "icon";
    case "heading":
      return item.text.trim() || "heading";
    case "cursor":
      return "cursor";
  }
}

function isRenderableScrap(item: ScrapItem): boolean {
  switch (item.kind) {
    case "image":
      return (
        item.src.trim().length > 0 &&
        item.naturalWidth > 0 &&
        item.naturalHeight > 0
      );
    case "button":
      return Boolean(
        item.text.trim() || item.innerSvg?.trim() || item.trailingSvg?.trim(),
      );
    case "svg-icon":
      return Boolean(item.markup.trim() && item.width > 0 && item.height > 0);
    case "heading":
      return item.text.trim().length > 0;
    case "cursor":
      return item.url.trim().length > 0;
  }
}

/** What the scraps below lie on, so ink that would vanish there gets a backing. */
export const ScrapGroundContext = createContext<ScrapGround>("paper");

export interface ScrapContentProps {
  item: ScrapItem;
  loaded: boolean;
  onError: () => void;
  onLoad: () => void;
  /** Laid-out tile width, so text-bearing scraps can size themselves to it. */
  tileWidth?: number;
  /** Uses a tile-sized local preview where the surface provides one. */
  imagePreview?: boolean;
  /**
   * Whether lettering sits on a backing that keeps it legible on the tray:
   * dark lettering on a light chequer, pale lettering on a dark patch. Browsed
   * and drawer tiles show it; a piece placed in a collage sits directly on the
   * collage, as the page's own lettering did.
   */
  letteringBacking?: boolean;
}

/** Keeps image tiles sized and tinted while their source loads. */
function ScrapSwatch({
  domain,
  loaded,
  style,
}: {
  domain: string;
  loaded: boolean;
  style?: React.CSSProperties;
}) {
  return (
    <span
      className={`scrap-collage__swatch${loaded ? " scrap-collage__swatch--settled" : ""}`}
      aria-hidden="true"
      style={{ backgroundColor: placeholderColor(domain), ...style }}
    />
  );
}

/**
 * Paints the color a see-through element was read against as a snug patch
 * behind it, so the scrap carries the contrast its page supplied and reads as
 * a piece torn out rather than text floating on the collage's paper. Scraps
 * collected before the backdrop was recorded simply render without one.
 */
export function ScrapBackdrop({
  color,
  ink = false,
  checker = false,
  children,
}: {
  color?: string;
  /** The backing is ours, added so light ink reads, not the page's own. */
  ink?: boolean;
  /**
   * With no color to paint, still give the scrap a faint light chequer, the
   * counterpart of the dark one behind light ink.
   */
  checker?: boolean;
  children: React.ReactNode;
}) {
  if (!color) {
    if (!checker) return <>{children}</>;
    return (
      <span className="scrap-collage__backdrop scrap-collage__backdrop--checker">
        {children}
      </span>
    );
  }
  return (
    <span
      className={`scrap-collage__backdrop${ink ? " scrap-collage__backdrop--ink" : ""}`}
      style={ink ? { backgroundColor: color } : { background: color }}
    >
      {children}
    </span>
  );
}

/** One of a button's icons, laid out beside its text as the page had it. */
function ButtonIcon({
  markup,
  side,
  hasText,
  styles,
}: {
  markup: string;
  side: "leading" | "trailing";
  hasText: boolean;
  styles: Record<string, string>;
}) {
  return (
    <span
      className={`scrap-collage__button-icon${
        iconSizedInEms(markup) ? "" : " scrap-collage__button-icon--legacy"
      }`}
      aria-hidden="true"
      style={
        buttonIconStyle(markup, side, hasText, styles) as React.CSSProperties
      }
      dangerouslySetInnerHTML={{ __html: markup }}
    />
  );
}

const BUTTON_LENGTH_PROPERTIES = [
  "columnGap",
  "fontSize",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
] as const;

/**
 * A button's captured styles shrunk to the tile it was laid out in. A tile
 * narrower than the button's measured width would otherwise leave its
 * lettering spilling past its own face.
 */
function buttonStylesAtWidth(
  styles: Record<string, string>,
  text: string,
  tileWidth: number | undefined,
): Record<string, string> {
  if (tileWidth === undefined) return styles;
  const shrink = tileWidth / estimateButtonWidth(text);
  if (shrink >= 1) return styles;
  const scaled = { ...styles };
  for (const property of BUTTON_LENGTH_PROPERTIES) {
    const pixels = Number.parseFloat(styles[property] ?? "");
    if (Number.isFinite(pixels) && styles[property]!.trim().endsWith("px")) {
      scaled[property] = `${pixels * shrink}px`;
    }
  }
  return scaled;
}

/**
 * A backing for lettering that would not read on the ground, when
 * the scrap has no fill of its own to carry it.
 */
function inkBackingFor(
  styles: Record<string, string>,
  ground: ScrapGround,
): string | undefined {
  if (hasOwnFill(styles.backgroundColor)) return undefined;
  // A gradient is a fill of its own, painted under the lettering.
  if (/gradient\(/i.test(styles.backgroundImage ?? "")) return undefined;
  return inkNeedsBacking(styles.color, ground)
    ? backingFor(styles.color!, ground)
    : undefined;
}

export function ScrapContent({
  item,
  loaded,
  onError,
  onLoad,
  tileWidth,
  imagePreview = false,
  letteringBacking = true,
}: ScrapContentProps) {
  const ground = useContext(ScrapGroundContext);
  const imageSrc = useScrapImageSrc(
    item.kind === "image" ? item.src : undefined,
    imagePreview,
  );
  switch (item.kind) {
    case "image":
      return (
        <>
          <ScrapSwatch domain={item.domain} loaded={loaded} />
          <img
            className={`scrap-collage__image scrap-collage__developing${
              loaded ? " scrap-collage__developed" : ""
            }`}
            src={imageSrc ?? undefined}
            alt={item.alt ?? ""}
            loading="lazy"
            draggable={false}
            onLoad={onLoad}
            onError={onError}
          />
        </>
      );
    case "button":
      return (
        <ScrapBackdrop
          color={
            item.backdropColor ??
            (letteringBacking ? inkBackingFor(item.styles, ground) : undefined)
          }
          ink={!item.backdropColor}
        >
          <span
            className="scrap-collage__button"
            style={{
              ...(buttonStylesAtWidth(
                item.styles,
                item.text,
                tileWidth,
              ) as React.CSSProperties),
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              whiteSpace: "nowrap",
            }}
          >
            {item.innerSvg && (
              <ButtonIcon
                markup={item.innerSvg}
                side="leading"
                hasText={item.text.length > 0}
                styles={item.styles}
              />
            )}
            {item.text}
            {item.trailingSvg && (
              <ButtonIcon
                markup={item.trailingSvg}
                side="trailing"
                hasText={item.text.length > 0}
                styles={item.styles}
              />
            )}
          </span>
        </ScrapBackdrop>
      );
    case "svg-icon": {
      const fadedInk = fadedIconInk(item.markup, ground);
      const icon = (
        <div
          className="scrap-collage__svg"
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: item.markup }}
        />
      );
      return fadedInk ? (
        <ScrapBackdrop color={backingFor(fadedInk, ground)} ink>
          {icon}
        </ScrapBackdrop>
      ) : (
        icon
      );
    }
    case "heading":
      return (
        <ScrapBackdrop
          color={
            letteringBacking ? inkBackingFor(item.styles, ground) : undefined
          }
          ink
          checker={letteringBacking && !hasOwnFill(item.styles.backgroundColor)}
        >
          <span
            className="scrap-collage__heading"
            style={{
              ...(item.styles as React.CSSProperties),
              fontSize: headingDisplayFontSize(
                item.styles,
                item.text,
                tileWidth,
              ),
              // The captured line height belongs to the captured font size; at
              // display size it would space wrapped lines far too far apart.
              lineHeight: HEADING_LINE_HEIGHT,
            }}
          >
            {item.text}
          </span>
        </ScrapBackdrop>
      );
    case "cursor":
      return (
        <>
          <ScrapSwatch
            domain={item.domain}
            loaded={loaded}
            style={{
              inset: "auto",
              left: "50%",
              top: "50%",
              width: 32,
              height: 32,
              transform: "translate(-50%, -50%)",
            }}
          />
          <img
            className={`scrap-collage__cursor scrap-collage__developing${
              loaded ? " scrap-collage__developed" : ""
            }`}
            src={item.url}
            alt=""
            loading="lazy"
            draggable={false}
            onLoad={onLoad}
            onError={onError}
          />
        </>
      );
  }
}

/** Keeps image completion local while remembering loaded scraps across tile remounts. */
function ScrapTileContent({
  loadedKeys,
  ...props
}: Omit<ScrapContentProps, "loaded" | "onLoad"> & {
  loadedKeys: Set<string>;
}) {
  const [loaded, setLoaded] = useState(() => loadedKeys.has(props.item.key));
  return (
    <ScrapContent
      {...props}
      imagePreview
      loaded={loaded}
      onLoad={() => {
        loadedKeys.add(props.item.key);
        setLoaded(true);
      }}
    />
  );
}

/**
 * A scrap that has left the tide but is still on screen for the duration of its
 * wash-out animation. It keeps the layout it had in its old slot so it drifts
 * away from where it sat rather than jumping.
 */
interface WashingOutScrap {
  layout: ScrapLayout;
  washOutId: number;
  /** When the wash-out animation began, so removal survives a paused tide. */
  startedAt: number;
}

const ACTION_ICON_PROPS = {
  width: 16,
  height: 16,
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.4,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
};

const SHUFFLE_ICON = (
  <svg {...ACTION_ICON_PROPS}>
    <path d="M2 4.5h2.5c3.5 0 3.5 7 7 7H14" />
    <path d="M2 11.5h2.5c1.4 0 2.2-1.1 2.9-2.4M9.6 6.9c.7-1.3 1.5-2.4 2.9-2.4H14" />
    <path d="M12 2.5l2 2-2 2M12 9.5l2 2-2 2" />
  </svg>
);

const SAVE_ICON = (
  <svg {...ACTION_ICON_PROPS}>
    <path d="M8 2.5v7.5M4.8 7l3.2 3.2L11.2 7" />
    <path d="M2.5 11v2.5h11V11" />
  </svg>
);

const SHOW_ICON = (
  <svg {...ACTION_ICON_PROPS}>
    <path d="M4 9.5l4-4 4 4" />
  </svg>
);

const HIDE_ICON = (
  <svg {...ACTION_ICON_PROPS}>
    <path d="M4 6.5l4 4 4-4" />
  </svg>
);

export function ScrapCollage({
  items,
  seed,
  targetCount,
  perDomainCap,
  showKindFilter = false,
  initialView = "drift",
  fixedDriftLayout,
  onDeleteScraps,
  meaningScore,
  onSearchChange,
  searchTools,
  onExportDrift,
}: ScrapCollageProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const archiveScrollRef = useRef<HTMLDivElement>(null);
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [selectedKind, setSelectedKind] = useState<ScrapKindFilter>([]);
  const [shape, setShape] = useState<ScrapShapeFilter>([]);
  const [places, setPlaces] = useState<FilterChip[]>([]);
  const [search, setSearch] = useState("");
  const [when, setWhen] = useState<ScrapWhenFilter>(ANY_TIME);
  const [controlsFocused, setControlsFocused] = useState(false);
  const [view, setView] = useState<ScrapView>(initialView);
  const display = COLLAGE_DISPLAY;
  const [chosenDriftLayout, setChosenDriftLayout] =
    useState<DriftLayout>(readDriftLayout);
  const driftLayout = fixedDriftLayout ?? chosenDriftLayout;
  const [groupBy, setGroupBy] = useState<ScrapGroupBy>(readGroupBy);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const shufflePreviousKeysRef = useRef(new Set<string>());
  const [archiveScrollTop, setArchiveScrollTop] = useState(0);
  const [controlsExpanded, setControlsExpanded] = useState(true);
  const [shuffleIndex, setShuffleIndex] = useState(0);
  const [exportStep, setExportStep] = useState<DriftExportStep>("idle");
  /** The finished picture waiting for a tap to save it, on a touch browser. */
  const pendingSaveRef = useRef<(() => Promise<void>) | null>(null);
  const [failedScraps, setFailedScraps] = useState<Set<string>>(
    () => new Set(),
  );
  const [failedFavicons, setFailedFavicons] = useState<Set<string>>(
    () => new Set(),
  );
  const loadedScrapsRef = useRef(new Set<string>());
  const prefersReducedMotion = usePrefersReducedMotion();

  const [tide, setTide] = useState<TideState | null>(null);
  const tideShuffleIndexRef = useRef(shuffleIndex);
  const tideRef = useRef(tide);
  tideRef.current = tide;
  const [washingOut, setWashingOut] = useState<WashingOutScrap[]>([]);
  const washOutIdRef = useRef(0);
  /**
   * The scrap being examined, plus the collage tile geometry it was lifted from
   * so the lightbox can animate out of and back into its slot.
   */
  const [examining, setExamining] = useState<{
    key: string;
    origin: ScrapOrigin;
  } | null>(null);
  // A packed drift holds still: every scrap washing in or out would move the
  // rest of the packing around it. Shuffle brings a new set.
  const packed = view !== "archive" && driftLayout === "packed";
  const tidePaused =
    packed ||
    prefersReducedMotion ||
    hovered ||
    focused ||
    controlsFocused ||
    examining !== null;
  const examineTriggerRef = useRef<HTMLElement | null>(null);
  // Rendered tile elements by scrap key, so arrow-key navigation can re-anchor
  // the examine view on the next scrap's actual slot.
  const tileElementsRef = useRef(new Map<string, HTMLElement>());
  const archiveMode = view === "archive";
  const layoutSeed = seed + (archiveMode ? 0 : shuffleIndex * 10_007);
  const selectedTargetCount =
    targetCount ??
    responsiveTargetCount(containerSize.width, containerSize.height);

  const groupedItems = useMemo(
    () => groupScrapEncounters(items, canonicalScrapKey),
    [items],
  );
  const uniqueItems = useMemo(
    () => newestUniqueGroupedScraps(groupedItems),
    [groupedItems],
  );
  // Quotes ask for exact words, so a quoted search is not read for meaning.
  const exactSearch = hasExactScrapSearch(search);
  useEffect(() => {
    onSearchChange?.(exactSearch ? "" : search);
  }, [onSearchChange, search, exactSearch]);
  /** Scores for scraps that match by meaning, when a search is scored. */
  const meaningScores = useMemo(() => {
    if (!meaningScore || exactSearch || search.trim() === "") return null;
    const scores = new Map<string, number>();
    for (const item of groupedItems) {
      const score = meaningScore(item, search);
      if (score !== undefined) scores.set(item.key, score);
    }
    return scores;
  }, [groupedItems, meaningScore, search, exactSearch]);
  const filteredItems = useMemo(
    () =>
      groupedItems.filter(
        (item) =>
          scrapPassesFilters(item, selectedKind, shape, places, search, when) ||
          (meaningScores?.has(item.key) === true &&
            scrapPassesFilters(item, selectedKind, shape, places, "", when)),
      ),
    [groupedItems, selectedKind, shape, places, search, when, meaningScores],
  );
  const filteredUniqueItems = useMemo(
    () => newestUniqueGroupedScraps(filteredItems),
    [filteredItems],
  );
  const archiveOrder = useMemo(
    () =>
      orderScrapArchive(filteredUniqueItems, {
        groupBy,
        // Sorting by how often a scrap was seen is set aside for now; the
        // archive always runs newest first.
        sort: "newest",
        rank: meaningScores,
      }),
    [filteredUniqueItems, groupBy, meaningScores],
  );
  const archiveScraps = archiveOrder.items;
  const packedItems = useMemo(
    () =>
      filteredUniqueItems.filter(isRenderableScrap).sort((a, b) => b.ts - a.ts),
    [filteredUniqueItems],
  );
  /** The packed field's groups, newest first, when it is grouped. */
  const packedOrder = useMemo(
    () =>
      groupBy === "none"
        ? null
        : orderScrapArchive(packedItems, { groupBy, sort: "newest" }),
    [packedItems, groupBy],
  );
  const packedGroupOf = useMemo(() => {
    if (!packedOrder) return undefined;
    const groupByKey = new Map<string, number>();
    packedOrder.items.forEach((item, index) =>
      groupByKey.set(item.key, packedOrder.groupOf[index]),
    );
    return (item: ScrapItem) => groupByKey.get(item.key) ?? -1;
  }, [packedOrder]);
  /** How far into history the packed field has packed so far. */
  const [packedLimit, setPackedLimit] = useState(PACKED_CHUNK);
  const filtersActive =
    selectedKind.length > 0 ||
    shape.length > 0 ||
    places.length > 0 ||
    search.trim() !== "" ||
    !isAnyTime(when);
  const [bulkDeleteStep, setBulkDeleteStep] = useState<
    "idle" | "confirm" | "deleting" | "failed"
  >("idle");
  /**
   * Scraps picked out of the archive or the packed field by dragging across
   * them or shift-clicking.
   * Only offered where scraps can be deleted, since deleting is all a
   * selection is for.
   */
  const selectable = (archiveMode || packed) && !!onDeleteScraps;
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const selectedScraps = useMemo(
    () =>
      selectedKeys.size === 0
        ? []
        : archiveScraps.filter((item) => selectedKeys.has(item.key)),
    [archiveScraps, selectedKeys],
  );
  // Never the whole archive: a selection that is gone must not widen to it.
  const bulkTargets = useMemo(
    () =>
      selectedKeys.size > 0
        ? selectedScraps
        : filtersActive
          ? archiveScraps
          : [],
    [archiveScraps, filtersActive, selectedKeys, selectedScraps],
  );
  // A selected scrap that was deleted or folded into another is let go.
  useEffect(() => {
    if (selectedScraps.length === selectedKeys.size) return;
    setSelectedKeys(new Set(selectedScraps.map((item) => item.key)));
  }, [selectedKeys, selectedScraps]);
  // A selection belongs to the view it was made in; changing what shows lets go.
  useEffect(() => {
    setSelectedKeys((current) => (current.size === 0 ? current : new Set()));
  }, [archiveMode, packed, selectedKind, shape, places, search, when]);
  // A confirmation names a count for one set of scraps; changing them asks again.
  useEffect(() => {
    setBulkDeleteStep("idle");
  }, [selectedKind, shape, places, search, when, selectedKeys]);
  // The same goes for scraps that arrive, leave or regroup while it is open.
  const confirmedKeysRef = useRef<ReadonlySet<string>>(new Set());
  const isConfirmed = (targets: ScrapItem[]) =>
    targets.length === confirmedKeysRef.current.size &&
    targets.every((item) => confirmedKeysRef.current.has(item.key));
  useEffect(() => {
    if (!isConfirmed(bulkTargets))
      setBulkDeleteStep((step) => (step === "confirm" ? "idle" : step));
  }, [bulkTargets]);
  const askToDeleteBulk = () => {
    confirmedKeysRef.current = new Set(bulkTargets.map((item) => item.key));
    setBulkDeleteStep("confirm");
  };
  const deleteFiltered = () => {
    if (!onDeleteScraps || bulkTargets.length === 0) return;
    // The button can be pressed after the scraps change but before it closes.
    if (!isConfirmed(bulkTargets)) {
      setBulkDeleteStep("idle");
      return;
    }
    setBulkDeleteStep("deleting");
    onDeleteScraps(bulkTargets)
      .then(() => {
        setBulkDeleteStep("idle");
        setSelectedKeys(new Set());
      })
      .catch((error: unknown) => {
        console.error("Could not delete the scraps:", error);
        setBulkDeleteStep("failed");
      });
  };
  const toggleSelected = (key: string) => {
    setSelectedKeys((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };
  useEffect(() => {
    if (selectedKeys.size === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        setSelectedKeys(new Set());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedKeys]);
  const archiveSizeBounds = useMemo(
    () =>
      archiveMode ? tierBounds(archiveScraps) : { lowerArea: 0, upperArea: 0 },
    [archiveMode, archiveScraps],
  );
  const curatedScraps = useMemo(
    () =>
      curateUniqueScraps(filteredUniqueItems, {
        seed: layoutSeed,
        targetCount: selectedTargetCount,
        perDomainCap: perDomainCap ?? Infinity,
      }),
    [filteredUniqueItems, layoutSeed, perDomainCap, selectedTargetCount],
  );
  /**
   * Every scrap the tide can reach, ordered so the front of the queue is the
   * day-seeded curated selection: those wash ashore first, and everything else
   * waits its turn in the order `curateScraps` would have reached it.
   */
  const tidePool = useMemo(() => {
    const byKey = new Map(archiveScraps.map((item) => [item.key, item]));
    const ordered: ScrapItem[] = [];
    for (const item of curatedScraps) {
      if (byKey.delete(item.key)) ordered.push(item);
    }
    const pool = [...ordered, ...byKey.values()];
    if (shuffleIndex > 0)
      pool.sort(
        (a, b) =>
          Number(shufflePreviousKeysRef.current.has(a.key)) -
            Number(shufflePreviousKeysRef.current.has(b.key)) ||
          itemOrder(a, layoutSeed) - itemOrder(b, layoutSeed),
      );
    return pool;
  }, [archiveScraps, curatedScraps, shuffleIndex, layoutSeed]);
  const tideCapacity = Math.min(curatedScraps.length, tidePool.length);
  const tideAvailable = !archiveMode && tidePool.length > tideCapacity;
  const poolByKey = useMemo(
    () => new Map(tidePool.map((item) => [item.key, item])),
    [tidePool],
  );

  useEffect(() => {
    if (containerSize.width <= 0 || containerSize.height <= 0) return;
    setTide((current) => {
      const shuffled = tideShuffleIndexRef.current !== shuffleIndex;
      tideShuffleIndexRef.current = shuffleIndex;
      return deriveTideState(
        tidePool.map((item) => item.key),
        tideCapacity,
        shuffled ? undefined : (current ?? undefined),
      );
    });
  }, [
    containerSize.width,
    containerSize.height,
    shuffleIndex,
    tideCapacity,
    tidePool,
  ]);

  /**
   * The shore as slots: one entry per position, `null` where a scrap has washed
   * off and nothing has yet washed back in.
   */
  const slots = useMemo<(ScrapItem | null)[]>(() => {
    if (!tide) return curatedScraps;
    return tide.ashore.map((key) =>
      key === null ? null : (poolByKey.get(key) ?? null),
    );
  }, [curatedScraps, poolByKey, tide]);
  const archiveWindow = useMemo(
    () =>
      archiveMode
        ? buildArchiveWindow(
            archiveScraps,
            containerSize.width,
            archiveScrollTop,
            containerSize.height,
            layoutSeed,
            archiveSizeBounds,
            display,
          )
        : { fieldHeight: 0, layout: [] },
    [
      archiveMode,
      archiveScraps,
      archiveScrollTop,
      archiveSizeBounds,
      display,
      containerSize,
      layoutSeed,
    ],
  );
  const packedField = useMemo(
    () =>
      packed
        ? buildPackedField(
            (packedOrder?.items ?? packedItems).slice(0, packedLimit),
            containerSize.width,
            seed,
            packedGroupOf,
          )
        : { height: 0, layout: [] },
    [
      packed,
      packedItems,
      packedOrder,
      packedGroupOf,
      packedLimit,
      containerSize.width,
      seed,
    ],
  );
  // Pack further into history as the reader nears the end of the field, and
  // until the field is taller than the screen.
  useEffect(() => {
    if (!packed || packedLimit >= packedItems.length) return;
    if (archiveScrollTop + containerSize.height * 2 >= packedField.height) {
      setPackedLimit((current) => current + PACKED_CHUNK);
    }
  }, [
    packed,
    packedLimit,
    packedItems.length,
    packedField.height,
    archiveScrollTop,
    containerSize.height,
  ]);
  const scrolling = archiveMode || packed;
  const fieldHeight = archiveMode
    ? archiveWindow.fieldHeight
    : packed
      ? Math.max(containerSize.height, packedField.height)
      : containerSize.height;
  const layout = useMemo(
    () =>
      archiveMode
        ? archiveWindow.layout
        : packed
          ? packedWindow(
              packedField.layout,
              archiveScrollTop,
              containerSize.height,
            )
          : buildLayout(
              slots,
              containerSize.width,
              containerSize.height,
              layoutSeed,
              display,
            ),
    [
      packed,
      packedField.layout,
      archiveScrollTop,
      archiveMode,
      archiveWindow.layout,
      containerSize,
      layoutSeed,
      slots,
      display,
    ],
  );

  useEffect(() => {
    prioritizeScrapPreviews([
      ...new Set(
        layout.flatMap(({ item }) =>
          item.kind === "image" &&
          !failedScraps.has(item.key) &&
          isRenderableScrap(item)
            ? [item.src]
            : [],
        ),
      ),
    ]);
    return () => prioritizeScrapPreviews([]);
  }, [layout, failedScraps]);

  const grouped = archiveMode && groupBy !== "none";
  const sourceMarks = useMemo(() => {
    if (!grouped || archiveWindow.layout.length === 0) {
      return [];
    }
    const indexes = archiveWindow.layout.map((scrap) => scrap.slotIndex);
    return buildArchiveSources(
      archiveScraps,
      archiveOrder.groupOf,
      containerSize.width,
      Math.min(...indexes),
      Math.max(...indexes),
      display,
    );
  }, [
    grouped,
    archiveWindow.layout,
    archiveScraps,
    archiveOrder.groupOf,
    containerSize.width,
    display,
  ]);
  const pinnedGroup = useMemo(
    () =>
      grouped
        ? archivePinnedGroup(
            archiveOrder.groupOf,
            containerSize.width,
            archiveScrollTop,
            display,
          )
        : null,
    [
      grouped,
      archiveOrder.groupOf,
      containerSize.width,
      archiveScrollTop,
      display,
    ],
  );
  // Outlines are traced only for the groups on screen, and kept while the
  // field stays the same, so scrolling through one group traces it once.
  const packedMarkCacheRef = useRef<{
    field: typeof packedField;
    marks: Map<number, PackedGroupMark | null>;
  } | null>(null);
  const visiblePackedGroups =
    packed && packedGroupOf
      ? [...new Set(layout.map((scrap) => packedGroupOf(scrap.item)))]
          .sort((a, b) => a - b)
          .join(",")
      : "";
  const packedGroupMarks = useMemo(() => {
    if (!packedGroupOf || visiblePackedGroups === "") return [];
    let cache = packedMarkCacheRef.current;
    if (!cache || cache.field !== packedField) {
      cache = { field: packedField, marks: new Map() };
      packedMarkCacheRef.current = cache;
    }
    const groups = visiblePackedGroups.split(",").map(Number);
    const missing = new Set(groups.filter((group) => !cache.marks.has(group)));
    if (missing.size > 0) {
      const traced = buildPackedGroupMarks(
        packedField.layout,
        packedGroupOf,
        missing,
      );
      for (const group of missing) cache.marks.set(group, null);
      for (const mark of traced) cache.marks.set(mark.group, mark);
    }
    return groups.flatMap((group) => {
      const mark = cache.marks.get(group);
      return mark ? [mark] : [];
    });
  }, [packedField, packedGroupOf, visiblePackedGroups]);
  const chooseGroupBy = (next: ScrapGroupBy) => {
    setGroupBy(next);
    remember(GROUP_STORAGE_KEY, next);
  };
  const chooseDriftLayout = (next: DriftLayout) => {
    setChosenDriftLayout(next);
    remember(DRIFT_LAYOUT_STORAGE_KEY, next);
  };

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  // Keys rendered on the previous pass, so the render below can tell a scrap
  // that just washed in from one that was already ashore.
  const renderedKeysRef = useRef<Set<string> | null>(null);

  useLayoutEffect(() => {
    if (archiveScrollRef.current) archiveScrollRef.current.scrollTop = 0;
    setArchiveScrollTop(0);
    setPackedLimit(PACKED_CHUNK);
    setHovered(false);
    setFocused(false);
    setWashingOut((current) => (current.length === 0 ? current : []));
  }, [archiveMode, packed, selectedKind, shape, places, search, when, groupBy]);

  /**
   * Drives the tide as a chain of self-scheduling events rather than a metronome:
   * each event decides its own kind and how long the tide rests before the next
   * one, so wash-outs and wash-ins are independent and the gaps are irregular.
   */
  useEffect(() => {
    if (!tideAvailable || tidePaused) return;

    let cancelled = false;
    const timeouts = new Set<number>();
    const wait = (delayMs: number, run: () => void) => {
      const timeout = window.setTimeout(() => {
        timeouts.delete(timeout);
        if (!cancelled) run();
      }, delayMs);
      timeouts.add(timeout);
    };

    const washOutOneScrap = () => {
      const current = tideRef.current;
      if (!current) return;
      const occupied = occupiedTideSlots(current);
      if (occupied.length === 0) return;
      const slotIndex = occupied[Math.floor(Math.random() * occupied.length)];
      const outgoingLayout = prefersReducedMotion
        ? undefined
        : layoutRef.current.find((scrap) => scrap.slotIndex === slotIndex);
      setTide(washOutTide(current, slotIndex));
      if (!outgoingLayout) return;

      washOutIdRef.current += 1;
      const washOutId = washOutIdRef.current;
      setWashingOut((currentWashingOut) => [
        ...currentWashingOut,
        { layout: outgoingLayout, washOutId, startedAt: Date.now() },
      ]);
    };

    const runEvent = () => {
      // Read through the ref so the scheduler stays off the effect's dependency
      // list and a rest is never cut short by an unrelated re-render.
      const current = tideRef.current;
      if (!current) return;

      const event = nextTideEvent(current, tideCapacity, Math.random);
      if (event.kind === "in") {
        setTide(washInTide(current));
      } else {
        washOutOneScrap();
        for (let index = 1; index < event.count; index += 1) {
          wait(index * event.staggerMs, washOutOneScrap);
        }
      }
      wait(event.delayMs, runEvent);
    };

    wait(
      Math.round(
        TIDE_GAP_MIN_MS + Math.random() * (TIDE_GAP_MAX_MS - TIDE_GAP_MIN_MS),
      ),
      runEvent,
    );

    return () => {
      cancelled = true;
      for (const timeout of timeouts) window.clearTimeout(timeout);
    };
  }, [prefersReducedMotion, tideAvailable, tideCapacity, tidePaused]);

  /**
   * Retires wash-out ghosts once their animation has played out. This is owned
   * separately from the scheduler so pausing the tide — which restarts the
   * scheduler effect — never strands an invisible ghost on the page.
   */
  useEffect(() => {
    if (washingOut.length === 0) return;

    const now = Date.now();
    const expired = washingOut.filter(
      (scrap) => now - scrap.startedAt >= TIDE_WASH_OUT_MS,
    );
    if (expired.length > 0) {
      const expiredIds = new Set(expired.map((scrap) => scrap.washOutId));
      setWashingOut((current) =>
        current.filter((scrap) => !expiredIds.has(scrap.washOutId)),
      );
      return;
    }

    const soonest = Math.min(
      ...washingOut.map((scrap) => scrap.startedAt + TIDE_WASH_OUT_MS - now),
    );
    const timeout = window.setTimeout(
      () => {
        const cutoff = Date.now();
        setWashingOut((current) =>
          current.filter(
            (scrap) => cutoff - scrap.startedAt < TIDE_WASH_OUT_MS,
          ),
        );
      },
      Math.max(soonest, 0),
    );
    return () => window.clearTimeout(timeout);
  }, [washingOut]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const bounds = container.getBoundingClientRect();
      setContainerSize((current) =>
        current.width === bounds.width && current.height === bounds.height
          ? current
          : { width: bounds.width, height: bounds.height },
      );
    };
    updateSize();

    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const removeScrap = (key: string) => {
    setFailedScraps((current) => {
      if (current.has(key)) return current;
      const next = new Set(current);
      next.add(key);
      return next;
    });
  };

  const markFaviconFailed = (domain: string) => {
    setFailedFavicons((current) => {
      if (current.has(domain)) return current;
      const next = new Set(current);
      next.add(domain);
      return next;
    });
  };

  /**
   * Scraps the examine view can step through with the arrow keys: the order
   * they are currently laid out in, so left/right follow what the eye sees.
   */
  const examinableScraps = layout
    .map((scrap) => scrap.item)
    .filter((item) => !failedScraps.has(item.key) && isRenderableScrap(item));
  const examineIndex = examining
    ? examinableScraps.findIndex((item) => item.key === examining.key)
    : -1;
  const examinedItem =
    examineIndex >= 0 ? examinableScraps[examineIndex] : null;

  const openExamine = (item: ScrapItem, element: HTMLElement) => {
    const bounds = element.getBoundingClientRect();
    const layoutEntry = layout.find((scrap) => scrap.item.key === item.key);
    examineTriggerRef.current = element;
    setExamining({
      key: item.key,
      origin: {
        left: bounds.left,
        top: bounds.top,
        width: bounds.width,
        height: bounds.height,
        rotation: layoutEntry?.rotation ?? 0,
      },
    });
  };

  const closeExamine = () => {
    setExamining(null);
    // The origin tile can be gone (a filter change, a wash-out); fall back to
    // the collage itself so focus never escapes to the top of the document.
    const trigger = examineTriggerRef.current;
    if (trigger?.isConnected) {
      trigger.focus();
    } else {
      const fallback =
        containerRef.current?.querySelector<HTMLElement>("[data-scrap-key]");
      fallback?.focus();
    }
    examineTriggerRef.current = null;
  };
  const closeExamineRef = useRef(closeExamine);
  closeExamineRef.current = closeExamine;

  /**
   * The examined scrap can vanish from the visible set while the lightbox is
   * open (a kind filter is pressed, the scrap fails to load). Run the full close
   * path rather than letting the dialog unmount with the tide still held.
   */
  useEffect(() => {
    if (examining && !examinedItem) closeExamineRef.current();
  }, [examinedItem, examining]);

  /**
   * Steps to a neighbouring scrap, re-anchoring the lightbox on that scrap's
   * own tile so closing puts it back where it actually lives.
   */
  const stepExamine = (delta: number) => {
    const next = examinableScraps[examineIndex + delta];
    if (!next) return;
    const layoutEntry = layout.find((scrap) => scrap.item.key === next.key);
    const bounds = tileElementsRef.current
      .get(next.key)
      ?.getBoundingClientRect();
    setExamining({
      key: next.key,
      origin: bounds
        ? {
            left: bounds.left,
            top: bounds.top,
            width: bounds.width,
            height: bounds.height,
            rotation: layoutEntry?.rotation ?? 0,
          }
        : { left: 0, top: 0, width: 0, height: 0, rotation: 0 },
    });
  };

  const fieldRef = useRef<HTMLDivElement>(null);
  const [marquee, setMarquee] = useState<FieldRect | null>(null);
  /** The drag in progress over the field, before and after it becomes a marquee. */
  const dragRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    /** Where the drag began, in field coordinates, so it holds while scrolling. */
    originX: number;
    originY: number;
    clientX: number;
    clientY: number;
    additive: boolean;
    base: ReadonlySet<string>;
    active: boolean;
  } | null>(null);
  const suppressClickRef = useRef(false);
  const autoScrollRef = useRef<number | null>(null);

  /** Redraws the marquee from the pointer and selects whatever it touches. */
  const updateMarquee = () => {
    const drag = dragRef.current;
    const field = fieldRef.current;
    if (!drag?.active || !field) return;
    const bounds = field.getBoundingClientRect();
    const pointerX = Math.max(
      0,
      Math.min(bounds.width, drag.clientX - bounds.left),
    );
    const pointerY = Math.max(
      0,
      Math.min(bounds.height, drag.clientY - bounds.top),
    );
    const rect = {
      x: Math.min(drag.originX, pointerX),
      y: Math.min(drag.originY, pointerY),
      width: Math.abs(pointerX - drag.originX),
      height: Math.abs(pointerY - drag.originY),
    };
    setMarquee(rect);
    const touched = (
      packed
        ? scrapKeysInRect(packedField.layout, rect)
        : archiveKeysInRect(
            archiveScraps,
            containerSize.width,
            containerSize.height,
            rect,
            layoutSeed,
            archiveSizeBounds,
            display,
          )
    ).filter((key) => !failedScraps.has(key));
    const next = new Set(drag.base);
    for (const key of touched) next.add(key);
    setSelectedKeys(next);
  };
  const updateMarqueeRef = useRef(updateMarquee);
  updateMarqueeRef.current = updateMarquee;

  const stopAutoScroll = () => {
    if (autoScrollRef.current !== null) {
      window.cancelAnimationFrame(autoScrollRef.current);
      autoScrollRef.current = null;
    }
  };

  /** Scrolls the field while a marquee is held against its top or bottom edge. */
  const autoScroll = () => {
    autoScrollRef.current = null;
    const drag = dragRef.current;
    const scroller = archiveScrollRef.current;
    if (!drag?.active || !scroller) return;
    const bounds = scroller.getBoundingClientRect();
    const edge = 48;
    const above = bounds.top + edge - drag.clientY;
    const below = drag.clientY - (bounds.bottom - edge);
    const speed =
      above > 0
        ? -Math.min(edge, above) / 2
        : below > 0
          ? Math.min(edge, below) / 2
          : 0;
    if (speed === 0) return;
    scroller.scrollTop += speed;
    updateMarqueeRef.current();
    autoScrollRef.current = window.requestAnimationFrame(autoScroll);
  };

  const endDrag = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    stopAutoScroll();
    if (!drag?.active) return;
    setMarquee(null);
    // The click that ends a drag is not a click on whatever it ended over.
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  useEffect(() => stopAutoScroll, []);

  const selectionHandlers: React.HTMLAttributes<HTMLDivElement> = selectable
    ? {
        onPointerDown: (event) => {
          // Touch drags scroll the field; a marquee is for a pointer.
          if (event.button !== 0 || event.pointerType === "touch") return;
          const field = fieldRef.current;
          if (!field) return;
          const bounds = field.getBoundingClientRect();
          dragRef.current = {
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            originX: event.clientX - bounds.left,
            originY: event.clientY - bounds.top,
            clientX: event.clientX,
            clientY: event.clientY,
            additive: event.shiftKey || event.metaKey || event.ctrlKey,
            base: new Set(),
            active: false,
          };
        },
        onPointerMove: (event) => {
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          drag.clientX = event.clientX;
          drag.clientY = event.clientY;
          if (!drag.active) {
            if (
              Math.hypot(
                event.clientX - drag.startClientX,
                event.clientY - drag.startClientY,
              ) < 5
            ) {
              return;
            }
            drag.active = true;
            drag.base = drag.additive ? selectedKeys : new Set();
            setControlsExpanded(true);
            event.currentTarget.setPointerCapture(event.pointerId);
          }
          updateMarquee();
          if (autoScrollRef.current === null) autoScroll();
        },
        onPointerUp: endDrag,
        onPointerCancel: endDrag,
        onLostPointerCapture: endDrag,
        // Tiles are links and pictures; dragging them would carry them off
        // the page instead of drawing a selection.
        onDragStart: (event) => event.preventDefault(),
        onClickCapture: (event) => {
          if (!suppressClickRef.current) return;
          suppressClickRef.current = false;
          event.preventDefault();
          event.stopPropagation();
        },
        onClick: (event) => {
          // A click on the field's open ground lets go of the selection.
          if (
            selectedKeys.size > 0 &&
            !(event.target as Element).closest("[data-scrap-key]")
          ) {
            setSelectedKeys(new Set());
          }
        },
      }
    : {};

  const renderTile = (scrap: ScrapLayout, modifier: string) => {
    if (failedScraps.has(scrap.item.key) || !isRenderableScrap(scrap.item)) {
      return null;
    }

    const faviconFailed = failedFavicons.has(scrap.item.domain);
    const faviconSrc =
      scrap.item.faviconUrl ||
      `https://www.google.com/s2/favicons?domain=${encodeURIComponent(scrap.item.domain)}&sz=32`;
    const tileStyle = {
      left: scrap.x,
      top: scrap.y,
      width: scrap.width,
      height: scrap.height,
      zIndex: scrap.zIndex,
      "--scrap-rotation": `${scrap.rotation}deg`,
    } as React.CSSProperties & { "--scrap-rotation": string };
    const title = scrapTitle(scrap.item);

    return (
      <a
        key={scrap.item.key}
        className={`scrap-collage__tile${modifier}${
          selectable && selectedKeys.has(scrap.item.key)
            ? " scrap-collage__tile--selected"
            : ""
        }`}
        href={scrap.item.pageUrl}
        data-scrap-key={scrap.item.key}
        ref={(element) => {
          // A washing-out tile is a departing copy of a scrap that may already
          // be ashore again elsewhere, so it never claims the key.
          if (modifier.includes("washing-out")) return;
          if (element) {
            tileElementsRef.current.set(scrap.item.key, element);
          } else {
            tileElementsRef.current.delete(scrap.item.key);
          }
        }}
        aria-label={
          selectable && selectedKeys.size > 0
            ? `${selectedKeys.has(scrap.item.key) ? "Deselect" : "Select"} ${title}`
            : `Examine ${title}`
        }
        aria-haspopup={
          selectable && selectedKeys.size > 0 ? undefined : "dialog"
        }
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={tileStyle}
        onClick={(event) => {
          // While scraps are selected, a click adds or removes one; shift-click
          // starts a selection.
          if (
            selectable &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.altKey &&
            (event.shiftKey || selectedKeys.size > 0)
          ) {
            event.preventDefault();
            toggleSelected(scrap.item.key);
            return;
          }
          // Plain clicks open the examine view; modifier clicks keep the
          // anchor's normal "open the source page" behaviour.
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return;
          }
          event.preventDefault();
          openExamine(scrap.item, event.currentTarget);
        }}
      >
        <ScrapTileContent
          item={scrap.item}
          loadedKeys={loadedScrapsRef.current}
          onError={() => removeScrap(scrap.item.key)}
          tileWidth={scrap.width}
        />
        <div
          className="scrap-collage__provenance"
          style={{
            ...(scrap.cardAbove
              ? { bottom: "calc(100% + 10px)" }
              : { top: "calc(100% + 10px)" }),
            ...(scrap.cardRightAligned ? { right: 0 } : { left: 0 }),
          }}
        >
          {faviconFailed ? (
            <span
              className="scrap-collage__favicon"
              style={{
                backgroundColor: placeholderColor(scrap.item.domain),
              }}
            />
          ) : (
            <img
              className="scrap-collage__favicon"
              src={faviconSrc}
              alt=""
              onError={() => markFaviconFailed(scrap.item.domain)}
            />
          )}
          <span className="scrap-collage__details">
            <span className="scrap-collage__title">{title}</span>
            <span className="scrap-collage__metadata">
              {scrap.item.kind} · {scrap.item.domain}
              {/* Example scraps were never collected, so they have no date. */}
              {scrap.item.ts > 0 && (
                <>
                  <br />
                  collected {formatCollectedDate(scrap.item.ts)}
                </>
              )}
              {scrapEncounters(scrap.item) > 1 &&
                ` · seen ${scrapEncounters(scrap.item)} times`}
            </span>
          </span>
        </div>
      </a>
    );
  };

  const washInKeys = new Set<string>();
  // Scraps scrolled into the packed field were there all along; only the
  // drift's tide washes them in.
  if (!scrolling && !prefersReducedMotion && renderedKeysRef.current) {
    for (const scrap of layout) {
      if (!renderedKeysRef.current.has(scrap.item.key)) {
        washInKeys.add(scrap.item.key);
      }
    }
  }
  if (layout.length > 0 || renderedKeysRef.current) {
    renderedKeysRef.current = new Set(layout.map((scrap) => scrap.item.key));
  }

  /** Hands the drift as it stands to the page to save, said out loud if it fails. */
  const exportDrift = async () => {
    const pendingSave = pendingSaveRef.current;
    if (pendingSave) {
      pendingSaveRef.current = null;
      try {
        await pendingSave();
        setExportStep("idle");
      } catch (error) {
        console.error("[scraps] could not save the drift picture", error);
        setExportStep("failed");
      }
      return;
    }
    if (!onExportDrift || archiveMode || layout.length === 0) return;
    setExportStep("exporting");
    try {
      // The packed field saves the stretch on screen.
      const offset = packed ? archiveScrollTop : 0;
      const save = await onExportDrift({
        width: containerSize.width,
        height: containerSize.height,
        scraps: layout.flatMap(
          ({ item, x, y, width, height, rotation, zIndex }) =>
            y - offset + height <= 0 || y - offset >= containerSize.height
              ? []
              : [
                  {
                    item,
                    x,
                    y: y - offset,
                    width,
                    height,
                    rotation,
                    zIndex,
                  },
                ],
        ),
      });
      if (save) {
        pendingSaveRef.current = save;
        setExportStep("ready");
        return;
      }
      setExportStep("idle");
    } catch (error) {
      console.error("[scraps] could not export the drift", error);
      setExportStep("failed");
    }
  };

  const groupLabel = (
    key: string,
    group: number,
    x: number,
    y: number,
    maxWidth: number,
    showCount: boolean,
  ) => {
    const named = archiveMode
      ? archiveOrder.groups[group]
      : packedOrder?.groups[group];
    if (!named) return null;
    const first = named.first;
    return (
      <span
        key={key}
        className="scrap-collage__source-label"
        style={
          {
            left: x,
            // The first row's label would rise past the top of the field.
            top: Math.max(0, y),
            maxWidth,
            "--source-tint": SOURCE_TINTS[group % SOURCE_TINTS.length],
          } as React.CSSProperties & { "--source-tint": string }
        }
      >
        {groupBy === "site" && !failedFavicons.has(first.domain) && (
          <img
            className="scrap-collage__source-mark"
            src={
              first.faviconUrl ||
              `https://www.google.com/s2/favicons?domain=${encodeURIComponent(
                first.domain,
              )}&sz=32`
            }
            alt=""
            onError={() => markFaviconFailed(first.domain)}
          />
        )}
        <span className="scrap-collage__source-text">
          <span className="scrap-collage__source-domain">{named.label}</span>
          {showCount && ` · ${named.count}`}
        </span>
      </span>
    );
  };
  // Group labels sit above the scraps, so a scrap leaning over its group's
  // edge never covers the name.
  const groupLabels = archiveMode
    ? sourceMarks.map((mark) =>
        mark.labelFor
          ? groupLabel(
              mark.key,
              mark.group,
              mark.x + 3 + 6,
              mark.y + 3 - 6,
              mark.width - 12,
              !mark.labelRepeats,
            )
          : null,
      )
    : packedGroupMarks.map((mark) =>
        groupLabel(
          `packed-${mark.group}`,
          mark.group,
          mark.labelX + 6,
          mark.labelY - 6,
          containerSize.width - mark.labelX - 12,
          true,
        ),
      );

  const tiles = layout.map((scrap) =>
    renderTile(
      scrap,
      `${packed ? " scrap-collage__tile--packed" : ""}${
        washInKeys.has(scrap.item.key) ? " scrap-collage__tile--washing-in" : ""
      }`,
    ),
  );

  // On a touch screen the controls answer a flick: down tucks them away, up
  // brings them back, and sideways moves between drift and the archive.
  const controlsSwipe = useSwipe(
    controlsExpanded
      ? {
          down: () => setControlsExpanded(false),
          left: () => setView("archive"),
          right: () => setView("drift"),
        }
      : { up: () => setControlsExpanded(true) },
  );

  const driftExportStatus =
    exportStep === "exporting"
      ? "saving..."
      : exportStep === "ready"
        ? "tap to save"
        : exportStep === "failed"
          ? "could not save"
          : null;

  // The packed field is every scrap in order, so it has nothing to shuffle.
  const driftTools = archiveMode ? null : (
    <>
      {!packed && (
        <button
          type="button"
          className="scrap-collage__tool"
          aria-label="Shuffle"
          data-tip="shuffle"
          onClick={() => {
            shufflePreviousKeysRef.current = new Set(
              tideRef.current?.ashore.filter(
                (key): key is string => key !== null,
              ) ?? [],
            );
            setShuffleIndex((current) => current + 1);
          }}
        >
          {SHUFFLE_ICON}
        </button>
      )}
      {onExportDrift && (
        <button
          type="button"
          className={`scrap-collage__tool${
            exportStep === "idle" ? "" : " scrap-collage__tool--status"
          }`}
          aria-label="Save picture"
          data-tip={driftExportStatus ?? "save picture"}
          disabled={exportStep === "exporting" || layout.length === 0}
          onClick={() => void exportDrift()}
        >
          {SAVE_ICON}
        </button>
      )}
    </>
  );

  return (
    <div
      ref={containerRef}
      style={{ position: "relative", width: "100%", height: "100%" }}
    >
      <style>{COLLAGE_STYLES}</style>
      {showKindFilter && (
        <div
          className={`scrap-collage__controls${
            controlsExpanded ? "" : " scrap-collage__controls--collapsed"
          }`}
          onFocus={() => setControlsFocused(true)}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            )
              setControlsFocused(false);
          }}
          aria-label="Scrap controls"
        >
          {controlsExpanded ? (
            <>
              <div
                className="scrap-collage__controls-header"
                {...controlsSwipe}
              >
                <div
                  className="scrap-collage__view-switch"
                  role="group"
                  aria-label="Scrap view"
                >
                  <button
                    type="button"
                    className="scrap-collage__view-option"
                    aria-pressed={!archiveMode && !packed}
                    onClick={() => {
                      setView("drift");
                      chooseDriftLayout("pile");
                    }}
                  >
                    drift
                  </button>
                  <button
                    type="button"
                    className="scrap-collage__view-option"
                    aria-pressed={packed}
                    onClick={() => {
                      setView("drift");
                      chooseDriftLayout("packed");
                    }}
                  >
                    packed
                  </button>
                  <button
                    type="button"
                    className="scrap-collage__view-option"
                    aria-pressed={archiveMode}
                    onClick={() => setView("archive")}
                  >
                    archive
                  </button>
                </div>
                {(archiveMode || packed) && (
                  <button
                    type="button"
                    className={`scrap-collage__order-pick${
                      groupBy !== "none" ? " scrap-collage__order-pick--on" : ""
                    }`}
                    aria-label={`Group scraps: ${GROUP_LABELS[groupBy]}`}
                    onClick={() => chooseGroupBy(nextGroupBy(groupBy))}
                  >
                    {/* Two links of a chain, the collage studio's sources mark. */}
                    <svg
                      viewBox="0 0 16 16"
                      width="12"
                      height="12"
                      aria-hidden="true"
                    >
                      <path
                        d="M7 9a3 3 0 0 0 4.2 0l2.3-2.3a3 3 0 0 0-4.2-4.2L8.2 3.6"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <path
                        d="M9 7a3 3 0 0 0-4.2 0L2.5 9.3a3 3 0 0 0 4.2 4.2l1.1-1.1"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    {GROUP_LABELS[groupBy]}
                  </button>
                )}
                <span className="scrap-collage__controls-spacer" />
                {archiveMode && (
                  <span className="scrap-collage__archive-summary">
                    {meaningScores && meaningScores.size > 0
                      ? "closest first · "
                      : ""}
                    {archiveScraps.length} of {uniqueItems.length}
                  </span>
                )}
                <div
                  className="scrap-collage__toolbar scrap-collage__toolbar--inset"
                  role="toolbar"
                  aria-label="Drift actions"
                >
                  {driftTools}
                  {driftTools && (
                    <span className="scrap-collage__toolbar-rule" />
                  )}
                  <button
                    type="button"
                    className="scrap-collage__tool"
                    aria-label="Hide controls"
                    data-tip="hide controls"
                    onClick={() => setControlsExpanded(false)}
                  >
                    {HIDE_ICON}
                  </button>
                </div>
              </div>
              <div className="scrap-collage__controls-filters">
                <ScrapFilters
                  items={groupedItems}
                  places={places}
                  onPlaces={setPlaces}
                  kind={selectedKind}
                  onKind={setSelectedKind}
                  shape={shape}
                  onShape={setShape}
                  search={search}
                  onSearch={setSearch}
                  when={when}
                  onWhen={setWhen}
                  matchCount={archiveScraps.length}
                  countScraps={countUniqueGroupedScraps}
                />
                {searchTools}
              </div>
              {onDeleteScraps &&
                (selectedScraps.length > 0 ||
                  bulkDeleteStep !== "idle" ||
                  (filtersActive && archiveScraps.length > 0)) && (
                  <div className="scrap-collage__bulk-delete" role="group">
                    {bulkDeleteStep === "idle" ||
                    bulkDeleteStep === "failed" ? (
                      <>
                        {selectedScraps.length > 0 && (
                          <>
                            <span className="scrap-collage__selection-hint">
                              {selectedScraps.length} selected
                            </span>
                            <button
                              type="button"
                              className="scrap-collage__text-action"
                              onClick={() => setSelectedKeys(new Set())}
                            >
                              clear
                            </button>
                          </>
                        )}
                        {bulkDeleteStep === "failed" && (
                          <span role="alert">could not delete them</span>
                        )}
                        {(selectedScraps.length > 0 ||
                          (filtersActive && archiveScraps.length > 0)) && (
                          <button
                            type="button"
                            className="scrap-collage__text-action"
                            onClick={askToDeleteBulk}
                          >
                            delete{" "}
                            {bulkTargets.length === 1
                              ? "this scrap"
                              : `these ${bulkTargets.length}`}
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        <span>
                          delete {bulkTargets.length}{" "}
                          {bulkTargets.length === 1 ? "scrap" : "scraps"} for
                          good?
                        </span>
                        <button
                          type="button"
                          className="scrap-collage__text-action scrap-collage__text-action--danger"
                          disabled={bulkDeleteStep === "deleting"}
                          onClick={deleteFiltered}
                        >
                          {bulkDeleteStep === "deleting"
                            ? "deleting..."
                            : "delete"}
                        </button>
                        <button
                          type="button"
                          className="scrap-collage__text-action"
                          disabled={bulkDeleteStep === "deleting"}
                          onClick={() => setBulkDeleteStep("idle")}
                        >
                          keep
                        </button>
                      </>
                    )}
                  </div>
                )}
            </>
          ) : (
            <div
              className="scrap-collage__toolbar"
              role="toolbar"
              aria-label="Drift actions"
            >
              {driftTools}
              {driftTools && <span className="scrap-collage__toolbar-rule" />}
              <button
                type="button"
                className="scrap-collage__tool"
                aria-label="Show controls"
                aria-expanded="false"
                data-tip="show controls"
                {...controlsSwipe}
                onClick={() => setControlsExpanded(true)}
              >
                {SHOW_ICON}
              </button>
            </div>
          )}
        </div>
      )}
      {filteredItems.length === 0 && (
        <div
          role="status"
          style={{
            position: "absolute",
            top: "40%",
            width: "100%",
            textAlign: "center",
            color: "var(--wwo-text-muted, #827a72)",
            fontFamily: "monospace",
          }}
        >
          No scraps match these filters.
        </div>
      )}
      {washingOut.map((scrap) => (
        <React.Fragment key={`washing-out-${scrap.washOutId}`}>
          {renderTile(scrap.layout, " scrap-collage__tile--washing-out")}
        </React.Fragment>
      ))}
      {scrolling ? (
        <div
          ref={archiveScrollRef}
          className={`scrap-collage__scroll${
            selectable ? " scrap-collage__scroll--selectable" : ""
          }${marquee ? " scrap-collage__scroll--selecting" : ""}`}
          onScroll={(event) =>
            setArchiveScrollTop(event.currentTarget.scrollTop)
          }
          {...selectionHandlers}
        >
          <div
            ref={fieldRef}
            className="scrap-collage__field"
            style={{ height: fieldHeight }}
          >
            {marquee && (
              <div
                className="scrap-collage__marquee"
                style={{
                  left: marquee.x,
                  top: marquee.y,
                  width: marquee.width,
                  height: marquee.height,
                }}
              />
            )}
            {sourceMarks.map((mark) => (
              <div
                key={mark.key}
                className={`scrap-collage__source${
                  mark.continuesAbove
                    ? " scrap-collage__source--from-above"
                    : ""
                }${
                  mark.continuesBelow
                    ? " scrap-collage__source--onto-below"
                    : ""
                }`}
                style={
                  {
                    left: mark.x + 3,
                    // A visit that wraps rows runs edge to edge between them,
                    // so its stretches read as one shape.
                    top: mark.y + (mark.continuesAbove ? 0 : 3),
                    width: mark.width - 6,
                    height:
                      mark.height -
                      (mark.continuesAbove ? 0 : 3) -
                      (mark.continuesBelow ? 0 : 3),
                    "--source-tint": mark.tint,
                  } as React.CSSProperties & { "--source-tint": string }
                }
              />
            ))}
            {packedGroupMarks.length > 0 && (
              <svg
                className="scrap-collage__packed-sources"
                width={containerSize.width}
                height={fieldHeight}
                aria-hidden="true"
              >
                {packedGroupMarks.map((mark) => (
                  <path
                    key={mark.group}
                    d={mark.path}
                    stroke={SOURCE_TINTS[mark.group % SOURCE_TINTS.length]}
                  />
                ))}
              </svg>
            )}
            {tiles}
            {groupLabels}
          </div>
        </div>
      ) : (
        tiles
      )}
      {pinnedGroup && archiveOrder.groups[pinnedGroup.group] && (
        <div
          className="scrap-collage__pinned-group"
          aria-hidden="true"
          style={
            {
              "--source-tint":
                SOURCE_TINTS[pinnedGroup.group % SOURCE_TINTS.length],
            } as React.CSSProperties & { "--source-tint": string }
          }
        >
          <span className="scrap-collage__pinned-current">
            {archiveOrder.groups[pinnedGroup.group].label}
            {` · ${archiveOrder.groups[pinnedGroup.group].count}`}
          </span>
          {pinnedGroup.next !== null &&
            archiveOrder.groups[pinnedGroup.next] && (
              <span className="scrap-collage__pinned-next">
                {"next "}
                <span
                  style={{
                    color: SOURCE_TINTS[pinnedGroup.next % SOURCE_TINTS.length],
                  }}
                >
                  {archiveOrder.groups[pinnedGroup.next].label}
                </span>
                {pinnedGroup.rowsToNext === 0
                  ? " \u2193"
                  : ` \u2193 ${pinnedGroup.rowsToNext} ${
                      pinnedGroup.rowsToNext === 1 ? "row" : "rows"
                    }`}
              </span>
            )}
        </div>
      )}
      {examining &&
        examinedItem &&
        createPortal(
          <ScrapLightbox
            key={examinedItem.key}
            item={examinedItem}
            origin={examining.origin}
            faviconSrc={
              examinedItem.faviconUrl ||
              `https://www.google.com/s2/favicons?domain=${encodeURIComponent(
                examinedItem.domain,
              )}&sz=64`
            }
            faviconAvailable={!failedFavicons.has(examinedItem.domain)}
            onFaviconError={() => markFaviconFailed(examinedItem.domain)}
            placeholderColor={placeholderColor(examinedItem.domain)}
            hasPrevious={examineIndex > 0}
            hasNext={examineIndex < examinableScraps.length - 1}
            prefersReducedMotion={prefersReducedMotion}
            currentOrigin={() => {
              const element = tileElementsRef.current.get(examinedItem.key);
              if (!element?.isConnected) return null;
              const bounds = element.getBoundingClientRect();
              const layoutEntry = layoutRef.current.find(
                (scrap) => scrap.item.key === examinedItem.key,
              );
              return {
                left: bounds.left,
                top: bounds.top,
                width: bounds.width,
                height: bounds.height,
                rotation: layoutEntry?.rotation ?? 0,
              };
            }}
            onClose={closeExamine}
            onPrevious={() => stepExamine(-1)}
            onNext={() => stepExamine(1)}
            onDelete={
              onDeleteScraps ? () => onDeleteScraps([examinedItem]) : undefined
            }
          />,
          document.body,
        )}
    </div>
  );
}
