// ABOUTME: Create mode for the scraps page: arrange collected scraps in a fixed frame.
// ABOUTME: Direct pointer handles plus modal transforms, cropping, cutouts, and undo.

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ScrapGroundContext,
  type ScrapItem,
} from "@movement/components/ScrapCollage";
import {
  FULL_CROP,
  isFullCrop,
  boxCenter,
  cornerPoint,
  type Bounds,
  type BoxEdge,
  fanOutPlacement,
  fitWithin,
  frameScale,
  normalizeDegrees,
  dragCorner,
  dragEdge,
  edgeGrabOffset,
  lockToAxis,
  rotatePoint,
  rotationToPointer,
  sameCrop,
  scaleAboutCenter,
  scaleFromPointer,
  snapDegrees,
  type CropFraction,
  type PieceBox,
  type Point,
  type ResizeCorner,
} from "./collageGeometry";
import {
  collageProvenance,
  commitCropSession,
  createCollageId,
  cropSessionStart,
  setPieceLocked,
  createPieceId,
  normalizeStack,
  sameArrangement,
  flipPiece,
  materialBox,
  pieceMaterialTransform,
  type BackShows,
  type CollagePiece,
  type CollageRecord,
  type CollagePublication,
} from "./collageRecord";
import {
  DEFAULT_CUTOUT_TOLERANCE,
  cutoutKeeps,
  invertedCutout,
  type PieceCutout,
} from "./backgroundCutout";
import {
  canRedo,
  canUndo,
  createHistory,
  endRun,
  recordArrangement,
  redo,
  undo,
  type ArrangementHistory,
} from "./arrangementHistory";
import {
  ACCEL_KEY_NAME,
  leavesKeysAlone,
  releaseTypingFocus,
  studioCommandFor,
  type StudioMode,
} from "./studioKeymap";
import {
  DEFAULT_FORMAT,
  DEFAULT_PAPER,
  FORMAT_SIZES,
  formatOf,
  isCollageFormatName,
  type CollageFormatName,
  type CollagePaper,
} from "./collageFormats";
import {
  DRAWER_SHARED_COLUMNS,
  defaultDrawerWidth,
  readDrawerPreference,
  writeDrawerPreference,
  type DrawerPreference,
} from "./drawerPreference";
import { collageFromDraft } from "./collageDraft";
import { PieceActions } from "./PieceActions";
import { KeysButton, SoundButton, StudioTools, StudioViews } from "./StudioTools";
import { FormatControl } from "./FormatControl";
import {
  CollageBakeError,
  bakeCollage,
  bakeCollagePreview,
} from "./bakeCollage";
import {
  bakeCollageBack,
  resolveBackFavicons,
  resolveBackThumbnails,
} from "./bakeCollageBack";
import { videoExportSupport } from "./imageAnimation";
import { useCollageAnimates } from "./useCollageAnimates";
import { CollageBackFace } from "./CollageBackFace";
import { BackLookTuner } from "./BackLookTuner";
import {
  BACK_LOOK,
  type BackLook,
  type CollageBackContent,
} from "./collageBack";
import {
  changeCollageLink,
  keepCollageLink,
  loadCollage,
  onCollageLinkChanged,
  onCollageStoredElsewhere,
  saveCollagePreview,
  saveStudioCollage,
} from "./collageStore";
import { ScrapTray } from "./ScrapTray";
import { PieceMaterial } from "./PieceMaterial";
import {
  resizeHeadingFromEnd,
  rewrapHeadingFromSide,
} from "./pieceLettering";
import { ExportMenu } from "./ExportMenu";
import { ShareButton } from "./ShareButton";
import type { CollageSigner } from "./collageSignature";
import {
  CollageMat,
  MAT,
  MAT_CAPTION,
  SLIM_MAT,
  SLIM_MAT_CAPTION,
  madeOn,
} from "./CollageMat";
import {
  publishCollageCover,
  publishPieceMaterial,
} from "./publishPieceImages";
import { deletePublishedCollage } from "./publishCollage";
import { WORKER_URL } from "@movement/config";
import { useDarkMode } from "../../utils/useDarkMode";
import { naturalScrapSize } from "./pieceLettering";
import { CropSession } from "./CropSession";
import { KeysPopover } from "./KeysPopover";
import { OwnerLine, ProvenancePeek } from "./ProvenancePeek";
import { pieceBounds } from "./peekTags";
import { paperBackground } from "./paperGrain";
import { PiecesHereMenu } from "./PiecesHereMenu";
import {
  neighborInStack,
  piecesUnder,
  stackHeight,
  stackOrder,
  topPieceUnder,
} from "./pieceStack";
import {
  EMPTY_SELECTION,
  isSelected,
  marqueeSelection,
  planBarePress,
  planSelectionPress,
  pruneSelection,
  selectAll,
  selectMany,
  selectablePieces,
  selectOnly,
  soleSelected,
  type Selection,
} from "./studioSelection";
import {
  MIN_GROUP_FACTOR,
  angleAbout,
  groupBounds,
  groupScaleFromCorner,
  groupScaleFromEdge,
  mirrorGroup,
  piecesInRect,
  rectBetween,
  rotateEach,
  rotateGroup,
  scaleGroup,
  translateGroup,
  type PlacedBox,
} from "./groupGeometry";
import {
  copiesOnTop,
  duplicateTrail,
  nextDuplicateOffset,
  type DuplicateTrail,
  moveGroupBackward,
  moveGroupForward,
  moveGroupToBack,
  moveGroupToFront,
  piecesById,
  removePieces,
  replacePieces,
} from "./pieceGroup";
import {
  handleZones,
  ROTATE_KNOB_REACH,
  ROTATE_KNOB_SIZE,
  type HandleZone,
} from "./handleZones";
import { pinchChange, pinchedPieces, type FingerPair } from "./pinchGesture";
import { usePhoneLayout } from "./phoneLayout";
import { ExportReady, downloadFiles, type ReadyFile } from "./ExportReady";
import {
  toolSessionActive,
  visiblePanel,
  type PanelState,
} from "./studioPanels";
import { CutoutControl } from "./CutoutControl";
import { CropControl } from "./CropControl";
import { createPeekState, stepPeek, type PeekEvent } from "./peekHold";
import {
  useCollageAutosave,
  type AutosaveTimers,
  type CollageDraft,
} from "./useCollageAutosave";
import type { SaveStanding } from "./autosaveSchedule";
import {
  collageExportName,
  collageFileName,
  encodeCollageFile,
} from "./collageFile";
import {
  collageSoundsMuted,
  playCollageSound,
  primeCollageSounds,
  setCollageSoundsMuted,
  startCollageSlide,
  type CollageSlide,
  type CollageSound,
  type StackMove,
} from "./collageSounds";
import {
  snapMove,
  type MoveSnap,
  type SnapBox,
  type SnapGuide,
} from "./moveSnap";
import {
  cropOf,
  cutoutOf,
  endSession,
  IDLE_SESSION,
  studioModeOf,
  transformOf,
  turnedOver,
  updateSession,
  type CropState,
  type ModalTransform,
  type StudioSession,
} from "./studioSession";
import { frameExport } from "./frameExport";
import {
  isEmptyChange,
  piecesChange,
  piecesMap,
  rebaseHistory,
  type SharedCollage,
} from "./sharedCollage";

/** Longest side a freshly placed piece takes, in frame units. */
const PLACED_MAX_SIDE = 220;
/**
 * On a phone the frame is zoomed far out, so a fresh piece is brought up to
 * at least this share of the frame's shorter side, to be seen and held with a
 * finger. It is a share of the frame, not of the screen, so a scrap comes in
 * the same size whether the drawer is lowered or raised into a sheet.
 */
const PHONE_PLACED_FRAME_SHARE = 0.4;
/**
 * How far apart tapped scraps fan out on a phone, as a share of the frame's
 * shorter side. Pieces there come in large, so the desktop spacing would
 * stack them into one pile that has to be pulled apart by hand.
 */
const PHONE_FAN_STEP_SHARE = 0.18;
/**
 * How long a finger rests on bare paper before a drag from it draws a
 * selection box, and how far it may wander meanwhile, in screen pixels. The
 * same touch-and-hold Freeform, Pages and Keynote use: a quick swipe there
 * selects nothing.
 */
const PHONE_BOX_HOLD_MS = 400;
const PHONE_BOX_HOLD_SLOP = 8;
const ROTATION_SNAP_DEGREES = 15;
/**
 * How near, in screen pixels, a carried piece's edge or middle comes to
 * another's (or the frame's) before it catches there.
 */
const MOVE_SNAP_REACH = 6;
/**
 * How far, in screen pixels, another piece may sit from a carried one and
 * still be snapped to. Pieces across the collage are left out, so a piece
 * lines up with its neighbors.
 */
const MOVE_SNAP_NEAR = 200;
/**
 * How far off square, in degrees, a piece may be turned and still snap by
 * its edges. Past that its upright bounds are wider than what shows, so only
 * its middle snaps.
 */
const SNAP_SQUARE_SLACK = 1;

/** Whether a piece sits square enough for its edges to snap. */
function snapsByEdges(piece: CollagePiece): boolean {
  const off = ((piece.rotation % 90) + 90) % 90;
  return off <= SNAP_SQUARE_SLACK || off >= 90 - SNAP_SQUARE_SLACK;
}
/** How often a carried piece's shuffle reads the pointer's speed, in milliseconds. */
const SLIDE_SAMPLE_MS = 16;
/** Pointer speed, in screen pixels per millisecond, that counts as a full-speed drag. */
const SLIDE_FULL_SPEED = 1.6;
/** How far a pasted or duplicated piece lands from its original. */
const COPY_OFFSET = 24;
/** Stage padding around the frame, in screen pixels. */
const STAGE_PADDING = 12;
/**
 * Room kept clear at the top of the stage for the tool and format bars that
 * float there, so a frame fitted to a tall stage never slides under them.
 */
const STAGE_TOP_BAND = 52;
/** How far inside the stage's edge a pinned handle stays, in screen pixels. */
const HANDLE_INSET = 10;
/**
 * How far, in screen pixels, a press must travel before it becomes a drag.
 * Until then nothing moves, so the small slip of a click never nudges a
 * piece. A finger wanders more than a mouse, so it gets more room.
 */
const DRAG_START_PX = 5;
const DRAG_START_TOUCH_PX = 10;
/**
 * Longest a press may be held and still count as a click. A press held longer
 * was the start of a drag that never got going, so it leaves the selection be.
 */
const CLICK_MAX_MS = 350;
/**
 * How far, in screen pixels, a click may land from the last one and still
 * count as clicking the same spot again, which reaches one piece further down.
 */
const SAME_SPOT_PX = 6;
/** How long a finger rests on the collage before it opens the pieces-here list. */
const LONG_PRESS_MS = 500;
/** How far a resting finger may wander, in screen pixels, and still be held. */
const LONG_PRESS_SLOP = 10;
/** Across the ring under a finger that has rested long enough, in pixels. */
const HOLD_MARK_SIZE = 44;

/** What a scaling drag took hold of: a corner or an edge of the box. */
type ScaleGrip =
  | { kind: "corner"; corner: ResizeCorner }
  | { kind: "edge"; edge: BoxEdge };

type Gesture =
  | { kind: "idle" }
  | {
      kind: "move";
      /** The pieces being carried, as they were when the press landed. */
      origins: readonly CollagePiece[];
      grabbedAt: Point;
      copyOnDrag?: boolean;
    }
  | {
      kind: "resize";
      grip: ScaleGrip;
      /** The piece as it was when the drag began. */
      before: CollagePiece;
      /**
       * From where the press landed to the real corner or edge. A handle
       * pinned into view sits away from its corner, and an edge's grip is a
       * few pixels wide; either way the drag acts as if the corner or the
       * edge line itself had been grabbed.
       */
      toGrip: Point;
    }
  | {
      kind: "rotate";
      /** The piece as it was when the turn began. */
      before: CollagePiece;
      /** The angle from the piece's center to where the press landed. */
      grabAngle: number;
    }
  | {
      kind: "groupScale";
      grip: ScaleGrip;
      /** The group's box when the drag began. */
      bounds: Bounds;
      before: readonly CollagePiece[];
      /** From the press to the real corner or edge, as for a single piece. */
      toGrip: Point;
    }
  | {
      kind: "groupRotate";
      /** The group's box when the turn began; it turns with the pieces. */
      bounds: Bounds;
      before: readonly CollagePiece[];
      /** The angle from the group's center to where the press landed. */
      grabAngle: number;
      /** How far the group has turned so far, in degrees. */
      turned: number;
      /**
       * Whether each piece turns about its own middle (alt held) rather than
       * the group turning as one about the group's middle.
       */
      each: boolean;
    }
  | {
      kind: "marquee";
      start: Point;
      end: Point;
      /** What was held when the marquee began, kept under a shift marquee. */
      base: Selection;
      additive: boolean;
    }
  | {
      kind: "pinch";
      /** The pieces in hand as they were when the second finger landed. */
      before: readonly CollagePiece[];
      /** Where both fingers were then, in frame units. */
      start: FingerPair;
    };

const SNAP_LEARNED_KEY = "wwo-collage-snap-learned";

/** The slip shown while carrying pieces, until snapping has been found. */
const SNAP_HINT = `hold ${ACCEL_KEY_NAME} to snap`;

const TURN_EACH_LEARNED_KEY = "wwo-collage-turn-each-learned";

/**
 * Turns several pieces: about the group's middle as one, or each about its
 * own middle in place when `each` is set.
 */
function turnSeveral(
  before: readonly CollagePiece[],
  center: Point,
  degrees: number,
  each: boolean,
): CollagePiece[] {
  return each ? rotateEach(before, degrees) : rotateGroup(before, center, degrees);
}

/** What a turn of several pieces reads while it runs. */
function severalTurnReadout(degrees: number, each: boolean, learned: boolean) {
  const turned = `${Math.round(degrees)} deg`;
  if (each) return `rotate each ${turned}`;
  return learned ? `rotate ${turned}` : `rotate ${turned} · hold alt to turn each`;
}

/** Whether a hint's key has been used once, after which its hint stays away. */
function readLearned(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

function rememberLearned(key: string): void {
  try {
    window.localStorage.setItem(key, "1");
  } catch {
    // Without storage the hint simply shows again next time.
  }
}

interface CollageStudioProps {
  scraps: readonly ScrapItem[];
  /** The collage being edited, or null when starting a fresh one. */
  editing: CollageRecord | null;
  onSaved: (record: CollageRecord) => void;
  onLeave: () => void;
  /**
   * Told as the studio goes, with a promise that settles once what it still
   * had to store has landed, so the collage is only reopened after that.
   */
  onClosed?: (stored: Promise<void>) => void;
  /**
   * Told when another tab stored a newer arrangement of this collage while
   * nothing here waits to be saved, so the host opens the studio on it.
   */
  onStoredElsewhere?: () => void;
  /** Told after the studio has gone when its last write failed. */
  onUnsaved?: (lost: { title: string; reason: string }) => void;
  /** Timers the autosave runs on, so a test can drive the schedule directly. */
  autosaveTimers?: AutosaveTimers;
  /** Whether the export menu offers a view-only link. The host decides, since
   * feature access reads extension storage the walk page can't reach. */
  canPublish?: boolean;
  /** Who is sharing, so a shared collage can be signed. The host provides it
   * for the same reason as canPublish. */
  signer?: CollageSigner;
  /**
   * A collage other people edit at the same time. The studio then reports
   * each settled edit instead of saving, takes in everyone else's edits, and
   * leaves out what belongs to a saved collage: saving, sharing a link and
   * leaving. Its title, size and paper come from the host when it holds them.
   */
  shared?: SharedCollage;
}

/** What the toolbar says about where the work stands. */
function standingWords(standing: SaveStanding): {
  text: string;
  problem: boolean;
} {
  switch (standing.kind) {
    case "untouched":
      return { text: "", problem: false };
    case "saving":
      return { text: "saving...", problem: false };
    case "saved":
      return { text: "saved", problem: false };
    case "previewBehind":
      return { text: "saved · preview out of date", problem: false };
    case "failed":
      return { text: `not saved — ${standing.reason}`, problem: true };
  }
}

function placedPiece(
  item: ScrapItem,
  at: Point,
  z: number,
  size: { width: number; height: number },
): CollagePiece {
  return {
    id: createPieceId(),
    scrapId: item.id,
    scrap: item,
    x: at.x - size.width / 2,
    y: at.y - size.height / 2,
    width: size.width,
    height: size.height,
    rotation: 0,
    z,
    crop: { ...FULL_CROP },
    flipX: false,
    flipY: false,
  };
}

export function CollageStudio({
  scraps,
  editing,
  onSaved,
  onLeave,
  onClosed,
  onStoredElsewhere,
  onUnsaved,
  autosaveTimers,
  canPublish = false,
  signer,
  shared,
}: CollageStudioProps) {
  const initial = useMemo<readonly CollagePiece[]>(
    () =>
      (shared ? shared.pieces : editing?.pieces)?.map((piece) => ({ ...piece })) ??
      [],
    // A shared collage is only read here once; later edits arrive below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [editing],
  );
  const [history, setHistory] = useState<ArrangementHistory>(() =>
    createHistory(initial),
  );
  const pieces = history.present;
  const dark = useDarkMode();
  /** A shared collage's title, size and paper, which belong to everyone on it. */
  const sharedSheet = shared?.sheet;
  const [ownTitle, setOwnTitle] = useState(editing?.title ?? "");
  const title = sharedSheet?.title ?? ownTitle;
  const setTitle = sharedSheet?.onTitle ?? setOwnTitle;
  /** The pieces in hand, which is studio state only and never stored. */
  const [heldSelection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [confirmingLeave, setConfirmingLeave] = useState(false);

  const [ownFormat, setFormat] = useState<CollageFormatName>(
    editing?.format ?? DEFAULT_FORMAT,
  );
  const sharedSize = sharedSheet?.size;
  const format = isCollageFormatName(sharedSize) ? sharedSize : ownFormat;
  const [ownPaper, setOwnPaper] = useState<CollagePaper>(
    editing?.paper ?? DEFAULT_PAPER,
  );
  const paper = sharedSheet?.paper ?? ownPaper;
  const setPaper = sharedSheet?.onPaper ?? setOwnPaper;
  // A collage stored before the back could list titles has always shown pieces.
  const [backShows, setBackShows] = useState<BackShows>(
    editing?.backShows ?? "pieces",
  );
  /** The view-only link this collage is shared as, kept so it can be taken down. */
  const [publication, setPublication] = useState<
    CollagePublication | undefined
  >(editing?.publication);
  const publicationRef = useRef(publication);
  publicationRef.current = publication;
  const sharedWidth = shared?.frame.width;
  const sharedHeight = shared?.frame.height;
  const frame = useMemo(
    () =>
      sharedWidth !== undefined && sharedHeight !== undefined
        ? { ...formatOf(format), width: sharedWidth, height: sharedHeight }
        : formatOf(format),
    [format, sharedWidth, sharedHeight],
  );
  const drawerWidth = defaultDrawerWidth(
    shared ? DRAWER_SHARED_COLUMNS : undefined,
  );
  const [drawer, setDrawer] = useState(() => readDrawerPreference(drawerWidth));
  const phone = usePhoneLayout();
  /**
   * On a phone the drawer can be raised into a sheet for a long look through
   * the scraps. The collage then shrinks to a bare miniature above it, with
   * no mat, caption or bars, so each scrap tapped can be seen landing.
   */
  const [raised, setRaised] = useState(false);
  const sheet = phone && raised && !drawer.collapsed;
  /** Exports waiting on a phone for a tap to save each one. */
  const [readyFiles, setReadyFiles] = useState<ReadyFile[] | null>(null);
  const slim = phone || shared !== undefined;
  const mat = sheet ? 0 : slim ? SLIM_MAT : MAT;
  const matCaption = sheet ? 0 : slim ? SLIM_MAT_CAPTION : MAT_CAPTION;
  const topBand = sheet ? STAGE_PADDING : STAGE_TOP_BAND;
  /**
   * The one session the studio is in: a crop, a cutout, a modal rotate or
   * scale, or the collage turned over to its back, where the sources are.
   * Holding them as one value means starting one always ends the last.
   */
  const [session, setSession] = useState<StudioSession>(IDLE_SESSION);
  const over = session.kind === "back";
  const crop = cropOf(session);
  const transform = transformOf(session);
  const cutoutSession = cutoutOf(session);
  const mode: StudioMode = studioModeOf(session);
  /** Moves the running crop's edges; does nothing once the crop has ended. */
  const setCrop = useCallback(
    (next: CropState) =>
      setSession((current) => updateSession(current, { kind: "crop", crop: next })),
    [],
  );
  /** Updates the running transform; does nothing once it has ended. */
  const setTransform = useCallback(
    (next: ModalTransform) =>
      setSession((current) =>
        updateSession(current, { kind: "transform", transform: next }),
      ),
    [],
  );
  const endRunning = useCallback(
    (kind: StudioSession["kind"]) =>
      setSession((current) => endSession(current, kind)),
    [],
  );
  const [backLook, setBackLook] = useState<BackLook>(BACK_LOOK);
  /** The front as the back shows it through the paper. */
  const [bleed, setBleed] = useState<Blob | null>(null);
  /** When the stored collage last changed, for the back's dates. */
  const [changedAt, setChangedAt] = useState<number | null>(
    editing?.updatedAt ?? null,
  );

  const updateDrawer = useCallback(
    (change: Partial<DrawerPreference>) => {
      setDrawer((current) => {
        const next = { ...current, ...change };
        writeDrawerPreference(next);
        return next;
      });
    },
    [],
  );

  const [gesture, setGesture] = useState<Gesture>({ kind: "idle" });
  /** What the slip above the selected piece says while a gesture runs. */
  const [gestureReadout, setGestureReadout] = useState<string | null>(null);
  /**
   * Whether the slip names the snapping key while pieces are carried. It shows
   * until the person has snapped once, then stays out of the way for good.
   */
  const [snapHint, setSnapHint] = useState(false);
  const snapLearnedRef = useRef(readLearned(SNAP_LEARNED_KEY));
  /** Whether alt has been used to turn several pieces each in place. */
  const turnEachLearnedRef = useRef(readLearned(TURN_EACH_LEARNED_KEY));
  const [clipboard, setClipboard] = useState<readonly CollagePiece[] | null>(
    null,
  );
  const [scale, setScale] = useState(1);
  const [exporting, setExporting] = useState(false);
  /** How far a video export has come, as a share of its frames, while it runs. */
  const [videoProgress, setVideoProgress] = useState<number | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const [notice, setNotice] = useState<
    { tone: "problem" | "quiet"; text: string } | null
  >(null);
  const [dropActive, setDropActive] = useState(false);
  const [peek, setPeek] = useState(createPeekState);
  /** The sources view left on from its toggle; holding i shows it too. */
  const [sourcesOn, setSourcesOn] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  /** The pile the "pieces here" menu is listing, and where it opened. */
  const [hereMenu, setHereMenu] = useState<{
    at: Point;
    pieceIds: string[];
  } | null>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  /**
   * The press in progress, so release can tell a click from a drag. A press
   * that never travelled was a click and settles on the piece it planned to
   * select; a drag leaves the selection with the piece it moved.
   */
  const pressRef = useRef<{
    at: Point;
    downAt: number;
    selectOnClick: Selection;
    moved: boolean;
    /**
     * Where a plain press on a piece landed on screen, kept when it settles as
     * a click so the next click on that spot can reach further down.
     */
    clickSpot?: { x: number; y: number };
  } | null>(null);
  /** Where the last plain click on a piece landed on screen, if one did. */
  const lastClickSpotRef = useRef<{ x: number; y: number } | null>(null);
  /** Where the pointer last was over the stage, in frame units. */
  const lastPointerRef = useRef<Point | null>(null);
  const draggingScrapRef = useRef<ScrapItem | null>(null);
  const collageIdRef = useRef(editing?.id ?? createCollageId());
  const createdAtRef = useRef(editing?.createdAt ?? Date.now());

  // The collage as it stands, read at the moment of a write rather than
  // captured into the schedule, so a late write stores what is on screen.
  const draftRef = useRef<CollageDraft>({
    record: {
      id: collageIdRef.current,
      title: "",
      createdAt: createdAtRef.current,
      updatedAt: createdAtRef.current,
      frame: { width: frame.width, height: frame.height },
      format,
      paper,
      pieces: [],
    },
    hasContent: false,
  });
  draftRef.current = {
    record: {
      id: collageIdRef.current,
      title: title.trim(),
      createdAt: createdAtRef.current,
      // A write stamps the moment it lands; a re-bake keeps the stamp the
      // arrangement already had.
      updatedAt: Date.now(),
      frame: { width: frame.width, height: frame.height },
      format,
      paper,
      backShows,
      pieces: normalizeStack(pieces),
      ...(publication ? { publication } : {}),
    },
    hasContent: pieces.length > 0 || title.trim().length > 0,
  };

  /** The link this studio took down, which a save must not bring back. */
  const unsharedIdRef = useRef<string | null>(null);
  /** Settles once a studio that has closed has stored what it had. */
  const closedStoreRef = useRef<Promise<void>>(Promise.resolve());

  const autosave = useCollageAutosave({
    draft: () => ({
      ...draftRef.current,
      record: { ...draftRef.current.record, updatedAt: Date.now() },
    }),
    bake: () =>
      bakeCollagePreview({
        frame: formatOf(draftRef.current.record.format),
        pieces: draftRef.current.record.pieces,
      }),
    store: async (record) => {
      const kept = await saveStudioCollage(record, unsharedIdRef.current);
      if (kept) setPublication(kept);
    },
    storePreview: saveCollagePreview,
    onStored: (record) => {
      setChangedAt(record.updatedAt);
      onSaved(record);
    },
    startsStored: editing !== null,
    reopening: editing,
    onClosed: (stored) => {
      closedStoreRef.current = stored;
      onClosed?.(stored);
    },
    ...(onUnsaved ? { onUnsaved } : {}),
    ...(autosaveTimers ? { timers: autosaveTimers } : {}),
  });
  const { noteChange, flush } = autosave;

  // Everything the person can change about the collage feeds one schedule, so
  // a move, a retitle, a paper or a format all settle the same way.
  const changeKey = useMemo(
    () => ({
      pieces,
      title: title.trim(),
      paper: paper.color,
      grain: paper.grain,
      format,
      backShows,
      publication: publication?.id ?? null,
      // A link catching up is stored too, so it is not sent again on reopen.
      publicationKey: publication?.contentKey ?? null,
    }),
    [
      pieces,
      title,
      paper.color,
      paper.grain,
      format,
      backShows,
      publication?.id,
      publication?.contentKey,
    ],
  );
  const firstChangeRef = useRef(true);
  /** Set while the link goes with its deleted collage, which is no edit to store. */
  const linkGoneRef = useRef(false);
  useEffect(() => {
    // The opening render is the collage as it already stands, not a change.
    if (firstChangeRef.current) {
      firstChangeRef.current = false;
      return;
    }
    // A shared collage is written as each edit settles, never saved here.
    if (shared) return;
    if (linkGoneRef.current) {
      linkGoneRef.current = false;
      return;
    }
    noteChange();
  }, [changeKey, noteChange, shared]);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A share's delete token is the only way to take its link down again, so it
  // is written straight away rather than on the next settled change.
  const firstShareRef = useRef(true);
  useEffect(() => {
    if (firstShareRef.current) {
      firstShareRef.current = false;
      return;
    }
    if (shared) return;
    flush();
  }, [publication?.id, flush, shared]);

  // Sharing, updating or unsharing can finish after the studio that started it
  // has closed. When the collage is open again by then, this studio follows.
  useEffect(() => {
    if (shared) return;
    return onCollageLinkChanged((id, next) => {
      if (id !== collageIdRef.current) return;
      if (!next) unsharedIdRef.current = publicationRef.current?.id ?? null;
      setPublication(next);
    });
  }, [shared]);

  // The same collage can be open in two tabs, and a save writes all of it. So
  // when another tab stores it, a studio with nothing of its own to save moves
  // to that copy; otherwise its next edit would put the older one back.
  const elsewhereRef = useRef({ unwritten: false, onStoredElsewhere });
  elsewhereRef.current = { unwritten: autosave.unwritten, onStoredElsewhere };
  /** Set as this studio gives way to one opened on another tab's copy. */
  const replacedRef = useRef(false);
  useEffect(() => {
    if (shared) return;
    const follow = async (id: string) => {
      const stored = await loadCollage(id);
      if (!mountedRef.current) return;
      if (!stored) {
        // Deleted in another tab, which took its link down first. The pieces
        // stay on the table, and only an edit stores them again, with no link.
        if (!publicationRef.current) return;
        unsharedIdRef.current = publicationRef.current.id;
        linkGoneRef.current = true;
        setPublication(undefined);
        return;
      }
      const { unwritten, onStoredElsewhere: reopen } = elsewhereRef.current;
      if (
        reopen &&
        !unwritten &&
        !sameArrangement(stored, draftRef.current.record)
      ) {
        replacedRef.current = true;
        reopen();
        return;
      }
      const had = publicationRef.current;
      if (had && !stored.publication) unsharedIdRef.current = had.id;
      setPublication(stored.publication);
    };
    return onCollageStoredElsewhere((id) => {
      if (id !== collageIdRef.current) return;
      follow(id).catch((error: unknown) =>
        console.warn("[collage] could not read another tab's save:", error),
      );
    });
  }, [shared]);

  /**
   * Stores what became of the link once this studio has closed, after its last
   * save has landed. A new link is taken down again when the collage was
   * deleted meanwhile or never stored: its delete token would be lost with it,
   * and nothing could take it down later.
   */
  const settleLateLink = async (next: CollagePublication | undefined) => {
    await closedStoreRef.current;
    const id = collageIdRef.current;
    const had = publicationRef.current;
    if (had) return changeCollageLink(id, had.id, next);
    if (!next) return;
    if (await keepCollageLink(id, next)) publicationRef.current = next;
    else await deletePublishedCollage(WORKER_URL, next);
  };
  /** One at a time: a new link can be brought up to date right after it lands. */
  const lateLinkRef = useRef<Promise<void>>(Promise.resolve());
  const noteLateLink = (next: CollagePublication | undefined) => {
    lateLinkRef.current = lateLinkRef.current
      .then(() => settleLateLink(next))
      .catch((error: unknown) =>
        console.warn("[collage publish] could not keep the link:", error),
      );
  };

  // A shared collage trades edits with everyone else. Pieces this person is
  // dragging, turning, scaling or cutting out go out as a draft others can
  // watch, and are written once the edit settles. Everyone else's writes fold
  // into the history, so undo only ever takes back this person's own edits.
  const sharedRef = useRef(shared);
  sharedRef.current = shared;
  /** The pieces as last written or received, which edits are measured from. */
  const syncedRef = useRef(piecesMap(initial));
  const seenSharedRef = useRef(shared?.pieces);
  const draftingRef = useRef(false);
  const sharedPieces = shared?.pieces;
  const changing =
    (gesture.kind !== "idle" && gesture.kind !== "marquee") ||
    transform !== null ||
    cutoutSession !== null;
  useEffect(() => {
    const current = sharedRef.current;
    if (!current || !sharedPieces) return;
    if (sharedPieces !== seenSharedRef.current) {
      seenSharedRef.current = sharedPieces;
      const theirs = piecesChange(syncedRef.current, sharedPieces);
      if (!isEmptyChange(theirs)) {
        syncedRef.current = piecesMap(sharedPieces);
        // The rebased arrangement comes back through here on the next render,
        // which is when this person's own edits are measured.
        setHistory((history) => rebaseHistory(history, theirs));
        return;
      }
    }
    const mine = piecesChange(syncedRef.current, pieces);
    if (changing) {
      if (mine.upserts.length > 0) {
        draftingRef.current = true;
        current.onDraft?.(mine);
      }
      return;
    }
    if (draftingRef.current) {
      draftingRef.current = false;
      current.onDraft?.(null);
    }
    if (isEmptyChange(mine)) return;
    syncedRef.current = piecesMap(pieces);
    current.onChange(mine);
  }, [sharedPieces, pieces, changing]);

  // Leaving the tab, or the page itself, writes what is pending right away.
  useEffect(() => {
    if (shared) return;
    const onHidden = () => {
      if (document.visibilityState === "hidden") flush();
    };
    const onPageHide = () => flush();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [flush, shared]);

  // With the autosave healthy there is nothing to warn about; the warning is
  // kept for a write that failed or one still in flight.
  useEffect(() => {
    if (!autosave.unwritten) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [autosave.unwritten]);

  const ordered = useMemo(() => stackOrder(pieces), [pieces]);
  /** The pieces a click, a hover or a step can reach; locked ones are passed over. */
  const reachable = useMemo(() => selectablePieces(ordered), [ordered]);
  // An undo or a delete can take away pieces that were in hand, and a lock
  // holds a piece out of reach; the hand only ever holds pieces that are on
  // the collage and free to move, so no group edit can touch a locked one.
  const selection = useMemo(
    () => pruneSelection(heldSelection, reachable),
    [heldSelection, reachable],
  );
  /** Everything in hand, back to front. */
  const selectedPieces = useMemo(
    () => ordered.filter((piece) => isSelected(selection, piece.id)),
    [ordered, selection],
  );
  const multiple = selectedPieces.length > 1;
  /** The piece in hand when it is the only one, which single-piece tools act on. */
  const selectedId = soleSelected(selection);
  const selected = useMemo(
    () => pieces.find((piece) => piece.id === selectedId) ?? null,
    [pieces, selectedId],
  );
  /**
   * The box the selection is drawn on and its tools float beside: the piece
   * itself, or the upright box around several.
   */
  const selectionBox = useMemo<PlacedBox | null>(() => {
    if (selectedPieces.length === 0) return null;
    if (selectedPieces.length === 1) return selectedPieces[0];
    return { ...groupBounds(selectedPieces), rotation: 0 };
  }, [selectedPieces]);
  const selectPiece = useCallback((id: string | null) => {
    setSelection(id ? selectOnly(id) : EMPTY_SELECTION);
  }, []);
  const hovered = useMemo(
    () => pieces.find((piece) => piece.id === hoveredId) ?? null,
    [pieces, hoveredId],
  );
  const hoveredOwner = hovered ? shared?.pieceOwner?.(hovered) ?? null : null;
  /** The pile the menu is listing, resolved fresh so edits keep it honest. */
  const hereStack = useMemo(() => {
    if (!hereMenu) return [];
    return hereMenu.pieceIds
      .map((id) => pieces.find((piece) => piece.id === id))
      .filter((piece): piece is CollagePiece => piece !== undefined);
  }, [hereMenu, pieces]);

  // One decision picks the floating panel on screen, so a tool's own controls
  // can never be covered by the piece strip or the stack menu.
  const panelState: PanelState = {
    mode,
    piecesHereOpen: hereStack.length > 0,
    gestureRunning: gesture.kind !== "idle",
    peekHeld: (peek.held || sourcesOn) && !over,
    hasSelection: selectedPieces.length > 0,
  };
  const panel = visiblePanel(panelState);
  const toolActive = toolSessionActive(panelState);

  // The cutout session belongs to one piece; once that piece is no longer in
  // hand, however that happened, the session is over and keeps what it made.
  useEffect(() => {
    if (cutoutSession && cutoutSession.pieceId !== selectedId) {
      endRunning("cutout");
      setHistory((current) => endRun(current));
    }
  }, [cutoutSession, endRunning, selectedId]);

  /** Commits an arrangement, coalescing a continuous run into one undo step. */
  const commit = useCallback(
    (next: readonly CollagePiece[], runLabel: string | null = null) => {
      setHistory((current) => recordArrangement(current, next, runLabel));
    },
    [],
  );

  /** Puts changed pieces back into the arrangement as one edit. */
  const editPieces = useCallback(
    (changed: readonly CollagePiece[], runLabel: string | null = null) => {
      setHistory((current) =>
        recordArrangement(
          current,
          replacePieces(current.present, changed),
          runLabel,
        ),
      );
    },
    [],
  );

  const editPiece = useCallback(
    (
      pieceId: string,
      change: (piece: CollagePiece) => CollagePiece,
      runLabel: string | null = null,
    ) => {
      setHistory((current) =>
        recordArrangement(
          current,
          current.present.map((piece) =>
            piece.id === pieceId ? change(piece) : piece,
          ),
          runLabel,
        ),
      );
    },
    [],
  );

  /** Plays an action's sound, panned toward where the pieces sit in the frame. */
  const sound = useCallback(
    (
      name: CollageSound,
      at: readonly CollagePiece[] = [],
      stack?: StackMove,
    ) => {
      const pan =
        at.length === 0
          ? 0
          : (at.reduce((sum, piece) => sum + piece.x + piece.width / 2, 0) /
              at.length /
              frame.width) *
              2 -
            1;
      playCollageSound(name, pan, stack);
    },
    [frame.width],
  );

  /**
   * A turn, held to whole steps while shift is down. Each step it catches on
   * clicks like a detent.
   */
  const lastSnapRef = useRef<number | null>(null);
  const snapTurn = useCallback(
    (raw: number, snapping: boolean) => {
      if (!snapping) {
        lastSnapRef.current = null;
        return raw;
      }
      const degrees = snapDegrees(raw, ROTATION_SNAP_DEGREES);
      if (lastSnapRef.current !== null && lastSnapRef.current !== degrees) {
        sound("snap");
      }
      lastSnapRef.current = degrees;
      return degrees;
    },
    [sound],
  );

  /**
   * The width of the frame when a drag lifted pieces, so letting go can set
   * them down with a sound; null while nothing is lifted.
   */
  const liftedRef = useRef<number | null>(null);

  const [soundOn, setSoundOn] = useState(() => !collageSoundsMuted());
  // Safari starts audio only inside a gesture, so wake it on the first one.
  useEffect(() => primeCollageSounds(), []);
  const toggleSound = useCallback(() => {
    setSoundOn((on) => {
      setCollageSoundsMuted(on);
      return !on;
    });
  }, []);

  /** Changes the paper; a color dragged through the picker rustles once a beat. */
  const lastRustleRef = useRef(0);
  const changePaper = useCallback(
    (next: CollagePaper) => {
      setPaper(next);
      const now = performance.now();
      if (now - lastRustleRef.current > 300) {
        lastRustleRef.current = now;
        sound("paper");
      }
    },
    [setPaper, sound],
  );

  useLayoutEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => {
      setScale(
        frameScale(frame, {
          width: stage.clientWidth - STAGE_PADDING * 2 - mat * 2,
          height:
            stage.clientHeight - topBand - STAGE_PADDING - mat - matCaption,
        }),
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
    // The fit is recomputed when the format changes, so a new size is shown
    // at its own zoom rather than the one the previous format was fitted at.
  }, [frame, mat, matCaption, topBand]);

  /**
   * The part of the stage in view, in frame units, kept clear of the bars
   * along its top. A corner handle that would fall outside it is pinned to
   * its edge.
   */
  const [inView, setInView] = useState<Bounds | null>(null);
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const frameNode = frameRef.current;
    if (!stage || !frameNode) return;
    const measure = () => {
      const area = stage.getBoundingClientRect();
      const origin = frameNode.getBoundingClientRect();
      const inset = HANDLE_INSET;
      setInView({
        x: (area.left + inset - origin.left) / scale,
        y: (area.top + topBand - origin.top) / scale,
        width: (area.width - inset * 2) / scale,
        height: (area.height - topBand - inset) / scale,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [scale, frame, topBand]);

  /** Converts a pointer event into frame coordinates. */
  const framePoint = useCallback(
    (event: { clientX: number; clientY: number }): Point => {
      const frame = frameRef.current;
      if (!frame) throw new Error("The collage frame is not mounted");
      const rect = frame.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) / scale,
        y: (event.clientY - rect.top) / scale,
      };
    },
    [scale],
  );

  const addPiece = useCallback(
    (item: ScrapItem, at: Point) => {
      const natural = naturalScrapSize(item);
      let size = fitWithin(natural.width, natural.height, PLACED_MAX_SIDE);
      if (phone) {
        const longest = Math.max(size.width, size.height);
        const wanted =
          Math.min(frame.width, frame.height) * PHONE_PLACED_FRAME_SHARE;
        if (longest < wanted) {
          const grow = wanted / longest;
          size = { width: size.width * grow, height: size.height * grow };
        }
      }
      // On top of everything, even where the stack has gaps in its numbering.
      const top = pieces.reduce((highest, piece) => Math.max(highest, piece.z + 1), 0);
      const piece = placedPiece(item, at, top, size);
      commit([...pieces, piece]);
      selectPiece(piece.id);
      setNotice(null);
      sound("place", [piece]);
    },
    [commit, frame, phone, pieces, selectPiece, sound],
  );

  const removeSelected = useCallback(() => {
    if (selection.ids.length === 0) return;
    // On a shared collage some pieces may only be removed by someone else;
    // those stay, and the first reason is said out loud.
    const refusal = shared?.removalRefusal;
    const refused = refusal
      ? selectedPieces.flatMap((piece) => {
          const reason = refusal(piece);
          return reason ? [{ id: piece.id, reason }] : [];
        })
      : [];
    const removable = selection.ids.filter(
      (id) => !refused.some((piece) => piece.id === id),
    );
    if (refused.length > 0) setNotice({ tone: "quiet", text: refused[0].reason });
    if (removable.length === 0) return;
    commit(removePieces(pieces, removable));
    setSelection(EMPTY_SELECTION);
    endRunning("crop");
    sound(
      "delete",
      selectedPieces.filter((piece) => removable.includes(piece.id)),
    );
  }, [
    commit,
    endRunning,
    pieces,
    selectedPieces,
    selection,
    shared?.removalRefusal,
    sound,
  ]);

  /**
   * Lays copies of the given pieces on top of the stack and takes them in
   * hand. A run label lets an alt-drag's copy and its move undo together.
   */
  const duplicateTrailRef = useRef<DuplicateTrail | null>(null);
  const duplicatePieces = useCallback(
    (
      originals: readonly CollagePiece[],
      runLabel: string | null = null,
      repeatStep = true,
    ) => {
      // Like Figma: duplicating the last copies again, after dragging them
      // into place, steps on by however far they were dragged.
      const offset = repeatStep
        ? nextDuplicateOffset(
            pieces,
            originals,
            duplicateTrailRef.current,
            COPY_OFFSET,
          )
        : COPY_OFFSET;
      const copies = copiesOnTop(pieces, originals, offset, createPieceId);
      duplicateTrailRef.current = duplicateTrail(originals, copies);
      commit([...pieces, ...copies], runLabel);
      setSelection(selectMany(copies.map((copy) => copy.id)));
      sound("duplicate", copies);
      return copies;
    },
    [commit, pieces, sound],
  );

  /** Mirrors what is in hand: one piece flips in place, several as a whole. */
  const flipSelection = useCallback(
    (axis: "x" | "y") => {
      if (selectedPieces.length === 0) return;
      sound("flip", selectedPieces);
      if (selectedPieces.length === 1) {
        editPiece(selectedPieces[0].id, (piece) => flipPiece(piece, axis));
        return;
      }
      editPieces(mirrorGroup(selectedPieces, axis));
    },
    [editPiece, editPieces, selectedPieces, sound],
  );

  /**
   * Holds everything in hand in place and puts it down. Each piece is let go
   * again on its own, from the list of pieces under a point.
   */
  const lockSelection = useCallback(() => {
    if (selectedPieces.length === 0) return;
    editPieces(selectedPieces.map((piece) => setPieceLocked(piece, true)));
    setSelection(EMPTY_SELECTION);
  }, [editPieces, selectedPieces]);

  const restackSelection = useCallback(
    (to: "forward" | "backward" | "front" | "back") => {
      if (selection.ids.length === 0) return;
      const move = {
        forward: moveGroupForward,
        backward: moveGroupBackward,
        front: moveGroupToFront,
        back: moveGroupToBack,
      }[to];
      const next = move(pieces, selection.ids);
      commit(next);
      // Pitched to where the pieces sit in the pile, so stepping one up
      // through a stack climbs a scale.
      sound(
        to === "forward" || to === "front" ? "layerUp" : "layerDown",
        selectedPieces,
        {
          from: stackHeight(pieces, selection.ids),
          to: stackHeight(next, selection.ids),
        },
      );
    },
    [commit, pieces, selectedPieces, selection, sound],
  );

  /**
   * Commits the crop session. The piece keeps its place because the crop
   * composes onto the source and the box is re-anchored about the rotation.
   */
  const commitCrop = useCallback(() => {
    if (!crop) return;
    const target = pieces.find((piece) => piece.id === crop.pieceId);
    if (target && !sameCrop(target.crop, crop.crop)) {
      editPiece(crop.pieceId, (piece) => commitCropSession(piece, crop.crop));
      sound("crop", [target]);
    }
    endRunning("crop");
  }, [crop, editPiece, endRunning, pieces, sound]);

  const cancelCrop = useCallback(() => endRunning("crop"), [endRunning]);

  /**
   * Whether the running crop has changed the piece. The crop lives outside
   * the history until it is committed, so this is an edit undo can take back.
   */
  const cropPending = useMemo(() => {
    if (!crop) return false;
    const target = pieces.find((piece) => piece.id === crop.pieceId);
    return Boolean(target && !sameCrop(target.crop, crop.crop));
  }, [crop, pieces]);

  const confirmTransform = useCallback(() => {
    endRunning("transform");
    setHistory((current) => endRun(current));
  }, [endRunning]);

  const cancelTransform = useCallback(() => {
    if (!transform) return;
    editPieces(transform.before, "transform");
    endRunning("transform");
  }, [editPieces, endRunning, transform]);

  const reshapeCutout = useCallback(
    (change: (cutout: PieceCutout) => PieceCutout) => {
      if (!cutoutSession) return;
      editPiece(
        cutoutSession.pieceId,
        (piece) =>
          piece.cutout ? { ...piece, cutout: change(piece.cutout) } : piece,
        `cutout:${cutoutSession.pieceId}`,
      );
    },
    [cutoutSession, editPiece],
  );

  const tuneCutout = useCallback(
    (tolerance: number) => reshapeCutout((cutout) => ({ ...cutout, tolerance })),
    [reshapeCutout],
  );

  const invertCutout = useCallback(
    () => reshapeCutout(invertedCutout),
    [reshapeCutout],
  );

  const confirmCutout = useCallback(() => {
    endRunning("cutout");
    setHistory((current) => endRun(current));
  }, [endRunning]);

  /** Puts the piece back the way it was when the edge control opened. */
  const cancelCutout = useCallback(() => {
    if (!cutoutSession) return;
    const { pieceId, before } = cutoutSession;
    editPiece(
      pieceId,
      ({ cutout: _cut, ...rest }) => (before ? { ...rest, cutout: before } : rest),
      `cutout:${pieceId}`,
    );
    confirmCutout();
  }, [confirmCutout, cutoutSession, editPiece]);

  const keepBackground = useCallback(() => {
    if (!cutoutSession) return;
    editPiece(
      cutoutSession.pieceId,
      ({ cutout: _cut, ...rest }) => rest,
      `cutout:${cutoutSession.pieceId}`,
    );
    confirmCutout();
  }, [confirmCutout, cutoutSession, editPiece]);

  /**
   * Puts down whatever session is running, keeping what it made: a crop is
   * committed, a cutout keeps its edge and a transform stays where it is.
   * Every way into another session goes through here first.
   */
  const settleSession = useCallback(() => {
    if (crop) commitCrop();
    else if (cutoutSession) confirmCutout();
    else if (transform) confirmTransform();
  }, [commitCrop, confirmCutout, confirmTransform, crop, cutoutSession, transform]);

  const enterCrop = useCallback(() => {
    if (!selected) return;
    settleSession();
    setSession({
      kind: "crop",
      crop: {
        pieceId: selected.id,
        crop: cropSessionStart(selected),
        before: selected.crop,
      },
    });
  }, [selected, settleSession]);

  const beginTransform = useCallback(
    (kind: "rotate" | "scale") => {
      if (!selectionBox) return;
      settleSession();
      const center = boxCenter(selectionBox);
      // Until the pointer moves, the transform reads from the selection's
      // edge so a scale starts at exactly one. A group turns by how far the
      // pointer goes round from where it was, so it starts where it stands.
      const edge = { x: center.x + selectionBox.width / 2, y: center.y };
      const pointer = lastPointerRef.current;
      const anchor =
        kind === "rotate" &&
        multiple &&
        pointer &&
        Math.hypot(pointer.x - center.x, pointer.y - center.y) > 1
          ? pointer
          : edge;
      if (kind === "rotate") sound("rotate", selectedPieces);
      setSession({
        kind: "transform",
        transform: {
          kind,
          before: selectedPieces,
          center,
          anchor,
          readout: kind === "rotate" ? "0 deg" : "100%",
        },
      });
    },
    [multiple, selectedPieces, selectionBox, settleSession, sound],
  );

  /**
   * Opens the cutout's edge control on the selected picture, cutting its
   * background away first if it still has one. The whole session, from the
   * first cut through every change of edge, is one undo step.
   */
  const beginCutout = useCallback(() => {
    if (!selected || selected.scrap.kind !== "image") return;
    settleSession();
    setSession({
      kind: "cutout",
      cutout: { pieceId: selected.id, before: selected.cutout },
    });
    if (!selected.cutout) {
      sound("cutout", [selected]);
      const cutout: PieceCutout = {
        method: "edge-color",
        tolerance: DEFAULT_CUTOUT_TOLERANCE,
      };
      editPiece(
        selected.id,
        (piece) => ({ ...piece, cutout }),
        `cutout:${selected.id}`,
      );
    }
  }, [editPiece, selected, settleSession, sound]);

  /**
   * Turns the collage over or face up again. Whatever was in hand is put
   * down first, so the back is only ever read and nothing is edited behind it.
   */
  const turnOver = useCallback(() => {
    settleSession();
    setSelection(EMPTY_SELECTION);
    setHoveredId(null);
    setHereMenu(null);
    setGesture({ kind: "idle" });
    setSession((current) => turnedOver(current));
  }, [settleSession]);

  const backContent = useMemo<CollageBackContent>(
    () => ({
      title,
      createdAt: createdAtRef.current,
      changedAt,
      pieces: normalizeStack(pieces),
      shows: backShows,
    }),
    [backShows, changedAt, pieces, title],
  );

  // The back shows the front through the paper. The last picture that drew is
  // used straight away; when the arrangement has moved on since, a fresh one
  // replaces it, either from the autosave already drawing or from a bake here.
  const standingKind = autosave.standing.kind;
  const lastPreview = autosave.preview;
  useEffect(() => {
    if (!over) return;
    if (pieces.length === 0) {
      setBleed(null);
      return;
    }
    if (lastPreview) setBleed(lastPreview);
    if (lastPreview && standingKind === "saved") return;
    if (standingKind === "saving") return;
    let cancelled = false;
    bakeCollagePreview({ frame, pieces })
      .then((baked) => {
        if (!cancelled) setBleed(baked);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setNotice({
          tone: "problem",
          text: `the front could not be drawn through the back — ${
            error instanceof CollageBakeError
              ? error.failures.map((failure) => failure.label).join(", ")
              : error instanceof Error
                ? error.message
                : String(error)
          }`,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [frame, lastPreview, over, pieces, standingKind]);

  const stepSelection = useCallback(
    (direction: 1 | -1) => {
      if (reachable.length === 0) return;
      const index = reachable.findIndex(
        (piece) => piece.id === selection.primary,
      );
      const next =
        index === -1
          ? direction === 1
            ? 0
            : reachable.length - 1
          : (index + direction + reachable.length) % reachable.length;
      selectPiece(reachable[next].id);
    },
    [reachable, selectPiece, selection.primary],
  );

  // The peek is a held key, so it lives outside the command map: it has no
  // command to run, only a state that lasts as long as the key is down.
  useEffect(() => {
    const advance = (event: PeekEvent) =>
      setPeek((current) => stepPeek(current, event));
    const onKeyDown = (event: KeyboardEvent) =>
      advance({
        kind: "keyDown",
        key: event.key,
        repeat: event.repeat,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        typing: leavesKeysAlone({
          key: event.key,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          shiftKey: event.shiftKey,
          altKey: event.altKey,
          target: event.target as HTMLElement | null,
        }),
        modeActive: mode !== "idle",
      });
    const onKeyUp = (event: KeyboardEvent) =>
      advance({ kind: "keyUp", key: event.key });
    const onBlur = () => advance({ kind: "windowBlur" });
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        advance({ kind: "pageHidden" });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [mode]);

  // A crop or a modal transform starting while the key is down puts the tags
  // away, so they never hang over a session that owns the frame.
  useEffect(() => {
    if (mode !== "idle") setPeek(createPeekState);
  }, [mode]);

  useEffect(() => {
    if (shared) return;
    const onSaveNow = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "s") return;
      if (!(event.metaKey || event.ctrlKey)) return;
      // Only the studio suppresses the browser's own save dialog.
      event.preventDefault();
      flush();
    };
    window.addEventListener("keydown", onSaveNow);
    return () => window.removeEventListener("keydown", onSaveNow);
  }, [flush, shared]);

  /**
   * Ends a run so the next edit becomes its own undo step. A press that never
   * travelled was a click, which settles on what its plan chose: the frontmost
   * piece under the pointer, the deeper one a cmd-click reached, the one piece
   * a click narrows a group to, or nothing for a click on bare paper.
   */
  const endGesture = useCallback((event?: React.PointerEvent) => {
    const press = pressRef.current;
    pressRef.current = null;
    const liftedWidth = liftedRef.current;
    if (liftedWidth !== null) {
      liftedRef.current = null;
      const at = lastPointerRef.current;
      playCollageSound("place", at ? (at.x / liftedWidth) * 2 - 1 : 0);
    }
    if (
      event &&
      press &&
      !press.moved &&
      performance.now() - press.downAt <= CLICK_MAX_MS
    ) {
      setSelection(press.selectOnClick);
      lastClickSpotRef.current = press.clickSpot ?? null;
    } else if (press) {
      lastClickSpotRef.current = null;
    }
    setGesture({ kind: "idle" });
    setGestureReadout(null);
    setSnapGuides([]);
    snapTargetsRef.current = null;
    caughtRef.current = null;
    heldCatchRef.current = null;
    slideRef.current?.stop();
    slideRef.current = null;
    slidePaceRef.current = null;
    setHistory((current) => endRun(current));
  }, []);

  /**
   * Finishes whatever is running so undo and redo step from a settled
   * arrangement: a crop, cutout or modal transform is kept as it stands, and
   * a drag stops where it is and no longer follows the pointer.
   */
  const finishRunning = useCallback(() => {
    settleSession();
    if (gesture.kind !== "idle") endGesture();
  }, [endGesture, gesture.kind, settleSession]);

  /** Steps back or forward through the history, with a sound when it moves. */
  const stepHistory = useCallback(
    (direction: "undo" | "redo") => {
      const moves =
        direction === "undo" ? canUndo(history) || cropPending : canRedo(history);
      finishRunning();
      setHistory((current) => (direction === "undo" ? undo(current) : redo(current)));
      if (moves) sound(direction);
    },
    [cropPending, finishRunning, history, sound],
  );

  // The handler reads this render's state, so it is replaced every render;
  // the listener itself is bound once and always calls the latest one,
  // rather than being rebound on every frame of a drag.
  const onKeyDown = (event: KeyboardEvent) => {
    const command = studioCommandFor(
      {
        key: event.key,
        code: event.code,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        target: event.target as HTMLElement | null,
      },
      {
        mode,
        hasSelection: selectedPieces.length > 0,
        multiple,
        hasClipboard: clipboard !== null,
      },
    );
    if (!command) return;
    event.preventDefault();

    switch (command.kind) {
      case "delete":
        removeSelected();
        break;
      case "duplicate":
        if (selectedPieces.length > 0) duplicatePieces(selectedPieces);
        break;
      case "copy":
        if (selectedPieces.length > 0) setClipboard(selectedPieces);
        break;
      case "paste":
        if (clipboard) duplicatePieces(clipboard);
        break;
      case "undo":
        stepHistory("undo");
        break;
      case "redo":
        stepHistory("redo");
        break;
      case "withhold":
        break;
      case "enterCrop":
        enterCrop();
        break;
      case "beginRotate":
        beginTransform("rotate");
        break;
      case "beginScale":
        beginTransform("scale");
        break;
      case "cutout":
        beginCutout();
        break;
      case "flip":
        flipSelection(command.axis);
        break;
      case "toggleDrawer":
        updateDrawer({ collapsed: !drawer.collapsed });
        break;
      case "confirm":
        if (crop) commitCrop();
        else if (cutoutSession) confirmCutout();
        else confirmTransform();
        break;
      case "cancel":
        if (crop) cancelCrop();
        else if (cutoutSession) cancelCutout();
        else cancelTransform();
        break;
      case "deselect":
        setSelection(EMPTY_SELECTION);
        break;
      case "selectAll":
        setSelection(selectAll(ordered));
        break;
      case "selectNext":
        stepSelection(1);
        break;
      case "selectPrevious":
        stepSelection(-1);
        break;
      case "selectInStack": {
        // Stepping into a pile only changes what is in hand, never the
        // order the pieces are stacked in.
        const next = neighborInStack(
          reachable,
          selection.primary,
          command.direction,
        );
        if (next) selectPiece(next);
        break;
      }
      case "nudge":
        if (selectedPieces.length > 0) {
          // A burst of nudges to the same hand undoes as one step.
          editPieces(
            translateGroup(selectedPieces, command.dx, command.dy),
            `nudge:${selection.ids.join(",")}`,
          );
        }
        break;
      case "order":
        restackSelection(command.to);
        break;
      case "showKeys":
        setShowKeys((value) => !value);
        break;
      case "turnOver":
        turnOver();
        break;
    }
  };
  const onKeyDownRef = useRef(onKeyDown);
  onKeyDownRef.current = onKeyDown;
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDownRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  /** Lines shown while a carried piece is caught on another or the frame. */
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  /**
   * What a drag can catch on, worked out once per carry: the carried group's
   * bounds and every other piece's, in frame units.
   */
  const snapTargetsRef = useRef<{
    origins: readonly CollagePiece[];
    moving: SnapBox;
    others: SnapBox[];
  } | null>(null);
  /** What the drag last caught on, so a fresh catch clicks once. */
  const caughtRef = useRef<string | null>(null);
  /** What each axis last caught on, so a catch holds while it is in reach. */
  const heldCatchRef = useRef<MoveSnap["caught"] | null>(null);
  /** The paper shuffle that sounds while pieces are carried. */
  const slideRef = useRef<CollageSlide | null>(null);
  /** Where and when the shuffle last read the pointer, to tell its speed. */
  const slidePaceRef = useRef<{ at: Point; time: number } | null>(null);
  useEffect(() => () => slideRef.current?.stop(), []);

  /**
   * Carries the pieces a move gesture holds to follow the pointer. Shift keeps
   * the move to the axis the drag has mostly travelled along, decided afresh
   * each time so the axis can change mid-drag.
   */
  const carry = useCallback(
    (
      origins: readonly CollagePiece[],
      grabbedAt: Point,
      point: Point,
      lockAxis: boolean,
      snapping: boolean,
    ) => {
      const travel = { x: point.x - grabbedAt.x, y: point.y - grabbedAt.y };
      const locked = lockAxis ? lockToAxis(travel) : travel;
      let delta = locked;
      let guides: SnapGuide[] = [];
      let caught: string | null = null;
      if (snapping) {
        let targets = snapTargetsRef.current;
        if (!targets || targets.origins !== origins) {
          const carried = new Set(origins.map((piece) => piece.id));
          targets = {
            origins,
            moving: {
              ...groupBounds(origins),
              middleOnly: !origins.every(snapsByEdges),
            },
            others: ordered
              .filter((piece) => !carried.has(piece.id))
              .map((piece) => ({
                ...groupBounds([piece]),
                middleOnly: !snapsByEdges(piece),
              })),
          };
          snapTargetsRef.current = targets;
        }
        const snap = snapMove({
          moving: targets.moving,
          travel: locked,
          others: targets.others,
          frame: { width: frame.width, height: frame.height },
          reach: MOVE_SNAP_REACH / scale,
          near: MOVE_SNAP_NEAR / scale,
          holding: heldCatchRef.current,
          lock: lockAxis ? (locked.x !== 0 ? "x" : "y") : null,
        });
        heldCatchRef.current = snap.caught;
        delta = snap.delta;
        guides = snap.guides;
        caught =
          snap.caught.x || snap.caught.y
            ? `${snap.caught.x}|${snap.caught.y}`
            : null;
      } else {
        heldCatchRef.current = null;
      }
      if (snapping && !snapLearnedRef.current) {
        snapLearnedRef.current = true;
        rememberLearned(SNAP_LEARNED_KEY);
      }
      setSnapHint(!snapping && !snapLearnedRef.current);
      const pan = (point.x / frame.width) * 2 - 1;
      if (caught && caught !== caughtRef.current) {
        playCollageSound("snap", pan);
        slideRef.current?.duck();
      }
      caughtRef.current = caught;
      setSnapGuides(guides);

      // The shuffle follows how fast the pieces travel.
      const now = performance.now();
      const last = slidePaceRef.current;
      if (!last) {
        slidePaceRef.current = { at: point, time: now };
      } else {
        const elapsed = now - last.time;
        if (elapsed >= SLIDE_SAMPLE_MS) {
          const distance =
            Math.hypot(point.x - last.at.x, point.y - last.at.y) * scale;
          slideRef.current?.move(distance / elapsed / SLIDE_FULL_SPEED, pan);
          slidePaceRef.current = { at: point, time: now };
        }
      }

      editPieces(translateGroup(origins, delta.x, delta.y), "move");
    },
    [editPieces, frame.height, frame.width, ordered, scale],
  );

  // Pressing or letting go of shift mid-drag locks or frees the axis at once,
  // and cmd or ctrl starts or stops snapping, without waiting for the pointer
  // to move again.
  useEffect(() => {
    if (gesture.kind !== "move") {
      setSnapHint(false);
      return;
    }
    const { origins, grabbedAt } = gesture;
    const onModifier = (event: KeyboardEvent) => {
      if (!["Shift", "Meta", "Control"].includes(event.key)) return;
      const point = lastPointerRef.current;
      if (!point || !pressRef.current?.moved) return;
      carry(
        origins,
        grabbedAt,
        point,
        event.shiftKey,
        event.metaKey || event.ctrlKey,
      );
    };
    window.addEventListener("keydown", onModifier);
    window.addEventListener("keyup", onModifier);
    return () => {
      window.removeEventListener("keydown", onModifier);
      window.removeEventListener("keyup", onModifier);
    };
  }, [carry, gesture]);

  /** Remembers that alt turns several pieces each in place, so its hint goes. */
  const learnTurnEach = useCallback(() => {
    if (turnEachLearnedRef.current) return;
    turnEachLearnedRef.current = true;
    rememberLearned(TURN_EACH_LEARNED_KEY);
  }, []);

  /**
   * Turns several held pieces to follow the pointer round the group's middle.
   * With alt each piece turns about its own middle and stays where it is;
   * shift snaps the turn to steps.
   */
  const turnGroup = useCallback(
    (
      running: Extract<Gesture, { kind: "groupRotate" }>,
      point: Point,
      stepped: boolean,
      each: boolean,
    ) => {
      const center = boxCenter(running.bounds);
      const raw = normalizeDegrees(
        angleAbout(center, point) - running.grabAngle,
      );
      const degrees = snapTurn(raw, stepped);
      if (each) learnTurnEach();
      editPieces(
        turnSeveral(running.before, center, degrees, each),
        "groupRotate",
      );
      setGesture({ ...running, turned: degrees, each });
      setGestureReadout(
        severalTurnReadout(degrees, each, turnEachLearnedRef.current),
      );
    },
    [editPieces, learnTurnEach, snapTurn],
  );

  // Pressing or letting go of alt or shift while several pieces turn switches
  // between turning each and turning as one, or stepping, at once.
  useEffect(() => {
    if (gesture.kind !== "groupRotate") return;
    const onModifier = (event: KeyboardEvent) => {
      if (!["Shift", "Alt"].includes(event.key)) return;
      // Alt on its own would otherwise open the menu bar on some systems.
      if (event.key === "Alt") event.preventDefault();
      const point = lastPointerRef.current;
      if (!point) return;
      turnGroup(gesture, point, event.shiftKey, event.altKey);
    };
    window.addEventListener("keydown", onModifier);
    window.addEventListener("keyup", onModifier);
    return () => {
      window.removeEventListener("keydown", onModifier);
      window.removeEventListener("keyup", onModifier);
    };
  }, [gesture, turnGroup]);

  const onStagePointerMove = useCallback(
    (event: React.PointerEvent) => {
      if (over) return;
      const point = framePoint(event);
      lastPointerRef.current = point;

      // What a click would take, shown faintly so a buried piece can be seen
      // before it is reached for. A rotated-rect test per piece, no pixels.
      // A finger has no hover, so nothing is outlined ahead of a tap.
      if (gesture.kind === "idle" && !toolActive && event.pointerType !== "touch") {
        const under = topPieceUnder(reachable, point);
        setHoveredId(under?.id ?? null);
      }

      const press = pressRef.current;
      if (press && !press.moved) {
        // Past the threshold this press is a drag, not a click, so release
        // leaves the selection with the pieces that moved.
        const travelled =
          Math.hypot(point.x - press.at.x, point.y - press.at.y) * scale;
        const threshold =
          event.pointerType === "touch" ? DRAG_START_TOUCH_PX : DRAG_START_PX;
        if (travelled > threshold) {
          press.moved = true;
          if (gesture.kind === "move") {
            sound("pickup", gesture.origins);
            liftedRef.current = frame.width;
            slideRef.current?.stop();
            slideRef.current = startCollageSlide(
              (point.x / frame.width) * 2 - 1,
            );
          }
        }
      }

      if (transform) {
        const { before, center, anchor } = transform;
        if (transform.kind === "rotate") {
          if (before.length === 1) {
            const raw = rotationToPointer(before[0], point);
            const degrees = snapTurn(raw, event.shiftKey);
            editPieces([{ ...before[0], rotation: degrees }], "transform");
            setTransform({ ...transform, readout: `${Math.round(degrees)} deg` });
          } else {
            const raw = normalizeDegrees(
              angleAbout(center, point) - angleAbout(center, anchor),
            );
            const degrees = snapTurn(raw, event.shiftKey);
            const each = event.altKey;
            if (each) learnTurnEach();
            editPieces(turnSeveral(before, center, degrees, each), "transform");
            setTransform({
              ...transform,
              readout: severalTurnReadout(
                degrees,
                each,
                turnEachLearnedRef.current,
              ),
            });
          }
        } else {
          const factor = scaleFromPointer(center, anchor, point);
          if (before.length === 1) {
            editPieces(
              [{ ...before[0], ...scaleAboutCenter(before[0], factor) }],
              "transform",
            );
            setTransform({
              ...transform,
              readout: `${Math.round(factor * 100)}%`,
            });
          } else {
            const even = Math.max(MIN_GROUP_FACTOR, factor);
            editPieces(
              scaleGroup(before, { anchor: center, x: even, y: even }),
              "transform",
            );
            setTransform({
              ...transform,
              readout: `${Math.round(even * 100)}%`,
            });
          }
        }
        return;
      }

      if (gesture.kind === "idle") return;
      if (gesture.kind === "marquee") {
        // Until the press travels it may still be a click on bare paper, so
        // the hand is left as the press found it.
        if (!press?.moved) return;
        const area = rectBetween(gesture.start, point);
        const touched = piecesInRect(reachable, area).map((piece) => piece.id);
        setSelection(marqueeSelection(gesture.base, touched, gesture.additive));
        setGesture({ ...gesture, end: point });
        return;
      }
      if (gesture.kind === "move") {
        // Nothing is carried until the press has travelled far enough to be
        // a drag, so selecting a piece leaves it exactly where it was.
        if (!press?.moved) return;
        const { origins, grabbedAt } = gesture;
        // A copy is pulled out only once the press is a drag, and the copy and
        // its move undo together.
        if (gesture.copyOnDrag) {
          // An alt-drag's copy follows the pointer rather than a remembered
          // step, and a later duplicate of it repeats where it was dragged.
          const copies = duplicatePieces(origins, "move", false);
          setGesture({ kind: "move", origins: copies, grabbedAt });
          return;
        }
        carry(
          origins,
          grabbedAt,
          point,
          event.shiftKey,
          event.metaKey || event.ctrlKey,
        );
        return;
      }
      if (gesture.kind === "groupScale") {
        const { grip } = gesture;
        const reach = {
          bounds: gesture.bounds,
          pointer: {
            x: point.x + gesture.toGrip.x,
            y: point.y + gesture.toGrip.y,
          },
          // As on one piece: shift frees the ratio, alt grows about the middle.
          keepAspect: !event.shiftKey,
          aboutCenter: event.altKey,
        };
        const grow =
          grip.kind === "corner"
            ? groupScaleFromCorner({ ...reach, corner: grip.corner })
            : groupScaleFromEdge({ ...reach, edge: grip.edge });
        editPieces(scaleGroup(gesture.before, grow), "groupScale");
        const across = grow.x < 0 || grow.y < 0 ? " · flipped" : "";
        const wide = Math.round(Math.abs(grow.x) * 100);
        const tall = Math.round(Math.abs(grow.y) * 100);
        setGestureReadout(
          wide === tall
            ? `scale ${wide}%${across}`
            : `scale ${wide}% × ${tall}%${across}`,
        );
        return;
      }
      if (gesture.kind === "groupRotate") {
        turnGroup(gesture, point, event.shiftKey, event.altKey);
        return;
      }
      if (gesture.kind === "resize") {
        const { before, grip } = gesture;
        const reach = {
          box: before,
          rotationDegrees: before.rotation,
          pointer: {
            x: point.x + gesture.toGrip.x,
            y: point.y + gesture.toGrip.y,
          },
          // A picture keeps its proportions, from an edge as from a corner;
          // shift frees them and alt grows the piece about its own center.
          keepAspect: !event.shiftKey,
          aboutCenter: event.altKey,
        };
        // A heading pulled from any edge keeps its type size: from a side
        // its words rewrap to the new width and the piece grows downward to
        // hold the lines; from the top or bottom the box gains or loses room
        // around the lines. Only the corners scale it.
        if (
          grip.kind === "edge" &&
          before.scrap.kind === "heading" &&
          isFullCrop(before.crop)
        ) {
          const headingDrag = {
            box: before,
            scrap: before.scrap,
            letteringWidth: before.letteringWidth,
            pointer: reach.pointer,
            aboutCenter: event.altKey,
          };
          const resized =
            grip.edge === "left" || grip.edge === "right"
              ? rewrapHeadingFromSide({ ...headingDrag, edge: grip.edge })
              : resizeHeadingFromEnd({ ...headingDrag, edge: grip.edge });
          editPieces([{ ...before, ...resized }], `resize:${before.id}`);
          setGestureReadout(
            grip.edge === "left" || grip.edge === "right"
              ? `wrap ${Math.round(resized.letteringWidth)}px`
              : `height ${Math.round(resized.height)}px`,
          );
          return;
        }
        const drag =
          grip.kind === "corner"
            ? dragCorner({ ...reach, corner: grip.corner })
            : dragEdge({ ...reach, edge: grip.edge });
        // Pulled past the far side, the piece turns over across that axis.
        editPieces(
          [
            {
              ...before,
              ...drag.box,
              flipX: drag.flippedX ? !before.flipX : before.flipX,
              flipY: drag.flippedY ? !before.flipY : before.flipY,
            },
          ],
          `resize:${before.id}`,
        );
        const wide = Math.round((drag.box.width / before.width) * 100);
        const tall = Math.round((drag.box.height / before.height) * 100);
        const across = drag.flippedX || drag.flippedY ? " · flipped" : "";
        setGestureReadout(
          wide === tall
            ? `scale ${wide}%${across}`
            : `scale ${wide}% × ${tall}%${across}`,
        );
        return;
      }
      if (gesture.kind === "rotate") {
        const { before, grabAngle } = gesture;
        // The piece turns by as much as the pointer has gone round its
        // center since the press, so grabbing any corner starts it still.
        const raw = normalizeDegrees(
          before.rotation + angleAbout(boxCenter(before), point) - grabAngle,
        );
        const degrees = snapTurn(raw, event.shiftKey);
        editPieces([{ ...before, rotation: degrees }], `rotate:${before.id}`);
        setGestureReadout(`rotate ${Math.round(degrees)} deg`);
      }
    },
    [
      carry,
      duplicatePieces,
      editPiece,
      editPieces,
      frame.width,
      framePoint,
      gesture,
      learnTurnEach,
      over,
      reachable,
      scale,
      snapTurn,
      sound,
      toolActive,
      transform,
      turnGroup,
    ],
  );

  /**
   * A press is planned the moment it lands (see planSelectionPress): a drag
   * moves what is in hand when the press is inside it, and a click settles on
   * release, because only then is it known that the press was a click and not
   * the start of a drag. Clicking the same spot again reaches one piece
   * further down. Shift adds or takes away a piece; cmd or ctrl reaches the
   * next piece down instead.
   */
  const beginMove = (piece: CollagePiece, event: React.PointerEvent) => {
    event.stopPropagation();
    if (event.button !== 0) return;
    if (transform) {
      confirmTransform();
      return;
    }
    // Pressing a piece puts a running cutout down, keeping the edge it has.
    if (cutoutSession) confirmCutout();
    setHereMenu(null);
    const at = framePoint(event);
    const deep = event.metaKey || event.ctrlKey;
    const additive = event.shiftKey;
    const lastSpot = lastClickSpotRef.current;
    const sameSpot =
      lastSpot !== null &&
      Math.hypot(event.clientX - lastSpot.x, event.clientY - lastSpot.y) <=
        SAME_SPOT_PX;
    // The element took the press, so when the rotated-box test misses by a
    // rounding hair at an edge, the piece the page hit is the answer.
    const plan = planSelectionPress(
      reachable,
      at,
      selection,
      multiple ? selectionBox : null,
      { deep, additive, sameSpot },
    ) ?? {
      selectOnDown: selectOnly(piece.id),
      dragIds: [piece.id],
      selectOnClick: selectOnly(piece.id),
    };
    (event.target as Element).setPointerCapture?.(event.pointerId);
    setSelection(plan.selectOnDown);
    endRunning("crop");
    pressRef.current = {
      at,
      downAt: performance.now(),
      selectOnClick: plan.selectOnClick,
      moved: false,
      clickSpot:
        deep || additive ? undefined : { x: event.clientX, y: event.clientY },
    };
    setGesture({
      kind: "move",
      origins: piecesById(pieces, plan.dragIds),
      grabbedAt: at,
      // Alt-dragging pulls out a copy, but only once the pointer travels, so
      // a plain alt-click just selects.
      copyOnDrag: event.altKey,
    });
  };

  /**
   * A press on bare paper, in the frame or on the stage around it. It puts a
   * running tool down. Inside the box around several held pieces it grabs
   * them all (see planBarePress); elsewhere it lets go of what is in hand
   * (shift keeps it) and starts a marquee that takes every piece it touches.
   */
  const onStagePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || over) return;
    const target = event.target as HTMLElement;
    const onBarePaper = target.dataset.marqueeGround !== undefined;
    const inFrame = frameRef.current?.contains(target) ?? false;
    // The bars floating over the stage keep their own presses.
    if (!onBarePaper && !inFrame) return;
    setHereMenu(null);
    // Clicking away confirms a running mode rather than losing it.
    if (transform) {
      confirmTransform();
      return;
    }
    if (crop) {
      commitCrop();
      return;
    }
    if (cutoutSession) {
      confirmCutout();
      return;
    }
    if (!onBarePaper) {
      setSelection(EMPTY_SELECTION);
      return;
    }
    const at = framePoint(event);
    const plan = planBarePress(
      at,
      selection,
      multiple ? selectionBox : null,
      event.shiftKey,
    );
    event.currentTarget.setPointerCapture(event.pointerId);
    if (plan.kind === "drag") {
      // Bare paper inside the group's box is part of the group: a drag from
      // there carries every piece, and the hand is kept until release.
      pressRef.current = {
        at,
        downAt: performance.now(),
        selectOnClick: plan.selectOnClick,
        moved: false,
      };
      setGesture({
        kind: "move",
        origins: piecesById(pieces, plan.dragIds),
        grabbedAt: at,
        copyOnDrag: event.altKey,
      });
      return;
    }
    // A finger on bare paper is usually reaching past the pieces, so a tap
    // there lets go of what is in hand and a quick swipe does nothing. Only a
    // finger held still first draws a selection box.
    if (phone && event.pointerType === "touch") {
      pressRef.current = {
        at,
        downAt: performance.now(),
        selectOnClick: EMPTY_SELECTION,
        moved: false,
      };
      cancelBoxHold();
      boxHoldRef.current = {
        pointerId: event.pointerId,
        clientX: event.clientX,
        clientY: event.clientY,
        timer: window.setTimeout(() => {
          boxHoldRef.current = null;
          const press = pressRef.current;
          if (!press || press.moved) return;
          // From here the finger's travel draws the box, and letting go
          // keeps what it took rather than counting as a tap.
          press.moved = true;
          setSelection(EMPTY_SELECTION);
          setHoldMark(at);
          setGesture({
            kind: "marquee",
            start: at,
            end: at,
            base: EMPTY_SELECTION,
            additive: false,
          });
        }, PHONE_BOX_HOLD_MS),
      };
      return;
    }
    setSelection(plan.base);
    pressRef.current = {
      at,
      downAt: performance.now(),
      selectOnClick: plan.base,
      moved: false,
    };
    setGesture({
      kind: "marquee",
      start: at,
      end: at,
      base: plan.base,
      additive: plan.additive,
    });
  };

  /**
   * A finger resting still on a piece and then lifted stands in for the
   * right-click a mouse has: it opens the list of pieces under that spot,
   * which is also where a locked piece is let go again. The list waits for
   * the lift so a second finger can still tap more pieces into the hand
   * meanwhile. A ring under the finger shows the rest has counted, here and
   * when a finger resting on bare paper is ready to draw a box.
   */
  const longPressRef = useRef<{
    timer: number;
    pointerId: number;
    clientX: number;
    clientY: number;
    /** Once the finger has rested on pieces: what lifting it would list. */
    here?: { at: Point; pieceIds: string[] };
  } | null>(null);
  const [holdMark, setHoldMark] = useState<Point | null>(null);
  const gestureRef = useRef(gesture);
  gestureRef.current = gesture;
  const cancelLongPress = () => {
    const held = longPressRef.current;
    setHoldMark(null);
    if (!held) return;
    window.clearTimeout(held.timer);
    longPressRef.current = null;
  };
  useEffect(() => () => cancelLongPress(), []);
  const startLongPress = (event: React.PointerEvent) => {
    if (over || toolActive || transform) return;
    const { clientX, clientY, pointerId } = event;
    const timer = window.setTimeout(() => {
      const held = longPressRef.current;
      if (!held || held.pointerId !== pointerId) return;
      const at = framePoint({ clientX, clientY });
      const stack = piecesUnder(pieces, at);
      if (stack.length === 0) {
        longPressRef.current = null;
        return;
      }
      held.here = { at, pieceIds: stack.map((piece) => piece.id) };
      setHoldMark(at);
    }, LONG_PRESS_MS);
    longPressRef.current = { timer, pointerId, clientX, clientY };
  };

  /** Lifting a finger that rested on pieces opens the list of them. */
  const openHeldList = () => {
    const here = longPressRef.current?.here;
    if (!here) return;
    const running = gestureRef.current;
    if (running.kind === "move" && pressRef.current?.moved) {
      editPieces(running.origins, "move");
    }
    pressRef.current = null;
    setGesture({ kind: "idle" });
    setGestureReadout(null);
    setHistory((current) => endRun(current));
    setHereMenu(here);
  };

  /**
   * Fingers on the stage, by pointer, where each last was on screen. They are
   * followed as the events pass down to whatever each finger landed on, so a
   * second finger can turn a one-finger drag into a pinch.
   */
  const touchesRef = useRef(new Map<number, { clientX: number; clientY: number }>());
  /** A finger resting on bare paper, waiting to see if it is held long enough to draw a box. */
  const boxHoldRef = useRef<{
    pointerId: number;
    clientX: number;
    clientY: number;
    timer: number;
  } | null>(null);
  const cancelBoxHold = () => {
    if (boxHoldRef.current) window.clearTimeout(boxHoldRef.current.timer);
    boxHoldRef.current = null;
  };
  useEffect(() => cancelBoxHold, []);
  /** Second fingers that tapped a piece into the selection, whose lift is theirs alone. */
  const addingFingersRef = useRef(new Set<number>());
  const fingerPair = (): FingerPair | null => {
    const [first, second] = [...touchesRef.current.values()];
    if (!first || !second) return null;
    return { a: framePoint(first), b: framePoint(second) };
  };

  /**
   * A second finger landing while pieces are in hand starts a pinch: from
   * then on the two fingers grow, turn and carry what is held, and the press
   * the first finger began no longer counts as a drag or a tap.
   */
  const onStageTouchDown = (event: React.PointerEvent) => {
    if (event.pointerType !== "touch") return;
    // A new first finger starts a new touch, whatever was left over.
    if (event.isPrimary) touchesRef.current.clear();
    touchesRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
    cancelLongPress();
    if (touchesRef.current.size === 1) startLongPress(event);
    if (touchesRef.current.size !== 2) return;
    cancelBoxHold();
    if (over || toolActive || transform || selectedPieces.length === 0) return;
    // Holding one piece still and tapping another with a second finger adds
    // it to the selection, as in Freeform; a second finger on a held piece or
    // on bare paper starts a pinch instead.
    const press = pressRef.current;
    if (gesture.kind === "move" && press && !press.moved) {
      const tapped = topPieceUnder(reachable, framePoint(event));
      if (tapped && !isSelected(selection, tapped.id)) {
        event.stopPropagation();
        const ids = [...selection.ids, tapped.id];
        const next = selectMany(ids);
        setSelection(next);
        press.selectOnClick = next;
        setGesture({ ...gesture, origins: piecesById(pieces, ids) });
        addingFingersRef.current.add(event.pointerId);
        touchesRef.current.delete(event.pointerId);
        return;
      }
    }
    const start = fingerPair();
    if (!start) return;
    // The second finger belongs to the pinch, not to the piece under it.
    event.stopPropagation();
    pressRef.current = null;
    setHereMenu(null);
    setGesture({ kind: "pinch", before: selectedPieces, start });
  };

  const onStageTouchMove = (event: React.PointerEvent) => {
    if (event.pointerType !== "touch") return;
    if (addingFingersRef.current.has(event.pointerId)) {
      event.stopPropagation();
      return;
    }
    if (!touchesRef.current.has(event.pointerId)) return;
    const held = longPressRef.current;
    if (
      held &&
      Math.hypot(event.clientX - held.clientX, event.clientY - held.clientY) >
        LONG_PRESS_SLOP
    ) {
      cancelLongPress();
    }
    touchesRef.current.set(event.pointerId, {
      clientX: event.clientX,
      clientY: event.clientY,
    });
    const hold = boxHoldRef.current;
    if (
      hold &&
      hold.pointerId === event.pointerId &&
      Math.hypot(event.clientX - hold.clientX, event.clientY - hold.clientY) >
        PHONE_BOX_HOLD_SLOP
    ) {
      cancelBoxHold();
    }
    if (gesture.kind !== "pinch") return;
    event.stopPropagation();
    const now = fingerPair();
    if (!now) return;
    editPieces(pinchedPieces(gesture.before, gesture.start, now), "pinch");
    const { factor, degrees } = pinchChange(gesture.start, now);
    setGestureReadout(
      `scale ${Math.round(factor * 100)}% · rotate ${Math.round(((normalizeDegrees(degrees) + 180) % 360) - 180)} deg`,
    );
  };

  const onStageTouchEnd = (event: React.PointerEvent) => {
    if (event.pointerType !== "touch") return;
    touchesRef.current.delete(event.pointerId);
    if (longPressRef.current?.pointerId === event.pointerId) openHeldList();
    cancelLongPress();
    if (boxHoldRef.current?.pointerId === event.pointerId) cancelBoxHold();
    // The tapping finger's lift must not end the drag the first finger holds.
    if (addingFingersRef.current.delete(event.pointerId)) {
      event.stopPropagation();
      return;
    }
    if (gesture.kind !== "pinch") return;
    // Lifting either finger settles the pinch; the finger left down does
    // nothing until it is lifted too.
    event.stopPropagation();
    endGesture();
  };

  /**
   * Starts a drag from one of the grips around the selection: a corner or an
   * edge scales it, and the squares just past the corners turn it about its
   * middle. One piece and several work the same way.
   */
  const beginGrip = (zone: HandleZone, event: React.PointerEvent) => {
    event.stopPropagation();
    if (event.button !== 0 || !selectionBox) return;
    (event.target as Element).setPointerCapture?.(event.pointerId);
    const pressed = framePoint(event);
    const box = selectionBox;
    if (zone.kind === "rotate") {
      const grabAngle = angleAbout(boxCenter(box), pressed);
      sound("rotate", selectedPieces);
      if (multiple) {
        setGesture({
          kind: "groupRotate",
          bounds: box,
          before: selectedPieces,
          grabAngle,
          turned: 0,
          each: event.altKey,
        });
      } else {
        setGesture({ kind: "rotate", before: selectedPieces[0], grabAngle });
      }
      return;
    }
    const grip: ScaleGrip =
      zone.kind === "corner"
        ? { kind: "corner", corner: zone.corner }
        : { kind: "edge", edge: zone.edge };
    let toGrip: Point;
    if (grip.kind === "corner") {
      const actual = cornerPoint(box, box.rotation, grip.corner);
      toGrip = { x: actual.x - pressed.x, y: actual.y - pressed.y };
    } else {
      toGrip = edgeGrabOffset(box, box.rotation, grip.edge, pressed);
    }
    if (multiple) {
      setGesture({
        kind: "groupScale",
        grip,
        bounds: box,
        before: selectedPieces,
        toGrip,
      });
    } else {
      setGesture({ kind: "resize", grip, before: selectedPieces[0], toGrip });
    }
  };

  /**
   * Leaving writes what is pending first. A write that is simply in flight is
   * not a reason to stop him: it will land. Only a write that has actually
   * failed asks, because that work really would be lost.
   */
  const leave = () => {
    flush();
    if (autosave.standing.kind === "failed") {
      setConfirmingLeave(true);
      return;
    }
    onLeave();
  };

  /**
   * Hands the browser the files of one export to save. A phone only lets a
   * file be saved straight from a tap, and an export is long done baking by
   * then, so there each file waits in a panel with its own save button.
   */
  const saveFiles = (files: ReadyFile[]) => {
    if (phone) {
      setReadyFiles((current) => [
        ...(current ?? []).filter(
          (ready) => !files.some((file) => file.name === ready.name),
        ),
        ...files,
      ]);
      return;
    }
    downloadFiles(files);
  };

  const saveFile = (file: Blob, name: string, label?: string) =>
    saveFiles([{ file, name, label }]);

  /** The caption the mat carries under an exported picture or flip. */
  const exportCaption = () => ({
    title: title.trim(),
    detail: `${pieces.length} piece${pieces.length === 1 ? "" : "s"} · made ${madeOn(createdAtRef.current)}`,
  });

  /** Bakes the front, and the back that shows that very front through it. */
  const bakeSides = async () => {
    const front = await bakeCollage({
      frame,
      pieces,
      paper: paper.color,
      grain: paper.grain,
    });
    const back = await bakeCollageBack({
      frame,
      paper,
      content: backContent,
      front,
      favicons: await resolveBackFavicons(collageProvenance(backContent.pieces)),
      thumbnails: await resolveBackThumbnails(backContent.pieces),
      look: backLook,
    });
    return { front, back };
  };

  /** Names what went wrong with an export, and the pieces that could not be drawn. */
  const exportProblem = (what: string, error: unknown) =>
    error instanceof CollageBakeError
      ? `could not export${what ? ` ${what}` : ""} — these could not be drawn: ${error.failures
          .map((failure) => failure.label)
          .join(", ")}`
      : `could not export${what ? ` ${what}` : ""} — ${error instanceof Error ? error.message : String(error)}`;

  /**
   * Exports the front and the back as two pictures of the same size, each on
   * the mat the studio shows it on, with the caption along the bottom.
   */
  const download = async () => {
    if (pieces.length === 0) return;
    setExporting(true);
    setNotice(null);
    setReadyFiles(null);
    const name = collageExportName(title);
    try {
      const { front, back } = await bakeSides();
      const caption = exportCaption();
      const [frontFile, backFile] = await Promise.all([
        frameExport(front, caption),
        frameExport(back, caption),
      ]);
      saveFiles([
        { file: frontFile, name: `${name} front.jpg`, label: "front · jpg" },
        { file: backFile, name: `${name} back.jpg`, label: "back · jpg" },
      ]);
    } catch (error) {
      // An export is asked for out loud, so it fails out loud, naming the
      // pieces that would have left holes in the picture.
      setNotice({ tone: "problem", text: exportProblem("", error) });
    } finally {
      setExporting(false);
    }
  };

  /** Exports the framed collage turning from its front to its back and over again. */
  const downloadFlip = async () => {
    if (pieces.length === 0) return;
    setVideoProgress(0);
    setNotice(null);
    setReadyFiles(null);
    try {
      const { front, back } = await bakeSides();
      const { bakeFlipVideo } = await import("./collageFlipVideo");
      const video = await bakeFlipVideo({
        front,
        back,
        caption: exportCaption(),
        onProgress: (done, total) => setVideoProgress(done / total),
      });
      saveFile(video, `${collageExportName(title)} flip.mp4`, "flip · mp4");
    } catch (error) {
      setNotice({ tone: "problem", text: exportProblem("the flip", error) });
    } finally {
      setVideoProgress(null);
    }
  };

  const animates = useCollageAnimates(pieces);
  const videoSupport = videoExportSupport();

  /**
   * Exports the front as a looping video of its animated pieces. The encoder
   * loads only when asked for, so the studio stays light without it.
   */
  const downloadVideo = async () => {
    if (!videoSupport.ok) {
      setNotice({
        tone: "problem",
        text: `could not export mp4 — ${videoSupport.reason}`,
      });
      return;
    }
    setVideoProgress(0);
    setNotice(null);
    setReadyFiles(null);
    try {
      const { bakeCollageVideo } = await import("./collageVideo");
      const video = await bakeCollageVideo({
        frame,
        pieces,
        paper: paper.color,
        grain: paper.grain,
        caption: exportCaption(),
        onProgress: (done, total) => setVideoProgress(done / total),
      });
      saveFile(video, `${collageExportName(title)}.mp4`);
    } catch (error) {
      setNotice({ tone: "problem", text: exportProblem("mp4", error) });
    } finally {
      setVideoProgress(null);
    }
  };

  /** Saves the collage as a file that opens it again in another browser. */
  const downloadCollageFile = async () => {
    flush();
    setReadyFiles(null);
    const record = collageFromDraft({
      draft: draftRef.current,
      standing: autosave.standing,
      opened: editing,
      preview: autosave.preview,
    });
    if (!record) return;
    try {
      const text = await encodeCollageFile(record);
      saveFile(
        new Blob([text], { type: "application/json" }),
        collageFileName(record.title),
      );
    } catch (error) {
      setNotice({
        tone: "problem",
        text: `could not save the file — ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  const onBackProblem = useCallback((text: string) => {
    setNotice({ tone: "problem", text });
  }, []);

  const onCutoutFailed = useCallback((_pieceId: string, reason: string) => {
    setNotice({
      tone: "problem",
      text: `a background could not be removed — ${reason}`,
    });
    // The piece keeps its cutout so the slider can be retried, but nothing
    // pretends the cut happened.
  }, []);

  // Modal transforms and handle drags speak through the same slip.
  const readout = transform
    ? `${transform.kind} ${transform.readout}`
    : (gestureReadout ?? (snapHint && !phone ? SNAP_HINT : null));
  const standing = standingWords(autosave.standing);

  const cropping = crop
    ? pieces.find((piece) => piece.id === crop.pieceId) ?? null
    : null;

  /**
   * The area a marquee is sweeping. Its far corner only moves once the press
   * has become a drag, so a click on bare paper draws nothing.
   */
  const marqueeArea =
    gesture.kind === "marquee" &&
    (gesture.end.x !== gesture.start.x || gesture.end.y !== gesture.start.y)
      ? rectBetween(gesture.start, gesture.end)
      : null;

  return (
    <div
      className={`collage-studio${phone ? " collage-studio--phone" : ""}${
        slim ? " collage-studio--slim" : ""
      }${
        phone && !drawer.collapsed ? " collage-studio--picking" : ""
      }${sheet ? " collage-studio--sheet" : ""}`}
    >
      {/* The drawer follows the page theme; the sheet keeps its own paper. */}
      <ScrapGroundContext.Provider value={dark ? "dark" : "paper"}>
        <ScrapTray
          items={scraps}
          dock={phone ? "bottom" : "side"}
          width={drawer.width}
          defaultWidth={drawerWidth}
          collapsed={drawer.collapsed}
          onWidth={(width) => updateDrawer({ width })}
          onCollapsed={(collapsed) => {
            if (collapsed) setRaised(false);
            updateDrawer({ collapsed });
          }}
          raised={raised}
          onRaised={setRaised}
          onPlace={(item) => {
            // Placing a scrap is an edit, so the collage turns face up for it.
            if (over) turnOver();
            releaseTypingFocus(document.activeElement);
            // Clicked scraps fan out from the middle so each one stays grabbable.
            const shorter = Math.min(frame.width, frame.height);
            addPiece(
              item,
              fanOutPlacement(
                pieces.length,
                frame,
                phone
                  ? {
                      step: shorter * PHONE_FAN_STEP_SHARE,
                      inset: (shorter * PHONE_PLACED_FRAME_SHARE) / 2,
                    }
                  : undefined,
              ),
            );
          }}
          onDragStart={(item, event) => {
            draggingScrapRef.current = item;
            event.dataTransfer.effectAllowed = "copy";
            event.dataTransfer.setData("text/plain", item.id);
          }}
        />
      </ScrapGroundContext.Provider>

      <div className="collage-frame-area">
        <div
          className="collage-frame-area__stage"
          ref={stageRef}
          style={{ padding: STAGE_PADDING, paddingTop: topBand }}
          data-marquee-ground=""
          // Any press here, on a piece, a grip or bare paper, turns from a
          // text field to the collage, so undo reaches the collage.
          onPointerDownCapture={(event) => {
            releaseTypingFocus(
              document.activeElement,
              event.target as HTMLElement,
            );
            onStageTouchDown(event);
          }}
          onPointerMoveCapture={onStageTouchMove}
          onPointerUpCapture={onStageTouchEnd}
          onPointerCancelCapture={onStageTouchEnd}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={endGesture}
          onPointerCancel={() => endGesture()}
          onPointerLeave={() => setHoveredId(null)}
        >
          {/* The sheet holds both sides of the collage in one place and turns
              over about its vertical axis; only the side facing up is live. */}
          <CollageMat
            width={frame.width * scale}
            height={frame.height * scale}
            mat={mat}
            matCaption={matCaption}
            caption={
              over ? (
                <span className="collage-studio__label">
                  {phone
                    ? "turned over · tap front / back to turn back"
                    : "turned over · T or esc to turn back"}
                </span>
              ) : shared && !sharedSheet ? (
                shared.caption ?? (
                  <span className="collage-studio__label">
                    {pieces.length} piece{pieces.length === 1 ? "" : "s"}
                  </span>
                )
              ) : (
                <>
                  <input
                    className="collage-title-input"
                    value={title}
                    placeholder="untitled"
                    onChange={(event) => setTitle(event.target.value)}
                    aria-label="Collage title"
                  />
                  <span className="collage-bar__spacer" />
                  {shared?.caption ?? (
                    <span className="collage-studio__label">
                      {pieces.length} piece{pieces.length === 1 ? "" : "s"} ·
                      made {madeOn(createdAtRef.current)}
                    </span>
                  )}
                </>
              )
            }
          >
          <div
            className={`collage-sheet${over ? " collage-sheet--over" : ""}`}
            data-marquee-ground=""
            style={{
              width: frame.width,
              height: frame.height,
              transform: `scale(${scale})`,
            }}
          >
            <div className="collage-sheet__leaf" data-marquee-ground="">
              <div
                ref={frameRef}
                className={`collage-frame${dropActive ? " collage-frame--drop-target" : ""}`}
                inert={over}
                data-marquee-ground=""
                style={{
                  width: frame.width,
                  height: frame.height,
                  ...paperBackground(
                    paper.color,
                    paper.grain,
                    frame.width,
                    frame.height,
                  ),
                }}
                onContextMenu={(event) => {
                  // The browser's own menu never belongs over the collage.
                  event.preventDefault();
                  if (transform) {
                    cancelTransform();
                    return;
                  }
                  // A running tool owns the space, so the stack menu waits.
                  if (toolActive) return;
                  const at = framePoint(event);
                  const stack = piecesUnder(pieces, at);
                  // Bare frame has nothing to list, so nothing opens.
                  if (stack.length === 0) {
                    setHereMenu(null);
                    return;
                  }
                  setHereMenu({ at, pieceIds: stack.map((piece) => piece.id) });
                }}
                onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "copy";
                  setDropActive(true);
                }}
                onDragLeave={() => setDropActive(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setDropActive(false);
                  const item = draggingScrapRef.current;
                  draggingScrapRef.current = null;
                  releaseTypingFocus(document.activeElement);
                  if (item) addPiece(item, framePoint(event));
                }}
              >
                {/* Only the pieces are cut off at the frame's edge. The selection,
                    its handles and the other overlays may hang past it, so a
                    piece mostly off the frame can still be grabbed and scaled. */}
                <div className="collage-frame__pieces" data-marquee-ground="">
                {ordered.map((piece) => {
                  const source = materialBox(piece);
                  const held = isSelected(selection, piece.id);
                  const hidden = crop?.pieceId === piece.id;
                  const offFrame =
                    piece.x + piece.width < 0 ||
                    piece.y + piece.height < 0 ||
                    piece.x > frame.width ||
                    piece.y > frame.height;
                  return (
                    <div
                      key={piece.id}
                      className={`collage-piece${held ? " collage-piece--selected" : ""}${
                        offFrame ? " collage-piece--off-frame" : ""
                      }`}
                      style={{
                        left: piece.x,
                        top: piece.y,
                        width: piece.width,
                        height: piece.height,
                        zIndex: piece.z + 1,
                        transform: `rotate(${piece.rotation}deg)`,
                        visibility: hidden ? "hidden" : "visible",
                        // A locked piece lets clicks through to what is beneath.
                        pointerEvents: piece.locked ? "none" : undefined,
                      }}
                      onPointerDown={(event) => beginMove(piece, event)}
                      onPointerUp={endGesture}
                    >
                      <div
                        className="collage-piece__source"
                        style={{
                          left: source.x - piece.x,
                          top: source.y - piece.y,
                          width: source.width,
                          height: source.height,
                          transform: pieceMaterialTransform(piece),
                          transformOrigin: "center",
                          pointerEvents: "none",
                        }}
                      >
                        <PieceMaterial
                          piece={piece}
                          onCutoutFailed={onCutoutFailed}
                        />
                      </div>
                    </div>
                  );
                })}
                </div>

                {shared?.overlay}

                {/* With several in hand, each one's own edge is traced lightly
                    so it is clear which pieces the box around them holds. */}
                {multiple &&
                  !transform &&
                  selectedPieces.map((piece) => (
                    <div
                      key={piece.id}
                      className="collage-piece-member"
                      aria-hidden="true"
                      style={{
                        left: piece.x,
                        top: piece.y,
                        width: piece.width,
                        height: piece.height,
                        transform: `rotate(${piece.rotation}deg)`,
                        borderWidth: 1.5 / scale,
                      }}
                    />
                  ))}

                {multiple && selectionBox && !crop && !transform && (
                  <PieceHandles
                    box={
                      gesture.kind === "groupRotate" && !gesture.each
                        ? { ...gesture.bounds, rotation: gesture.turned }
                        : selectionBox
                    }
                    label="selection"
                    scale={scale}
                    inView={inView}
                    knob={phone}
                    onGrip={beginGrip}
                  />
                )}

                {gesture.kind === "move" &&
                  snapGuides.map((guide) => (
                    <div
                      key={`${guide.axis}:${guide.at}`}
                      className="collage-snap-guide"
                      aria-hidden="true"
                      style={
                        guide.axis === "x"
                          ? {
                              left: guide.at - 0.5 / scale,
                              top: guide.from,
                              width: 1 / scale,
                              height: guide.to - guide.from,
                            }
                          : {
                              left: guide.from,
                              top: guide.at - 0.5 / scale,
                              width: guide.to - guide.from,
                              height: 1 / scale,
                            }
                      }
                    />
                  ))}

                {holdMark && !marqueeArea && (
                  <div
                    className="collage-hold-mark"
                    aria-hidden="true"
                    style={{
                      left: holdMark.x,
                      top: holdMark.y,
                      width: HOLD_MARK_SIZE / scale,
                      height: HOLD_MARK_SIZE / scale,
                      borderWidth: 2 / scale,
                    }}
                  />
                )}

                {marqueeArea && (
                  <div
                    className="collage-marquee"
                    aria-hidden="true"
                    style={{
                      left: marqueeArea.x,
                      top: marqueeArea.y,
                      width: marqueeArea.width,
                      height: marqueeArea.height,
                      borderWidth: 1 / scale,
                    }}
                  />
                )}

                {selected && !crop && !transform && (
                  <PieceHandles
                    box={selected}
                    label="piece"
                    scale={scale}
                    inView={inView}
                    knob={phone}
                    onGrip={beginGrip}
                  />
                )}

                {panel === "crop" && crop && cropping && (
                  <>
                    <CropSession
                      piece={cropping}
                      crop={crop.crop}
                      onChange={(next) => setCrop({ ...crop, crop: next })}
                      onCommit={commitCrop}
                      framePoint={framePoint}
                    />
                    <CropControl
                      piece={cropping}
                      crop={crop.crop}
                      scale={scale}
                      frame={frame}
                      onWhole={() => setCrop({ ...crop, crop: { ...FULL_CROP } })}
                      onDone={commitCrop}
                    />
                  </>
                )}

                {/* What a click would take, shown faintly so a piece under a pile
                    can be seen before it is reached for. */}
                {hovered &&
                  !isSelected(selection, hovered.id) &&
                  gesture.kind !== "marquee" &&
                  !(peek.held || sourcesOn) &&
                  !toolActive && (
                  <div
                    className={`collage-piece-hover${
                      hoveredOwner ? " collage-piece-hover--owned" : ""
                    }`}
                    aria-hidden="true"
                    style={{
                      left: hovered.x,
                      top: hovered.y,
                      width: hovered.width,
                      height: hovered.height,
                      transform: `rotate(${hovered.rotation}deg)`,
                      borderWidth: (hoveredOwner ? 2.5 : 1) / scale,
                      ...(hoveredOwner ? { borderColor: hoveredOwner.color } : {}),
                    }}
                  />
                )}

                {/* On a shared collage, whoever added a piece and where it
                    came from show under it as it is pointed at. */}
                {hovered &&
                  hoveredOwner &&
                  gesture.kind === "idle" &&
                  !(peek.held || sourcesOn) &&
                  !toolActive &&
                  (() => {
                    const box = pieceBounds(hovered);
                    return (
                      <div
                        className="collage-peek collage-peek--owner"
                        aria-hidden="true"
                        style={
                          {
                            left: box.x,
                            top: box.y + box.height + 6 / scale,
                            transform: `scale(${1 / scale})`,
                            zIndex: 10_005,
                            "--peek-tint": hoveredOwner.color,
                          } as React.CSSProperties
                        }
                      >
                        <OwnerLine owner={hoveredOwner} />
                        {hovered.scrap.domain && (
                          <span className="collage-peek__where">
                            {hovered.scrap.domain}
                          </span>
                        )}
                      </div>
                    );
                  })()}

                {(peek.held || sourcesOn) && !over && (
                  <ProvenancePeek
                    pieces={ordered}
                    hoveredId={hoveredId}
                    scale={scale}
                    bounds={{ x: 0, y: 0, width: frame.width, height: frame.height }}
                    ownerFor={shared?.pieceOwner}
                  />
                )}

                {panel === "piecesHere" && hereMenu && (
                  <PiecesHereMenu
                    pieces={hereStack}
                    at={hereMenu.at}
                    scale={scale}
                    frame={frame}
                    selectedId={selection.primary}
                    onPick={(pieceId) => {
                      selectPiece(pieceId);
                      setHereMenu(null);
                    }}
                    onLock={(pieceId, locked) => {
                      // A piece locked here also leaves the hand, since the
                      // hand only ever holds pieces free to move.
                      editPiece(pieceId, (piece) => setPieceLocked(piece, locked));
                    }}
                    onClose={() => setHereMenu(null)}
                  />
                )}

                {readout && selectionBox && (
                  <p
                    className="collage-readout"
                    style={{
                      left: selectionBox.x + selectionBox.width / 2,
                      top: selectionBox.y,
                      // The slip stays upright and the same size on screen however
                      // the frame is zoomed or the piece is turned.
                      transform: `translate(-50%, calc(-100% - 12px)) scale(${1 / scale})`,
                    }}
                  >
                    {readout}
                  </p>
                )}

                {panel === "cutout" && selected?.cutout && (
                  <CutoutControl
                    piece={selected}
                    tolerance={selected.cutout.tolerance}
                    inverted={cutoutKeeps(selected.cutout) === "background"}
                    scale={scale}
                    frame={frame}
                    onTolerance={tuneCutout}
                    onInvert={invertCutout}
                    onKeepBackground={keepBackground}
                    onDone={confirmCutout}
                  />
                )}

                {/* The tools for whatever is in hand ride with the piece, and
                    stand aside while a gesture, a tool, or a peek is running. */}
                {panel === "pieceActions" && selectionBox && (
                  <PieceActions
                    box={selectionBox}
                    piece={selected}
                    canCutOut={selected?.scrap.kind === "image"}
                    scale={scale}
                    frame={frame}
                    onOrder={restackSelection}
                    onFlip={flipSelection}
                    onCrop={enterCrop}
                    onCutOut={beginCutout}
                    onLock={lockSelection}
                    onDuplicate={() => duplicatePieces(selectedPieces)}
                    onRemove={removeSelected}
                    lockHint={phone ? "hold the spot to unlock" : undefined}
                    extraBelow={
                      phone ? ROTATE_KNOB_REACH + ROTATE_KNOB_SIZE / 2 : 0
                    }
                  />
                )}

                <div className="collage-frame__edge" data-marquee-ground="" />
              </div>

              <CollageBackFace
                frame={frame}
                paper={paper}
                content={backContent}
                look={backLook}
                front={bleed}
                showing={over}
                onProblem={onBackProblem}
                onTitle={setTitle}
              />
            </div>
          </div>
          </CollageMat>

          <StudioTools
            canUndo={!over && (canUndo(history) || cropPending)}
            canRedo={!over && canRedo(history)}
            onUndo={() => stepHistory("undo")}
            onRedo={() => stepHistory("redo")}
            onBack={shared ? undefined : leave}
          />

          <StudioViews
            turnedOver={over}
            sourcesOn={sourcesOn}
            canShowSources={!over && pieces.length > 0}
            onTurnOver={turnOver}
            onSources={() => setSourcesOn((value) => !value)}
            backShows={backShows}
            onBackShows={setBackShows}
          />

          {showKeys && <KeysPopover onClose={() => setShowKeys(false)} />}

          {/* While the sheet is up the miniature only shows what is being
              added; a tap on it lowers the sheet to work on the collage. */}
          {sheet && (
            <button
              type="button"
              className="collage-sheet-peek"
              onClick={() => setRaised(false)}
            >
              <span className="collage-sheet-peek__label">
                {pieces.length} piece{pieces.length === 1 ? "" : "s"} · tap to
                arrange
              </span>
            </button>
          )}
        </div>

        {import.meta.env.DEV && over && (
          <BackLookTuner look={backLook} onLook={setBackLook} />
        )}

        <div className="collage-bar">
          {sharedSheet ? (
            <FormatControl
              sizes={sharedSheet.sizes}
              format={sharedSheet.size}
              paper={paper}
              zoom={scale}
              pieceCount={pieces.length}
              forEveryone
              onFormat={sharedSheet.onSize}
              onPaper={changePaper}
            />
          ) : shared ? null : (
            <FormatControl
              sizes={FORMAT_SIZES}
              format={format}
              paper={paper}
              zoom={scale}
              pieceCount={pieces.length}
              onFormat={setFormat}
              onPaper={changePaper}
            />
          )}
          {shared?.toolbar}
          <span className="collage-bar__spacer" />
          {standing.text && !shared && (
            <p
              className={`collage-standing${
                standing.problem ? " collage-standing--problem" : ""
              }`}
              role="status"
            >
              {standing.text}
            </p>
          )}
          <SoundButton on={soundOn} onToggle={toggleSound} />
          <KeysButton
            open={showKeys}
            onToggle={() => setShowKeys((value) => !value)}
          />
          {/* Share and export stay side by side when the bar wraps. */}
          <span className="collage-bar__send">
            {
              // A collage made together is not stored here, so it cannot keep
              // the token that takes its link down.
              canPublish && !shared && (
                <ShareButton
                  share={publication}
                  canShare={
                    pieces.length > 0 && !exporting && videoProgress === null
                  }
                  record={() => draftRef.current.record}
                  workerUrl={WORKER_URL}
                  materialFor={publishPieceMaterial}
                  coverFor={publishCollageCover}
                  signer={signer}
                  changedAt={changedAt}
                  isReplaced={() => replacedRef.current}
                  onShared={(next) => {
                    if (!mountedRef.current) {
                      noteLateLink(next);
                      return;
                    }
                    setNotice(null);
                    setPublication(next);
                  }}
                  onUnshared={() => {
                    if (!mountedRef.current) {
                      noteLateLink(undefined);
                      return;
                    }
                    unsharedIdRef.current = publication?.id ?? null;
                    setNotice(null);
                    setPublication(undefined);
                  }}
                  onProblem={(text) => setNotice({ tone: "problem", text })}
                />
              )
            }
            <ExportMenu
              hasPieces={pieces.length > 0}
              running={
                exporting
                  ? "exporting…"
                  : videoProgress !== null
                  ? // No wider than "export ▾" in the monospace face, so the bar
                    // does not reflow while the video encodes.
                    `mp4 · ${Math.round(videoProgress * 100)}%`
                  : null
              }
              onPicture={() => void download()}
              onFlip={
                typeof VideoEncoder === "undefined"
                  ? undefined
                  : () => void downloadFlip()
              }
              video={animates ? videoSupport : undefined}
              onVideo={() => void downloadVideo()}
              onFile={() => void downloadCollageFile()}
            />
          </span>
          {confirmingLeave ? (
            <>
              <button
                type="button"
                className="collage-action collage-action--danger"
                onClick={onLeave}
              >
                leave without saving
              </button>
              <button
                type="button"
                className="collage-action"
                onClick={() => setConfirmingLeave(false)}
              >
                stay
              </button>
            </>
          ) : null}
        </div>

        {readyFiles && readyFiles.length > 0 && (
          <ExportReady
            files={readyFiles}
            onClose={() => setReadyFiles(null)}
            onProblem={(text) => setNotice({ tone: "problem", text })}
          />
        )}

        {notice && (
          <p
            className={`collage-notice${notice.tone === "quiet" ? " collage-notice--quiet" : ""}`}
            role="status"
          >
            {notice.text}
          </p>
        )}
      </div>
    </div>
  );
}

function PieceHandles({
  box,
  label,
  scale,
  inView,
  knob = false,
  onGrip,
}: {
  /** The box the handles sit on: one piece, or the box around several. */
  box: PlacedBox;
  /** What the handles act on, for their accessible names. */
  label: "piece" | "selection";
  /** The frame's zoom, so the outline and grips keep one size on screen. */
  scale: number;
  /** The part of the stage in view, in frame units, once it is measured. */
  inView: Bounds | null;
  /** Draws a knob under the selection that turns it, for a finger. */
  knob?: boolean;
  onGrip: (zone: HandleZone, event: React.PointerEvent) => void;
}) {
  const zones = handleZones(box, scale, inView);
  const center = boxCenter(box);
  const radians = (box.rotation * Math.PI) / 180;
  const knobAt = rotatePoint(
    { x: center.x, y: box.y + box.height + ROTATE_KNOB_REACH / scale },
    center,
    radians,
  );
  const stemFrom = rotatePoint(
    { x: center.x, y: box.y + box.height },
    center,
    radians,
  );
  return (
    <>
      <div
        style={{
          position: "absolute",
          left: box.x,
          top: box.y,
          width: box.width,
          height: box.height,
          transform: `rotate(${box.rotation}deg)`,
          transformOrigin: "center",
          zIndex: 10_000,
          pointerEvents: "none",
        }}
      >
        {/* Drawn above every piece, so a selection buried in a pile still
            shows its whole edge. */}
        <div
          className="collage-selection-edge"
          aria-hidden="true"
          style={{ "--collage-zoom": scale } as React.CSSProperties}
        />
      </div>
      {/* The grips sit in frame space at a fixed size on screen: the edges
          and the squares just past the corners carry no mark of their own,
          only a cursor that says what a drag there does. */}
      {zones.map((zone) => {
        if (zone.kind === "corner") {
          return (
            <button
              key={`corner-${zone.corner}`}
              type="button"
              aria-label={`Resize ${label} from ${zone.corner.replace("-", " ")}`}
              data-grip={`corner-${zone.corner}`}
              className={`collage-handle${zone.pinned ? " collage-handle--pinned" : ""}`}
              style={{
                left: zone.center.x,
                top: zone.center.y,
                zIndex: 10_003,
                cursor: zone.cursor,
                transform: `scale(${1 / scale}) rotate(${zone.rotation}deg)`,
              }}
              onPointerDown={(event) => onGrip(zone, event)}
            />
          );
        }
        const key =
          zone.kind === "edge" ? `edge-${zone.edge}` : `rotate-${zone.corner}`;
        return (
          <div
            key={key}
            data-grip={key}
            aria-hidden="true"
            className="collage-grip"
            style={{
              left: zone.center.x,
              top: zone.center.y,
              width: zone.width,
              height: zone.height,
              zIndex: zone.kind === "edge" ? 10_002 : 10_001,
              cursor: zone.cursor,
              transform: `translate(-50%, -50%) scale(${1 / scale}) rotate(${zone.rotation}deg)`,
            }}
            onPointerDown={(event) => onGrip(zone, event)}
          />
        );
      })}
      {knob && (
        <>
          <div
            aria-hidden="true"
            className="collage-rotate-stem"
            style={{
              left: stemFrom.x,
              top: stemFrom.y,
              height: ROTATE_KNOB_REACH,
              transform: `scale(${1 / scale}) rotate(${box.rotation}deg)`,
            }}
          />
          <button
            type="button"
            aria-label={`Turn ${label}`}
            data-grip="rotate-knob"
            className="collage-rotate-knob"
            style={{
              left: knobAt.x,
              top: knobAt.y,
              transform: `translate(-50%, -50%) scale(${1 / scale})`,
            }}
            onPointerDown={(event) =>
              onGrip(
                {
                  kind: "rotate",
                  corner: "bottom-right",
                  center: knobAt,
                  width: 0,
                  height: 0,
                  rotation: box.rotation,
                  cursor: "grab",
                },
                event,
              )
            }
          >
            <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
              <path
                d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v2.4h-2.4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        </>
      )}
    </>
  );
}
