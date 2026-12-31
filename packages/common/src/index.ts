// ABOUTME: Shared types, interfaces, and capability initializers for the playhtml library.
// ABOUTME: Exports element capabilities, event handler types, and built-in tag definitions.
import { canMirrorInitializer, type ElementState } from "./canMirror";
export { observeElementChanges, type ElementState } from "./canMirror";

export type ModifierKey = "ctrlKey" | "altKey" | "shiftKey" | "metaKey";
export * from "./presence-protocol";
export * from "./protocol";
export * from "./protocol/engine";
export * from "./protocol/packed";
export * from "./protocol/record";
export * from "./protocol/randomId";
export * from "./protocol/wire";

// TODO: should be able to have set of allowable elements
// TODO: should be able to accept arbitrary input? (like max/min)
// TODO: should be able to add permission conditions?
// TODO: add new method for preventing updates while someone else is moving it?
/**
 * The value a `view` function returns. This is a lit-html `TemplateResult`
 * (from the `html` tagged template), but we type it as `unknown` here so the
 * shared types package stays free of a lit-html dependency — the `playhtml`
 * runtime is what imports lit-html's `render` and patches it into the element.
 */
export type ViewTemplate = unknown;

/**
 * A person: who they are (`pid`, `name`, `color`, `isMe`) plus what they're
 * doing right now in this place (`presence`). On the page, `presence` holds
 * page presence keys (and `cursor`, set by playhtml); on an element, it is
 * that element's presence value.
 */
export interface Person<P = PagePresence> extends User {
  presence: P;
}

/**
 * @deprecated Element `everyone` entries are `Person`s. The `user` and `live`
 * fields still work on them as hidden aliases.
 */
export interface ElementUser<V = any> {
  user: User;
  live: V;
}

/** An element's person entry: a `Person` that also answers the old `{ user, live }` shape. */
export type ElementPerson<V = any> = Person<V> & {
  /** @deprecated Read `pid`, `name`, `color`, `isMe` on the person directly. */
  readonly user: User;
  /** @deprecated Use `presence`. */
  readonly live: V;
};

/**
 * Sets your presence on an element: pass the whole value, or a function that
 * edits a copy of your current value (like `setData`).
 */
export type ElementPresenceSetter<V> = (next: V | ((draft: V) => V | void)) => void;

export interface ElementInitializer<T = any, U = any, V = any> {
  defaultData?: T | ((element: HTMLElement) => T);
  defaultLocalData?: U | ((element: HTMLElement) => U);
  /**
   * Your starting presence on this element: per-person state everyone can
   * see, which disappears when you leave. Read it back as `me.presence`.
   */
  defaultPresence?: V | ((element: HTMLElement) => V);
  /** @deprecated Use `defaultPresence`. */
  live?: V | ((element: HTMLElement) => V);
  /** @deprecated Use `defaultPresence`. */
  myDefaultAwareness?: V | ((element: HTMLElement) => V);
  /**
   * Imperative update path. Receives the current state and mutates the DOM.
   * Runs when shared data or anyone's presence on the element changes.
   */
  update?: (data: ElementEventHandlerData<T, U, V>) => void;
  /**
   * @deprecated Use `update`.
   */
  updateElement?: (data: ElementEventHandlerData<T, U, V>) => void;
  /**
   * Declarative render path: a pure function from state to a lit-html
   * template. playhtml patches the returned template into the element whenever
   * data, localData, or awareness changes (and on explicit `requestUpdate()`).
   *
   * Must be pure — do NOT call `setData`/`setLocalData` synchronously during
   * render (it loops, and is a dev-mode error). Drive writes from `@event`
   * handlers in the template instead. Mutually exclusive with `updateElement`,
   * `onClick`, and `onDrag` (use `@click` etc. in the template).
   *
   * @experimental New and subject to change in a future minor release.
   */
  view?: (data: ElementEventHandlerData<T, U, V>) => ViewTemplate;
  /**
   * @deprecated Use `update`, which also runs when presence changes.
   */
  updateElementAwareness?: (
    data: ElementAwarenessEventHandlerData<T, U, V>,
  ) => void;

  // Event handlers
  // Abstracts to handle clicking and dragging the element to handle both mouse and touch events.
  // Takes inspiration from https://github.com/react-grid-layout/react-draggable
  onDrag?: (
    e: MouseEvent | TouchEvent,
    eventData: ElementEventHandlerData<T, U, V>,
  ) => void;
  onClick?: (
    e: MouseEvent,
    eventData: ElementEventHandlerData<T, U, V>,
  ) => void;
  onDragStart?: (
    e: MouseEvent | TouchEvent,
    eventData: ElementEventHandlerData<T, U, V>,
  ) => void;
  // Used to set up any additional event handlers. May return a cleanup
  // function (to cancel rAF loops, timers, listeners) that runs when the
  // element is removed/unregistered.
  onMount?: (eventData: ElementSetupData<T, U, V>) => void | (() => void);

  // Advanced settings
  resetShortcut?: ModifierKey;
  isValidElementForTag?: (element: HTMLElement) => boolean;
}

export interface ElementData<T = any, U = any, V = any>
  extends ElementInitializer<T, U, V> {
  data?: T;
  localData?: U;
  awareness?: V[];
  element: HTMLElement;
  onChange: (data: T) => void;
  onAwarenessChange: (data: V) => void;
  // Gets the current set of awareness data for the element.
  triggerAwarenessUpdate: () => void;
  // When true, the handler emits dev-only warnings (e.g. writing during a
  // view render, or returning a value from a setData mutator).
  devMode?: boolean;
}

export interface ElementEventHandlerData<T = any, U = any, V = any> {
  data: T;
  localData: U;
  /**
   * Everyone with presence on this element (including you), in join order.
   * Each person's `presence` is their value for this element.
   */
  everyone: ElementPerson<V>[];
  /** You, with your presence on this element in `me.presence`. */
  me: Person<V>;
  /** @deprecated Use `me.presence`. */
  live: V | undefined;
  /** @deprecated Use `everyone`. */
  users: ElementPerson<V>[];
  /** @deprecated Use `everyone.map((person) => person.presence)`. */
  awareness: V[];
  /** @deprecated Use `everyone`. */
  awarenessByStableId: Map<string, V>;
  /** @deprecated Use `me.presence`. */
  myAwareness?: V;
  element: HTMLElement;
  /**
   * Updates the element's shared data.
   *
   * Two forms:
   * - Mutator form: setData((draft) => { ... })
   *   When the runtime uses SyncedStore/Yjs, draft is a live CRDT proxy.
   *   Mutate nested arrays/objects for merge-friendly collaborative edits.
   *   Concurrent updates will be merged across clients. Example:
   *     setData(d => { d.list.push(item); })
   *
   * - Value form: setData(value)
   *   Replaces the entire data snapshot. Use for canonical replacement
   *   scenarios (e.g., mirroring DOM state).
   *   Example: setData({ on: true })
   */
  setData: (data: T | ((draft: T) => void)) => void;
  // TODO: should probably rename to "setTemporaryData" and use setLocalData to set indexeddb data
  setLocalData: (data: U | ((draft: U) => void)) => void;
  /**
   * Sets your presence on this element. Pass the whole value, or a function
   * that edits a copy of your current value: `setMyPresence((p) => { p.x = 1 })`.
   */
  setMyPresence: ElementPresenceSetter<V>;
  /** @deprecated Use `setMyPresence`. */
  setLive: (data: V) => void;
  /** @deprecated Use `setMyPresence`. */
  setMyAwareness: (data: V) => void;
  /**
   * Re-runs the element's `view` and patches the result into the DOM, even
   * when no state has changed. Use for views that render from state *plus* an
   * external source — the wall clock (timers, "5 minutes ago" labels),
   * animation frames, etc. No-op for elements without a `view`.
   */
  requestUpdate: () => void;
}

export interface ElementAwarenessEventHandlerData<T = any, U = any, V = any>
  extends ElementEventHandlerData<T, U, V> {}

export interface ElementSetupData<T = any, U = any, V = any> {
  getData: () => T;
  getLocalData: () => U;
  /** Everyone with presence on this element right now (see `everyone`). */
  getEveryone: () => ElementPerson<V>[];
  /** You, with your current presence on this element. */
  getMe: () => Person<V>;
  /** @deprecated Use `getMe().presence`. */
  getLive: () => V | undefined;
  /** @deprecated Use `getEveryone`. */
  getUsers: () => ElementPerson<V>[];
  /** @deprecated Use `getEveryone`. */
  getAwareness: () => V[];
  getElement: () => HTMLElement;
  setData: (data: T | ((draft: T) => void)) => void;
  setLocalData: (data: U | ((draft: U) => void)) => void;
  setMyPresence: ElementPresenceSetter<V>;
  /** @deprecated Use `setMyPresence`. */
  setLive: (data: V) => void;
  /** @deprecated Use `setMyPresence`. */
  setMyAwareness: (data: V) => void;
  /**
   * Re-runs the element's `view` and patches the result into the DOM. See
   * `ElementEventHandlerData.requestUpdate`. Available in `onMount` so a
   * `requestAnimationFrame` loop can drive clock-based views.
   */
  requestUpdate: () => void;
}

interface EventData<T = any> {
  eventPayload: T;
}

export type EventMessage<T = any> = Pick<PlayEvent<T>, "type"> &
  Partial<EventData<T>>;

export interface PlayEvent<T = any> {
  type: string;
  /** Receives the `eventPayload` passed to `dispatchPlayEvent`. */
  onEvent: (eventPayload: T) => void;
}

export interface RegisteredPlayEvent<T = any> extends PlayEvent<T> {
  id: string;
}

/**
 * Rounds a number to one decimal place. Used for can-move x/y so synced
 * state stays compact over the wire (avoids long floats like 267.332275390625).
 * `+ 0` normalizes -0 to 0 so equal positions compare strictly equal.
 */
function roundToFirstDecimal(n: number): number {
  return Math.round(n * 10) / 10 + 0;
}

/**
 * Resolves an attribute value that names another element to that element.
 * Accepts a bare id (`arena`), an id with leading `#` (`#arena`), or any CSS
 * selector (`.container`): an id lookup is tried first, then a selector match.
 */
function resolveElementRef(raw: string | null | undefined): HTMLElement | null {
  const value = raw?.trim();
  if (!value) return null;
  const forId = value.startsWith("#") ? value.slice(1) : value;
  return (
    document.getElementById(forId) ??
    (document.querySelector(value) as HTMLElement | null)
  );
}

function getMoveBoundsRoot(element: HTMLElement): HTMLElement | null {
  return resolveElementRef(element.getAttribute(CanMoveBounds));
}

/**
 * Fraction of the element that must stay inside the bounds container.
 * Clamped to [0, 1]. Default 1 = the whole element remains inside.
 */
const DEFAULT_MIN_VISIBLE_FRACTION = 1;

/**
 * Absolute pixel floor on the keep-visible slice. This handles the case
 * where an image has transparent padding around its paint — a fraction of
 * the layout bbox might clip into the invisible border, leaving nothing
 * visible to grab. 60px is roughly a comfortable minimum hit target.
 */
const DEFAULT_MIN_VISIBLE_PX = 60;

function getMinVisibleFraction(element: HTMLElement): number {
  const raw = element.getAttribute(CanMoveBoundsMinVisible);
  if (raw == null) return DEFAULT_MIN_VISIBLE_FRACTION;
  const n = parseFloat(raw);
  if (!Number.isFinite(n)) return DEFAULT_MIN_VISIBLE_FRACTION;
  return Math.max(0, Math.min(1, n));
}

function getMinVisiblePx(element: HTMLElement): number {
  const raw = element.getAttribute(CanMoveBoundsMinVisiblePx);
  if (raw == null) return DEFAULT_MIN_VISIBLE_PX;
  const n = parseFloat(raw);
  if (!Number.isFinite(n) || n < 0) return DEFAULT_MIN_VISIBLE_PX;
  return n;
}

/** Keep-visible slice on a given axis: max(fraction × size, pxFloor), capped at size. */
function keepVisibleSlice(
  size: number,
  fraction: number,
  pxFloor: number,
): number {
  return Math.min(size, Math.max(size * fraction, pxFloor));
}

function getMoveBoundsBasePosition(
  element: HTMLElement,
  boundsRoot: HTMLElement,
  data: MoveData,
): { x: number; y: number } {
  const elementRect = element.getBoundingClientRect();
  const boundsRect = boundsRoot.getBoundingClientRect();
  return {
    x: elementRect.left - boundsRect.left - boundsRoot.clientLeft - data.x,
    y: elementRect.top - boundsRect.top - boundsRoot.clientTop - data.y,
  };
}

function getMoveBoundsClamp(
  element: HTMLElement,
  boundsRoot: HTMLElement,
  currentData: MoveData,
  nextData: MoveData,
  basePosition = getMoveBoundsBasePosition(element, boundsRoot, currentData),
): MoveData {
  const minVisible = getMinVisibleFraction(element);
  const minVisiblePx = getMinVisiblePx(element);
  const w = element.offsetWidth;
  const h = element.offsetHeight;
  const keepX = keepVisibleSlice(w, minVisible, minVisiblePx);
  const keepY = keepVisibleSlice(h, minVisible, minVisiblePx);
  const minX = keepX - w - basePosition.x;
  const maxX = boundsRoot.clientWidth - keepX - basePosition.x;
  const minY = keepY - h - basePosition.y;
  const maxY = boundsRoot.clientHeight - keepY - basePosition.y;
  return {
    x: maxX < minX ? 0 : Math.min(maxX, Math.max(minX, nextData.x)),
    y: maxY < minY ? 0 : Math.min(maxY, Math.max(minY, nextData.y)),
  };
}

function roundMoveData(data: MoveData): MoveData {
  return {
    x: roundToFirstDecimal(data.x),
    y: roundToFirstDecimal(data.y),
  };
}

/**
 * Custom Capabilities data types
 */
export type MoveData = {
  x: number;
  y: number;
};
export type SpinData = {
  rotation: number;
};
/**
 * Optional container for clones: an element id (with or without leading `#`)
 * or any CSS selector. Defaults to inserting clones after the template.
 */
export const CanDuplicateTo = "can-duplicate-to";
/**
 * Optional id (`my-arena`, `#my-arena`) or selector (`.arena`) of a container;
 * `can-move` clamps the element's position inside it while dragging. Initial
 * layout and persisted positions are not rewritten during setup. The cursor
 * itself is unconstrained — only the dragged element stops at the bounds.
 */
export const CanMoveBounds = "can-move-bounds";
/**
 * Fraction (0–1) of the element that must remain inside `can-move-bounds`.
 * Defaults to 1 (the whole element stays inside on every edge). Lower values
 * allow explicit partial overhang; use 0 to let the element slip fully out of
 * view when the pixel floor is also 0.
 */
export const CanMoveBoundsMinVisible = "can-move-bounds-min-visible";
/**
 * Absolute pixel floor on the keep-visible slice. Defaults to 60px and applies
 * when `can-move-bounds-min-visible` allows partial overhang. The effective
 * slice is `max(minVisible × size, minVisiblePx)`, capped at the element size.
 */
export const CanMoveBoundsMinVisiblePx = "can-move-bounds-min-visible-px";

// Supported Tags
export enum TagType {
  "CanPlay" = "can-play",
  "CanMove" = "can-move",
  "CanSpin" = "can-spin",
  "CanGrow" = "can-grow",
  "CanToggle" = "can-toggle",
  "CanDuplicate" = "can-duplicate",
  "CanHover" = "can-hover",
  "CanMirror" = "can-mirror",
  // "CanResize" = "can-resize",
  // "CanRearrange" = "can-rearrange",
  // "CanDrag" = "can-drag",
  // "CanDraw" = "can-draw",
  // "CanBounce" = "can-bounce",
  // "CanDrive" = "can-drive",
  // "CanHighlight" = "can-highlight",
  // "CanStamp" = "can-stamp",
  // canZoom
  // canScroll

  // "CanFall" = "can-fall", See https://mrdoob.com/projects/chromeexperiments/google-space/
  // "CanAge" = "can-age",
  // "CanFingerprint" = "can-fingerprint",
  // "CanTake" = "can-take",
  // "CanPlace" = "can-place",
  // "CanBreak" = "can-break",
  // "CanUse" = "can-use",
  // A BUNCH FROM Copilot completions
  // "CanOpen" = "can-open",
  // "CanClose" = "can-close",
  // "CanChat" = "can-chat",
  // "CanRead" = "can-read",
  // "CanWrite" = "can-write",
  // "CanEat" = "can-eat",
  // "CanDrink" = "can-drink",
  // "CanWear" = "can-wear",
  // "CanWield" = "can-wield",
  // "CanTalk" = "can-talk",
  // "CanListen" = "can-listen",
  // "CanLook" = "can-look",
  // "CanSmell" = "can-smell",
  // "CanTaste" = "can-taste",
  // "CanFeel" = "can-feel",
  // "CanThink" = "can-think",
  // "CanSleep" = "can-sleep",
  // "CanWake" = "can-wake",
  // "CanBreathe" = "can-breathe",
}

export function getIdForElement(ele: HTMLElement): string | undefined {
  const dataSource = ele.getAttribute("data-source");
  if (dataSource) {
    // A malformed value means no usable id, so callers skip this one element
    // instead of failing setup for the rest of the page.
    try {
      return getSharedElementId(ele);
    } catch {
      return undefined;
    }
  }

  return ele.id;
}

export function getSharedElementId(el: HTMLElement): string | undefined {
  const dataSource = el.getAttribute("data-source");
  if (!dataSource) {
    throw new Error("Element has no data-source attribute");
  }

  const [domainAndPath, elementId] = dataSource.split("#");
  if (!domainAndPath || !elementId) {
    throw new Error("Invalid data-source attribute");
  }

  return elementId;
}

// Re-export helpers from split files
export * from "./objectUtils";
export * from "./sharedElements";

// Export cursor types
export * from "./cursor-types";
import type { Cursor, CursorZonePosition, PlayerIdentity, User } from "./cursor-types";

export type PageDataSetter<T> = [T] extends [object]
  ? T | ((draft: T) => void)
  : T | ((value: T) => T);

export interface PageDataChannel<T> {
  getData(): T;
  setData(data: PageDataSetter<T>): void;
  onUpdate(callback: (data: T) => void): () => void;
  destroy(): void;
}

/** @deprecated Use `playhtml.people.everyone` (a list of `Person`). */
export type PresenceView<T extends Record<string, unknown> = Record<string, unknown>> = {
  /** Who this presence belongs to. */
  user?: User;
  /** @deprecated Use `user` (`user.pid`, `user.name`, `user.color`). */
  playerIdentity?: PlayerIdentity;
  cursor: Cursor | null;
  isMe: boolean;
} & T;

/**
 * Where someone's cursor is, as `person.presence.cursor` on the page. Set by
 * playhtml when cursors are on; you can't set it yourself.
 */
export type PersonCursor = Cursor & {
  /** The cursor zone the pointer is in, if any. */
  zone?: CursorZonePosition | null;
  /** The page this cursor is on. */
  page?: string;
};

/**
 * A person's presence on the page or in a presence room: one object per
 * person, with any keys you set (`status`, `typing`, ...). On the page,
 * `cursor` is set by playhtml when cursors are on.
 */
export type PagePresence = Record<string, unknown> & {
  cursor?: PersonCursor;
};

/** You, as `people.me`: a `Person` whose `name` and `color` you can set. */
export interface Me extends Person<PagePresence> {
  readonly pid: string;
  /** Your name. Setting it saves it and shows it to everyone. */
  name: string | undefined;
  /** Your color. Setting it saves it and shows it to everyone. */
  color: string;
  readonly isMe: true;
  /** Your current presence here (read-only; write with `setMyPresence`). */
  readonly presence: PagePresence;
}

/** What `people.onChange` watches: one presence key, or a list of keys. */
export type PresenceKeys = string | readonly string[];

/**
 * The people on the page (`playhtml.people`) or in a presence room
 * (`room.people`): who's here, who you are, and what everyone is doing.
 */
export interface People {
  /** Everyone here (including you), in join order. */
  readonly everyone: Person[];
  /** You. Set `me.name` or `me.color` to change how others see you. */
  readonly me: Me;
  /** Same as `everyone`. */
  getAll(): Person[];
  /**
   * Sets one key of your presence. `null` removes it. Meant for state
   * changes, not per-frame streams: writes are rate limited.
   */
  setMyPresence(key: string, value: unknown): void;
  /**
   * Calls back with `everyone` now and whenever someone joins, leaves,
   * changes name or color, or changes their presence. Cursor moves are
   * skipped unless you watch `"cursor"`.
   */
  onChange(callback: (everyone: Person[]) => void): () => void;
  /**
   * Watches only some presence keys (plus joins, leaves, and name or color
   * changes). Pass `"cursor"` to get cursor moves.
   */
  onChange(keys: PresenceKeys, callback: (everyone: Person[]) => void): () => void;
}

/** @deprecated Use `playhtml.people`. */
export interface PresenceAPI {
  setMyPresence(channel: string, data: unknown): void;
  getPresences(): Map<string, PresenceView>;
  onPresenceChange(
    channel: string,
    callback: (presences: Map<string, PresenceView>) => void,
  ): () => void;
  /** @deprecated Use `playhtml.people.me`. */
  getMyIdentity(): PlayerIdentity;
}

export interface PresenceRoom {
  /** The people in this room: the same API as `playhtml.people`, scoped to the room. */
  people: People;
  /** @deprecated Use `room.people`. */
  presence: PresenceAPI;
  destroy: () => void;
}

const growCursor: string = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'  width='44' height='53' viewport='0 0 100 100' style='fill:black;font-size:26px;'><text y='40%'>🚿</text></svg>")
      16 0,
    auto`;
const cutCursor: string = `url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'  width='40' height='48' viewport='0 0 100 100' style='fill:black;font-size:24px;'><text y='50%'>✂️</text></svg>") 16 0,auto`;
function canGrowCursorHandler(
  e: MouseEvent | KeyboardEvent,
  { getData, getElement, getLocalData, setLocalData }: ElementSetupData,
) {
  const data = getData();
  const localData = getLocalData();
  const element = getElement();

  localData.isHovering = true;
  if (e.altKey) {
    if (data.scale <= 0.5) {
      element.style.cursor = "not-allowed";
      return;
    }
    element.style.cursor = cutCursor;
  } else {
    if (data.scale >= localData.maxScale) {
      element.style.cursor = "not-allowed";
      return;
    }
    element.style.cursor = growCursor;
  }

  setLocalData(localData);
}

function getClientCoordinates(e: MouseEvent | TouchEvent): {
  clientX: number;
  clientY: number;
} {
  if ("touches" in e) {
    // targetTouches leaves out fingers that are resting elsewhere on the page.
    const { clientX, clientY } = e.targetTouches?.[0] ?? e.touches[0];
    return { clientX, clientY };
  }
  return { clientX: e.clientX, clientY: e.clientY };
}

type MoveLocalData = {
  startMouseX: number;
  startMouseY: number;
  dragX?: number;
  dragY?: number;
  boundsBaseX?: number;
  boundsBaseY?: number;
};
type SpinLocalData = { startMouseX: number };
type GrowLocalData = { maxScale: number; isHovering: boolean };

// Strongly-typed mapping of built-in tags to their initializer signatures
export type DefaultTagInitializers = {
  [TagType.CanMove]: ElementInitializer<MoveData, MoveLocalData>;
  [TagType.CanSpin]: ElementInitializer<SpinData, SpinLocalData>;
  [TagType.CanToggle]: ElementInitializer<{ on: boolean } | boolean>;
  [TagType.CanGrow]: ElementInitializer<{ scale: number }, GrowLocalData>;
  [TagType.CanDuplicate]: ElementInitializer<string[], string[]>;
  [TagType.CanHover]: ElementInitializer<
    Record<string, never>,
    undefined,
    { hover: boolean }
  >;
  [TagType.CanMirror]: ElementInitializer<ElementState>;
};

export const TagTypeToElement: DefaultTagInitializers = {
  [TagType.CanMove]: {
    defaultData: { x: 0, y: 0 },
    defaultLocalData: { startMouseX: 0, startMouseY: 0 },
    updateElement: ({ element, data }) => {
      element.style.transform = `translate(${data.x}px, ${data.y}px)`;
    },
    onDragStart: (
      e: MouseEvent | TouchEvent,
      { data, element, setLocalData },
    ) => {
      const { clientX, clientY } = getClientCoordinates(e);
      const boundsRoot = getMoveBoundsRoot(element);
      const boundsBasePosition = boundsRoot
        ? getMoveBoundsBasePosition(element, boundsRoot, data)
        : undefined;
      setLocalData({
        startMouseX: clientX,
        startMouseY: clientY,
        dragX: data.x,
        dragY: data.y,
        boundsBaseX: boundsBasePosition?.x,
        boundsBaseY: boundsBasePosition?.y,
      });
    },
    onDrag: (
      e: MouseEvent | TouchEvent,
      { data, localData, setData, setLocalData, element },
    ) => {
      const { clientX, clientY } = getClientCoordinates(e);
      const newX = data.x + clientX - localData.startMouseX;
      const newY = data.y + clientY - localData.startMouseY;

      const boundsRoot = getMoveBoundsRoot(element);
      if (boundsRoot) {
        const dragData = {
          x: localData.dragX ?? data.x,
          y: localData.dragY ?? data.y,
        };
        const dragX = dragData.x + clientX - localData.startMouseX;
        const dragY = dragData.y + clientY - localData.startMouseY;
        const boundsBasePosition =
          localData.boundsBaseX !== undefined &&
          localData.boundsBaseY !== undefined
            ? { x: localData.boundsBaseX, y: localData.boundsBaseY }
            : getMoveBoundsBasePosition(element, boundsRoot, dragData);
        // The cursor itself is not clamped; only the element's persisted
        // translate is. Lower min-visible values can opt into partial
        // overhang while keeping a visible slice inside the bounds.
        const clampedData = getMoveBoundsClamp(
          element,
          boundsRoot,
          dragData,
          {
            x: dragX,
            y: dragY,
          },
          boundsBasePosition,
        );
        const roundedData = roundMoveData(clampedData);
        setData(roundedData);
        // Only advance the cursor anchor by the portion of the delta that
        // actually translated the element. If the clamp ate some of the
        // delta (cursor went past the bound), hold that "debt" in the
        // anchor so the user has to drag the cursor all the way back
        // before the element starts moving again. Without this, a fast
        // drag past one edge lets the return drag fling the element to
        // the opposite edge (apparent dt vs. clamped dt mismatch).
        const usedDx = clampedData.x - dragData.x;
        const usedDy = clampedData.y - dragData.y;
        setLocalData({
          startMouseX: localData.startMouseX + usedDx,
          startMouseY: localData.startMouseY + usedDy,
          dragX: roundedData.x,
          dragY: roundedData.y,
          boundsBaseX: boundsBasePosition.x,
          boundsBaseY: boundsBasePosition.y,
        });
        return;
      }

      // Each axis stops at the viewport edge on its own, so an element that
      // hangs below the fold can still be dragged sideways.
      const { top, left, bottom, right } = element.getBoundingClientRect();
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
      const viewportHeight =
        window.visualViewport?.height ?? window.innerHeight;
      const blockedX =
        (right > viewportWidth && clientX > localData.startMouseX) ||
        (left < 0 && clientX < localData.startMouseX);
      const blockedY =
        (bottom > viewportHeight && clientY > localData.startMouseY) ||
        (top < 0 && clientY < localData.startMouseY);
      if (blockedX && blockedY) return;
      setData({
        x: blockedX ? data.x : roundToFirstDecimal(newX),
        y: blockedY ? data.y : roundToFirstDecimal(newY),
      });
      setLocalData({
        startMouseX: blockedX ? localData.startMouseX : clientX,
        startMouseY: blockedY ? localData.startMouseY : clientY,
      });
    },
    resetShortcut: "shiftKey",
  },
  [TagType.CanSpin]: {
    defaultData: { rotation: 0 },
    defaultLocalData: { startMouseX: 0 },
    updateElement: ({ element, data }) => {
      element.style.transform = `rotate(${data.rotation}deg)`;
    },
    onDragStart: (e: MouseEvent | TouchEvent, { setLocalData }) => {
      const { clientX } = getClientCoordinates(e);
      setLocalData({
        startMouseX: clientX,
      });
    },
    onDrag: (
      e: MouseEvent | TouchEvent,
      { data, localData, setData, setLocalData },
    ) => {
      const { clientX } = getClientCoordinates(e);
      // Calculate distance mouse has moved from the last known position
      // TODO: scale this according to size
      let distance = Math.abs(clientX - localData.startMouseX) * 2;
      let rotation = data.rotation;

      if (clientX > localData.startMouseX) {
        // Move right
        rotation += distance; // Change rotation proportional to the distance moved
      } else if (clientX < localData.startMouseX) {
        // Move left
        rotation -= distance; // Change rotation proportional to the distance moved
      }

      setData({ rotation });
      setLocalData({ startMouseX: clientX });
    },
    resetShortcut: "shiftKey",
  },
  [TagType.CanToggle]: {
    defaultData: { on: false },
    updateElement: ({ element, data }) => {
      // handling migration from "boolean" to "{on: boolean}" type
      const on = typeof data === "object" ? data.on : data;
      element.classList.toggle("toggled", on);
      element.classList.toggle("clicked", on);
    },
    onClick: (e: MouseEvent, { data, setData }) => {
      // handling migration from "boolean" to "{on: boolean}" type
      const on = typeof data === "object" ? data.on : data;
      setData({ on: !on });
    },
    resetShortcut: "shiftKey",
  },
  [TagType.CanGrow]: {
    defaultData: { scale: 1 },
    defaultLocalData: { maxScale: 2, isHovering: false },
    updateElement: ({ element, data }) => {
      element.style.transform = `scale(${data.scale})`;
    },
    onClick: (e: MouseEvent, { data, element, setData, localData }) => {
      let { scale } = data;
      if (e.altKey) {
        // shrink
        if (data.scale <= 0.5) {
          return;
        }

        scale = roundToFirstDecimal(scale - 0.1);
      } else {
        // grow
        element.style.cursor = growCursor;
        if (data.scale >= localData.maxScale) {
          return;
        }

        scale = roundToFirstDecimal(scale + 0.1);
      }
      setData({ ...data, scale });
    },
    onMount: (eventData) => {
      const element = eventData.getElement();
      let isListeningForKeys = false;
      const onKeyDownUp = (e: KeyboardEvent) =>
        canGrowCursorHandler(e, eventData);
      const onMouseEnter = (e: MouseEvent) => {
        canGrowCursorHandler(e, eventData);
        if (isListeningForKeys) {
          return;
        }

        isListeningForKeys = true;
        document.addEventListener("keydown", onKeyDownUp);
        document.addEventListener("keyup", onKeyDownUp);
      };
      const onMouseLeave = () => {
        if (!isListeningForKeys) {
          return;
        }

        isListeningForKeys = false;
        document.removeEventListener("keydown", onKeyDownUp);
        document.removeEventListener("keyup", onKeyDownUp);
      };

      element.addEventListener("mouseenter", onMouseEnter);
      element.addEventListener("mouseleave", onMouseLeave);

      // The mouseenter/mouseleave listeners die with the element, but the
      // document-level keydown/keyup listeners don't — if the element is
      // removed while hovered (SPA navigation, React unmount), mouseleave
      // never fires and they'd otherwise leak for the life of the page.
      return () => {
        element.removeEventListener("mouseenter", onMouseEnter);
        element.removeEventListener("mouseleave", onMouseLeave);
        document.removeEventListener("keydown", onKeyDownUp);
        document.removeEventListener("keyup", onKeyDownUp);
      };
    },
    resetShortcut: "shiftKey",
  },
  // TODO: add ability to add max # of duplicates
  // TODO: add lifespan to automatically prune
  // TODO: add limit per person / per timeframe.
  [TagType.CanDuplicate]: {
    defaultData: [],
    defaultLocalData: [],
    updateElement: ({ data, localData, setLocalData, element }) => {
      // Clones someone cleared (their ids left the shared list) go away here too.
      const cloneIds = new Set(data);
      for (const elementId of localData) {
        if (cloneIds.has(elementId)) continue;
        const clone = document.getElementById(elementId);
        // @ts-ignore
        window.playhtml.removePlayElement(clone);
        clone?.remove();
      }
      localData = localData.filter((elementId) => cloneIds.has(elementId));
      setLocalData(localData);

      const duplicateRef = element.getAttribute(TagType.CanDuplicate)!;
      const elementToDuplicate = resolveElementRef(duplicateRef);
      let lastElement: HTMLElement | null =
        document.getElementById(localData.slice(-1)?.[0]) ?? null;
      if (!elementToDuplicate) {
        console.error(
          `Element ${duplicateRef} not found. Cannot duplicate.`,
        );
        return;
      }

      const duplicateToElement = resolveElementRef(
        element.getAttribute(CanDuplicateTo),
      );
      function insertDuplicatedElement(newElement: Node) {
        if (duplicateToElement) {
          duplicateToElement.appendChild(newElement);
          return;
        }

        // By default insert after the latest element inserted (or the element to duplicate if none yet)
        elementToDuplicate!.parentNode!.insertBefore(
          newElement,
          (lastElement || elementToDuplicate!).nextSibling,
        );
      }

      const addedElements = new Set(localData);
      for (const elementId of data) {
        if (addedElements.has(elementId)) continue;

        // The trigger can be set up again while its clones are still on the page.
        const existingClone = document.getElementById(elementId);
        if (existingClone) {
          localData.push(elementId);
          lastElement = existingClone;
          continue;
        }

        const newElement = elementToDuplicate.cloneNode(true) as HTMLElement;
        Object.assign(newElement, { ...elementToDuplicate });
        newElement.id = elementId;

        insertDuplicatedElement(newElement);
        localData.push(elementId);
        // TODO: import this to make it work not in browser
        // @ts-ignore
        window.playhtml.setupPlayElement(newElement);
        lastElement = newElement;
      }
      setLocalData(localData);
    },
    onClick: (_e: MouseEvent, { data, element, setData }) => {
      const elementToDuplicate = resolveElementRef(
        element.getAttribute(TagType.CanDuplicate),
      );
      if (!elementToDuplicate) return;
      // Clone ids are prefixed with the template's own id (not the raw
      // attribute) so a `#id` or selector value still yields a valid id.
      const newElementId =
        elementToDuplicate.id + "-" + Math.random().toString(36).substr(2, 9);

      setData((draft) => {
        draft.push(newElementId);
      });
    },
    isValidElementForTag: (element) => {
      const tagAttribute = element.getAttribute(TagType.CanDuplicate);
      if (!tagAttribute) {
        return false;
      }

      if (!resolveElementRef(tagAttribute)) {
        console.warn(
          `${TagType.CanDuplicate} element (${element.id}) duplicate element ("${tagAttribute}") not found.`,
        );
      }

      return true;
    },
  },
  // TODO: auto-duplicate :hover CSS rules to [data-playhtml-hover] via CSSOM
  // so users don't need to manually rewrite their hover styles.
  [TagType.CanHover]: {
    defaultData: {},
    defaultPresence: { hover: false },
    onMount: ({ getElement, setMyPresence }) => {
      const element = getElement();
      const onMouseEnter = () => {
        setMyPresence({ hover: true });
        element.setAttribute("data-playhtml-hover", "");
      };
      const onMouseLeave = () => {
        // Clear first: publishing re-adds the attribute if others still hover.
        element.removeAttribute("data-playhtml-hover");
        setMyPresence({ hover: false });
      };
      element.addEventListener("mouseenter", onMouseEnter);
      element.addEventListener("mouseleave", onMouseLeave);
      return () => {
        element.removeEventListener("mouseenter", onMouseEnter);
        element.removeEventListener("mouseleave", onMouseLeave);
      };
    },
    update: ({ element, everyone }) => {
      const anyHover = everyone.some((person) => person.presence?.hover);
      if (anyHover) {
        element.setAttribute("data-playhtml-hover", "");
      } else {
        element.removeAttribute("data-playhtml-hover");
      }
    },
  },
  [TagType.CanMirror]: canMirrorInitializer,
};
