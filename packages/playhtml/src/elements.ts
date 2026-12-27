// ABOUTME: Manages per-element playhtml handlers, state updates, rendering, and events.
// ABOUTME: Bridges shared data, local data, awareness, and DOM capability callbacks.
/// <reference lib="dom"/>
import { render } from "lit-html";
import {
  ElementAwarenessEventHandlerData,
  ElementData,
  ElementEventHandlerData,
  ElementPerson,
  ElementSetupData,
  ModifierKey,
  Person,
  ViewTemplate,
  clonePlain,
  isPlainObject,
  observeElementChanges,
} from "@playhtml/common";

type ElementDataWrite<T> = T | ((draft: T) => void);

interface ElementHandlerOptions<V> {
  scheduleSetupDataWrite?: (write: () => void) => void;
  getUsers?: (
    byStableId: Map<string, V>,
    selfLive: V | undefined,
  ) => ElementPerson<V>[];
  /** You on this element: your identity plus your presence here. */
  getMe?: (selfLive: V | undefined) => Person<V>;
  /** Called after anyone's presence on this element changes (local or remote). */
  onPresenceChange?: () => void;
}

/**
 * Copies plain objects and arrays, keeping anything else (DOM nodes, functions,
 * class instances) by reference.
 */
function copyLocalDefaults<U>(value: U, copies = new Map<unknown, unknown>()): U {
  if (copies.has(value)) return copies.get(value) as U;
  if (Array.isArray(value)) {
    const copy: unknown[] = [];
    copies.set(value, copy);
    for (const item of value) copy.push(copyLocalDefaults(item, copies));
    return copy as U;
  }
  if (!isPlainObject(value)) return value;
  const copy: Record<string, unknown> = {};
  // Recorded before its contents are copied, so an object can refer to itself.
  copies.set(value, copy);
  for (const [key, item] of Object.entries(value)) {
    copy[key] = copyLocalDefaults(item, copies);
  }
  return copy as U;
}

/** How far (in px) a press can wander before it counts as a drag, not a click. */
const CLICK_MOVE_TOLERANCE = 5;

const TEXT_ENTRY_SELECTOR =
  "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

/** Whether a press landed on a form field inside `element`, which needs it to focus. */
function isPressOnField(e: Event, element: HTMLElement): boolean {
  const field =
    e.target instanceof Element ? e.target.closest(TEXT_ENTRY_SELECTOR) : null;
  return field !== null && field !== element && element.contains(field);
}

/** Drops the click the browser fires on `element` when a mouse drag is released. */
function ignoreClickAfterDrag(element: HTMLElement): void {
  const ignoreClick = (e: MouseEvent) => {
    if (!(e.target instanceof Node) || !element.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", ignoreClick, true);
  setTimeout(() => window.removeEventListener("click", ignoreClick, true), 0);
}

// An element with several drag capabilities sees one touchend per capability.
const clickedTouchEnds = new WeakSet<Event>();

// TODO: turn this into just an extension of HTMLElement and initialize all the methods / do all the state tracking
// on the element itself??
export class ElementHandler<T = any, U = any, V = any> {
  defaultData: T | undefined;
  localData: U;
  awareness: V[] = [];
  awarenessByStableId: Map<string, V> = new Map();
  selfAwareness?: V;
  element: HTMLElement;
  _data: T;
  onChange: (data: T) => void;
  onAwarenessChange: (data: V) => void;
  resetShortcut?: ModifierKey;
  // TODO: change this to receive the delta instead of the whole data object so you don't have to maintain
  // internal state for expressing the delta.
  update?: (data: ElementEventHandlerData<T, U, V>) => void;
  view?: (data: ElementEventHandlerData<T, U, V>) => ViewTemplate;
  updateElementAwareness?: (
    data: ElementAwarenessEventHandlerData<T, U, V>
  ) => void;
  triggerAwarenessUpdate?: () => void;
  devMode?: boolean;
  // Set while a `view` render is in flight, so setData/setLocalData/
  // setMyAwareness can detect (and reject) writes made synchronously during
  // render — a re-render loop.
  private isRendering = false;
  // Cleanup returned by onMount, invoked on destroy()/removePlayElement so
  // rAF loops, timers, and event listeners set up in onMount don't leak.
  private onUnmount?: () => void;
  // Allows the runtime to wire up capability descendants emitted by a view
  // (e.g. mount points for `define`d capabilities). Driven by descendantObserver.
  onAfterRender?: (element: HTMLElement) => void;
  private descendantObserver?: MutationObserver;
  private dataUpdateListeners = new Set<() => void>();
  private scheduleSetupDataWrite?: (write: () => void) => void;
  private getUsers: (
    byStableId: Map<string, V>,
    selfLive: V | undefined,
  ) => ElementPerson<V>[];
  private getMeFor?: (selfLive: V | undefined) => Person<V>;
  private onPresenceChange?: () => void;
  private clickListener?: (e: MouseEvent) => void;
  private touchStartListener?: (e: TouchEvent) => void;
  private mouseDownListener?: (e: MouseEvent) => void;
  private resetShortcutListener?: (e: MouseEvent) => void;
  private activeDragCleanup?: () => void;
  private activeTouchId?: number;

  // event handlers
  onClick?: (
    e: MouseEvent,
    eventData: ElementEventHandlerData<T, U, V>
  ) => void;
  onDrag?: (
    e: MouseEvent | TouchEvent,
    eventData: ElementEventHandlerData<T, U, V>
  ) => void;
  onDragStart?: (
    e: MouseEvent | TouchEvent,
    eventData: ElementEventHandlerData<T, U, V>
  ) => void;

  constructor(
    elementData: ElementData<T, U, V>,
    options: ElementHandlerOptions<V> = {},
  ) {
    const {
      element,
      onChange,
      onAwarenessChange,
      defaultData,
      defaultLocalData,
      defaultPresence,
      live,
      myDefaultAwareness,
      data,
      awareness: awarenessData,
      update,
      updateElement,
      view,
      updateElementAwareness,
      onMount,
      triggerAwarenessUpdate,
      devMode,
    } = elementData;
    this.scheduleSetupDataWrite = options.scheduleSetupDataWrite;
    this.getUsers = options.getUsers ?? (() => []);
    this.getMeFor = options.getMe;
    this.onPresenceChange = options.onPresenceChange;
    this.element = element;
    this.view = view;
    this.devMode = devMode;
    this.defaultData =
      defaultData instanceof Function ? defaultData(element) : defaultData;
    // Local data is edited in place, so elements sharing an initializer each
    // need their own copy.
    this.localData =
      defaultLocalData instanceof Function
        ? defaultLocalData(element)
        : copyLocalDefaults(defaultLocalData as U);
    this.triggerAwarenessUpdate = triggerAwarenessUpdate;
    this.onChange = onChange;
    this.onAwarenessChange = onAwarenessChange;
    this.update = update ?? updateElement;
    this.updateElementAwareness = updateElementAwareness;
    const initialData = data === undefined ? this.defaultData : data;

    if (awarenessData !== undefined) {
      this.awareness = awarenessData;
    }
    const initialLive = defaultPresence ?? live ?? myDefaultAwareness;
    const myInitialLive =
      initialLive instanceof Function ? initialLive(element) : initialLive;
    if (myInitialLive !== undefined) {
      this.replaceMyPresence(myInitialLive);
    }
    // Needed to get around the typescript error even though it is assigned in __data.
    this._data = initialData as T;
    this.__data = initialData as T;

    this.reinitializeElementData(elementData);

    if (onMount) {
      const cleanup = onMount(this.getSetupData());
      if (typeof cleanup === "function") {
        this.onUnmount = cleanup;
      }
    }
  }

  /**
   * Tears down anything onMount set up (rAF loops, timers, listeners).
   * Called by removePlayElement / unregister(). Idempotent.
   */
  destroy(): void {
    this.descendantObserver?.disconnect();
    this.descendantObserver = undefined;
    if (this.clickListener) {
      this.element.removeEventListener("click", this.clickListener);
      this.clickListener = undefined;
    }
    if (this.touchStartListener) {
      this.element.removeEventListener("touchstart", this.touchStartListener);
      this.touchStartListener = undefined;
    }
    if (this.mouseDownListener) {
      this.element.removeEventListener("mousedown", this.mouseDownListener);
      this.mouseDownListener = undefined;
    }
    if (this.resetShortcutListener) {
      this.element.removeEventListener("click", this.resetShortcutListener);
      this.resetShortcutListener = undefined;
    }
    this.removeActiveDragListeners();
    this.onClick = undefined;
    this.onDrag = undefined;
    this.onDragStart = undefined;
    this.resetShortcut = undefined;
    const cleanup = this.onUnmount;
    this.onUnmount = undefined;
    if (cleanup) {
      try {
        cleanup();
      } catch (e) {
        console.error(`[playhtml] onMount cleanup for "${this.element.id}" threw`, e);
      }
    }
  }

  reinitializeElementData({
    element,
    onChange,
    onAwarenessChange,
    update,
    updateElement,
    view,
    updateElementAwareness,
    onClick,
    onDrag,
    onDragStart,
    resetShortcut,
    triggerAwarenessUpdate,
    devMode,
  }: ElementData<T, U, V>) {
    this.triggerAwarenessUpdate = triggerAwarenessUpdate;
    this.onChange = onChange;
    this.onAwarenessChange = onAwarenessChange;
    this.update = update ?? updateElement;
    this.view = view;
    this.devMode = devMode;

    // `view` and the imperative update path are mutually exclusive. register/define throw
    // on this, but React props / extraCapabilities reach this shared path
    // without that check, so enforce it here: `view` wins and `updateElement`
    // is dropped (with a diagnostic) instead of silently ignored.
    if (view && this.update) {
      console.error(
        `[playhtml] "${element.id}" provides both \`view\` and an imperative update renderer. ` +
          `They are mutually exclusive. \`view\` is used and the imperative renderer is ignored.`,
      );
      this.update = undefined;
    }

    // In view mode, element-level event handlers are not wired — interactions
    // belong in the template (@click, etc.). Enforce the mutual exclusion here
    // (the shared binding path) so React props / extraCapabilities can't
    // silently run a view AND fire imperative onClick/onDrag handlers.
    if (view && (onClick || onDrag || onDragStart)) {
      console.error(
        `[playhtml] "${element.id}" provides a \`view\` alongside onClick/onDrag/onDragStart. ` +
          `In view mode these are ignored — attach events inside the template (e.g. @click). `,
      );
      onClick = undefined;
      onDrag = undefined;
      onDragStart = undefined;
    }

    this.setEventHandlers({ onClick, onDrag, onDragStart });

    // Handle advanced settings
    if (resetShortcut && !this.resetShortcutListener) {
      // Forms keep their own reset(), which clears their fields.
      if (!(element instanceof HTMLFormElement)) {
        // @ts-ignore
        element.reset = this.reset.bind(this);
      }

      this.resetShortcutListener = (e) => {
        switch (this.resetShortcut) {
          case "ctrlKey":
            if (!e.ctrlKey) {
              return;
            }
            break;
          case "altKey":
            if (!e.altKey) {
              return;
            }
            break;
          case "shiftKey":
            if (!e.shiftKey) {
              return;
            }
            break;
          case "metaKey":
            if (!e.metaKey) {
              return;
            }
            break;
          default:
            return;
        }
        this.reset();
        e.preventDefault();
        e.stopPropagation();
      };
      element.addEventListener("click", this.resetShortcutListener);
    }
    this.resetShortcut = resetShortcut;
  }

  setEventHandlers({
    onClick,
    onDrag,
    onDragStart,
  }: Pick<ElementData<T>, "onClick" | "onDrag" | "onDragStart">): void {
    const element = this.element;
    const hadDragHandler = Boolean(this.onDrag || this.onDragStart);
    if (this.view) {
      if (hadDragHandler) {
        this.removeActiveDragListeners();
      }
      this.onClick = undefined;
      this.onDrag = undefined;
      this.onDragStart = undefined;
      return;
    }
    const hasDragHandler = Boolean(onDrag || onDragStart);
    if (hadDragHandler && !hasDragHandler) {
      this.removeActiveDragListeners();
    }
    if (onClick && !this.clickListener) {
      this.clickListener = (e) => {
        this.onClick?.(e, this.getEventHandlerData());
      };
      element.addEventListener("click", this.clickListener);
    }
    if (hasDragHandler && !this.touchStartListener) {
      this.touchStartListener = (e) => {
        if (!this.onDrag && !this.onDragStart) return;
        if (isPressOnField(e, element)) return;
        // To prevent scrolling the page while dragging
        e.preventDefault();
        const startTouch = e.changedTouches?.[0];
        // The finger that started a drag keeps it when another one lands.
        if (this.activeTouchId !== undefined) {
          const isActive = (touch: Touch) =>
            touch.identifier === this.activeTouchId;
          if (
            Array.from(e.touches).some(isActive) &&
            !Array.from(e.changedTouches ?? []).some(isActive)
          ) {
            return;
          }
        }
        this.removeActiveDragListeners();
        this.activeTouchId = startTouch?.identifier;
        element.classList.add("cursordown");
        let moved = false;

        // Need to be able to not persist everything in the data, causing some lag.
        this.onDragStart?.(e, this.getEventHandlerData());

        const isStartTouch = (touch: Touch) =>
          touch.identifier === startTouch?.identifier;
        const onMove = (e: TouchEvent) => {
          // Only this element's own touches: `touches` and `changedTouches` also
          // list fingers that are dragging something else.
          const touch = Array.from(e.targetTouches ?? []).find(isStartTouch);
          if (!touch || !startTouch) return;
          e.preventDefault();
          moved ||=
            Math.hypot(
              touch.clientX - startTouch.clientX,
              touch.clientY - startTouch.clientY,
            ) > CLICK_MOVE_TOLERANCE;
          this.onDrag?.(e, this.getEventHandlerData());
        };
        const stopDrag = () => {
          element.classList.remove("cursordown");
          document.removeEventListener("touchmove", onMove);
          document.removeEventListener("touchend", onTouchEnd);
          document.removeEventListener("touchcancel", onTouchCancel);
          this.activeTouchId = undefined;
          if (this.activeDragCleanup === stopDrag) {
            this.activeDragCleanup = undefined;
          }
        };
        const onTouchCancel = (e: TouchEvent) => {
          if (Array.from(e.changedTouches ?? []).some(isStartTouch)) stopDrag();
        };
        const onTouchEnd = (e: TouchEvent) => {
          const touch = Array.from(e.changedTouches ?? []).find(isStartTouch);
          if (!touch) return;
          stopDrag();
          // Preventing the touchstart also cancelled the browser's own click,
          // so a tap has to send it on to links, buttons and click handlers.
          if (moved || clickedTouchEnds.has(e)) return;
          clickedTouchEnds.add(e);
          touch.target.dispatchEvent(
            new MouseEvent("click", {
              bubbles: true,
              cancelable: true,
              composed: true,
              clientX: touch.clientX,
              clientY: touch.clientY,
            }),
          );
        };
        this.activeDragCleanup = stopDrag;
        document.addEventListener("touchmove", onMove, { passive: false });
        document.addEventListener("touchend", onTouchEnd);
        document.addEventListener("touchcancel", onTouchCancel);
      };
      element.addEventListener("touchstart", this.touchStartListener);
    }
    if (hasDragHandler && !this.mouseDownListener) {
      this.mouseDownListener = (e) => {
        if (!this.onDrag && !this.onDragStart) return;
        if (e.button !== 0 || isPressOnField(e, element)) return;
        // To prevent dragging images behavior conflicting.
        e.preventDefault();
        this.removeActiveDragListeners();
        // Need to be able to not persist everything in the data, causing some lag.
        this.onDragStart?.(e, this.getEventHandlerData());
        element.classList.add("cursordown");

        let moved = false;
        const { clientX: startX, clientY: startY } = e;
        const onMouseMove = (e: MouseEvent) => {
          e.preventDefault();
          moved ||=
            Math.hypot(e.clientX - startX, e.clientY - startY) >
            CLICK_MOVE_TOLERANCE;
          this.onDrag?.(e, this.getEventHandlerData());
        };
        const stopDrag = () => {
          element.classList.remove("cursordown");
          document.removeEventListener("mousemove", onMouseMove);
          document.removeEventListener("mouseup", onMouseUp);
          document.removeEventListener("contextmenu", stopDrag);
          if (this.activeDragCleanup === stopDrag) {
            this.activeDragCleanup = undefined;
          }
        };
        const onMouseUp = () => {
          stopDrag();
          if (moved) ignoreClickAfterDrag(element);
        };
        this.activeDragCleanup = stopDrag;
        document.addEventListener("mousemove", onMouseMove);
        document.addEventListener("mouseup", onMouseUp);
        // An open context menu (ctrl-click on a Mac) swallows the mouseup.
        document.addEventListener("contextmenu", stopDrag);
      };
      element.addEventListener("mousedown", this.mouseDownListener);
    }
    this.onClick = onClick;
    this.onDrag = onDrag;
    this.onDragStart = onDragStart;
  }

  private removeActiveDragListeners(): void {
    this.activeDragCleanup?.();
    this.activeDragCleanup = undefined;
    this.element.classList.remove("cursordown");
  }

  get data(): T {
    return this._data;
  }

  onDataUpdate(listener: () => void): () => void {
    this.dataUpdateListeners.add(listener);
    return () => {
      this.dataUpdateListeners.delete(listener);
    };
  }

  setLocalData(localData: U | ((draft: U) => void)): void {
    // setLocalData re-renders in view mode, so calling it during render would
    // recurse infinitely. Reject it like setData.
    if (this.rejectWriteDuringRender("setLocalData")) return;
    if (typeof localData === "function") {
      (localData as (draft: U) => void)(this.localData);
    } else {
      this.localData = localData;
    }
    // In view mode, localData is part of the rendered state (e.g. per-user UI
    // toggles), so a localData write should re-render. Imperative-mode
    // (updateElement) handlers manage their own DOM and call setLocalData
    // frequently during drags — re-rendering there would be wrong/expensive.
    if (this.view) {
      this.render();
    }
  }

  /**
   * // PRIVATE USE ONLY \\
   *
   * Updates the internal state with the given data and handles all the downstream effects. Should only be used by the sync code to ensure one-way
   * reactivity.
   * (e.g. calling `updateElement`/`view` and `onChange`)
   */
  set __data(data: T) {
    this._data = data;
    this.render();
    for (const listener of this.dataUpdateListeners) {
      listener();
    }
  }

  /**
   * // PRIVATE USE ONLY \\
   *
   * Updates the internal state without rendering or notifying listeners. Used
   * by the sync code when a local write must be readable in the same tick
   * (drag math reads `data` right after `setData`) while the render itself is
   * deferred to the frame-batched apply.
   */
  set __dataSilent(data: T) {
    this._data = data;
  }

  /**
   * Renders the element from current state: runs `view` and patches the
   * result into the DOM via lit-html, or falls back to imperative
   * `updateElement`. Safe to call repeatedly — lit-html diffs.
   */
  render(): void {
    if (this.view) {
      this.isRendering = true;
      try {
        render(
          this.view(this.getEventHandlerData()) as any,
          this.element,
        );
      } finally {
        this.isRendering = false;
      }
      // Descendant binding is driven by a MutationObserver (see
      // observeDescendants), NOT from here — re-running it on every render
      // would scan the whole subtree ~60fps for clock-driven views. The
      // observer only fires when child nodes actually change.
      return;
    }
    this.update?.(this.getEventHandlerData());
  }

  /**
   * Begins binding capability descendants emitted by this view (mount points
   * for `define`d capabilities / `register`ed ids). Binds the current children
   * once, then re-binds only when the subtree's child structure changes — so a
   * text/attribute-only re-render (a ticking timer) does no scanning at all.
   * Called once by the runtime after `onAfterRender` is wired.
   */
  observeDescendants(): void {
    if (!this.onAfterRender || this.descendantObserver) return;
    this.onAfterRender(this.element); // bind children from the first render
    if (typeof MutationObserver !== "undefined") {
      this.descendantObserver = observeElementChanges(
        this.element,
        () => {
          this.onAfterRender?.(this.element);
        },
        {
          childList: true,
          subtree: true,
        },
      );
    }
  }

  /**
   * Re-runs the view and repaints from current state. No-op for elements
   * without a `view` (it's the view-repaint primitive), and a no-op during an
   * in-flight render (calling it from inside `view` would recurse).
   */
  requestUpdate(): void {
    if (!this.view || this.isRendering) return;
    this.render();
  }

  /** Warns and returns true if a write was attempted during a view render. */
  private rejectWriteDuringRender(method: string): boolean {
    if (!this.isRendering) return false;
    console.error(
      `[playhtml] ${method}() was called during a view render for "${this.element.id}". ` +
        `Views must be pure — drive writes from @event handlers (e.g. @click) instead. Ignoring this write.`,
    );
    return true;
  }

  /** Everyone with presence on this element, including you. */
  getEveryone(): ElementPerson<V>[] {
    return this.getUsers(this.awarenessByStableId, this.selfAwareness);
  }

  /** You on this element, with your presence here. */
  getMe(): Person<V> {
    if (this.getMeFor) return this.getMeFor(this.selfAwareness);
    return { pid: "", color: "", isMe: true, presence: this.selfAwareness as V };
  }

  updateAwareness(data: V[], byStableId: Map<string, V>) {
    this.awareness = data;
    this.awarenessByStableId = byStableId;
    // Isolate the user's awareness callback: a throw here must not abort the
    // element awareness recompute for the remaining elements sharing the socket.
    try {
      this.updateElementAwareness?.(this.getAwarenessEventHandlerData());
    } catch (error) {
      console.error(
        "[playhtml] updateElementAwareness callback threw:",
        error,
      );
    }
    this.render();
    this.onPresenceChange?.();
  }

  getEventHandlerData(): ElementEventHandlerData<T, U, V> {
    const everyone = this.getEveryone();
    return {
      element: this.element,
      data: this.data,
      localData: this.localData,
      everyone,
      me: this.getMe(),
      live: this.selfAwareness,
      users: everyone,
      awareness: this.awareness,
      awarenessByStableId: this.awarenessByStableId,
      myAwareness: this.selfAwareness,
      setData: (newData) => this.setData(newData),
      setLocalData: (newData) => this.setLocalData(newData),
      setMyPresence: (next) => this.setMyPresence(next),
      setLive: (newData) => this.replaceMyPresence(newData),
      setMyAwareness: (newData) => this.replaceMyPresence(newData),
      requestUpdate: () => this.requestUpdate(),
    };
  }

  getAwarenessEventHandlerData(): ElementAwarenessEventHandlerData<T, U, V> {
    return {
      ...this.getEventHandlerData(),
    };
  }

  getSetupData(): ElementSetupData<T, U, V> {
    return {
      getElement: () => this.element,
      getData: () => this.data,
      getLocalData: () => this.localData,
      getEveryone: () => this.getEveryone(),
      getMe: () => this.getMe(),
      getLive: () => this.selfAwareness,
      getUsers: () => this.getEveryone(),
      getAwareness: () => this.awareness,
      setData: (newData) => this.setSetupData(newData),
      setLocalData: (newData) => this.setLocalData(newData),
      setMyPresence: (next) => this.setMyPresence(next),
      setLive: (newData) => this.replaceMyPresence(newData),
      setMyAwareness: (newData) => this.replaceMyPresence(newData),
      requestUpdate: () => this.requestUpdate(),
    };
  }

  private setSetupData(data: ElementDataWrite<T>): void {
    if (!this.scheduleSetupDataWrite) {
      this.setData(data);
      return;
    }
    if (this.rejectWriteDuringRender("setData")) return;
    this.scheduleSetupDataWrite(() => {
      this.onChange(data as unknown as T);
    });
  }

  /**
   * Public setter for element data.
   *
   * Semantics:
   * - Mutator form: setData((draft) => { ... })
   *   The draft is a live SyncedStore/Yjs proxy. You can mutate nested
   *   arrays/objects and the change will be merged across clients without
   *   conflicts. Example:
   *     setData(d => { d.list.push(item); });
   *
   * - Value form: setData(value)
   *   Replaces the entire data snapshot. Use this when you need canonical
   *   replacement semantics (e.g., snapshot from a mirror). Example:
   *     setData({ on: true });
   *
   * Notes:
   * - eventData.data is a plain snapshot; mutating it does not sync. Write
   *   through setData(draft => { ... }).
   */
  setData(data: ElementDataWrite<T>): void {
    // Writing shared data from inside a view render is a re-render loop:
    // the write triggers another render, which writes again. Reject it.
    if (this.rejectWriteDuringRender("setData")) return;
    // The onChange implementation in index.ts understands both forms.
    // Cast is safe because the callee inspects and branches by typeof.
    this.onChange(data as unknown as T);
  }

  /**
   * Sets your presence on this element. A function receives a copy of your
   * current presence to edit (or return a new value from), like `setData`.
   */
  setMyPresence(next: V | ((draft: V) => V | void)): void {
    if (typeof next !== "function") {
      this.replaceMyPresence(next, "setMyPresence");
      return;
    }
    if (this.rejectWriteDuringRender("setMyPresence")) return;
    const draft = clonePlain(this.selfAwareness) as V;
    const result = (next as (draft: V) => V | void)(draft);
    this.replaceMyPresence(result === undefined ? draft : result, "setMyPresence");
  }

  /** Replaces your whole presence on this element (the `setLive` behavior). */
  replaceMyPresence(data: V, method = "setLive"): void {
    // In view mode an awareness change re-renders, so writing awareness during
    // render would loop. Reject it like the other write paths.
    if (this.rejectWriteDuringRender(method)) return;
    if (data === this.selfAwareness) {
      // avoid duplicate broadcasts
      return;
    }

    this.selfAwareness = data;
    this.onAwarenessChange(data);
    // Render our own awareness change locally right away. onAwarenessChange
    // publishes the value to peers; calling triggerAwarenessUpdate here keeps
    // the local view immediate whatever the caller's awareness pipeline does.
    this.triggerAwarenessUpdate?.();
  }

  /** @deprecated Use `setMyPresence`. */
  setLive(data: V): void {
    this.replaceMyPresence(data);
  }

  /** @deprecated Use `setMyPresence`. */
  setMyAwareness(data: V): void {
    this.replaceMyPresence(data, "setMyAwareness");
  }

  /**
   * Resets the element to its default state.
   */
  reset() {
    if (this.defaultData === undefined) return;
    this.setData(this.defaultData);
  }
}
