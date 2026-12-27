// ABOUTME: Covers ElementHandler state, awareness, event data, and setup behavior.
// ABOUTME: Verifies handler-level write semantics used by playhtml capabilities.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ElementHandler } from "../elements";
import { TagType, TagTypeToElement } from "@playhtml/common";
import type {
  ElementAwarenessEventHandlerData,
  ElementData,
  ElementEventHandlerData,
} from "@playhtml/common";

describe("ElementHandler", () => {
  let element: HTMLElement;

  beforeEach(() => {
    element = document.createElement("div");
    document.body.appendChild(element);
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.useRealTimers();
  });

  it("initializes with default data and calls updateElement once", () => {
    const updateElement = vi.fn(
      (data: ElementEventHandlerData<any, any, any>) => {}
    );
    const onChange = vi.fn();
    const onAwarenessChange = vi.fn();

    const elementData: ElementData<any, any, any> = {
      element,
      defaultData: { a: 1, nested: { b: 2 } },
      updateElement,
      onChange,
      onAwarenessChange,
      triggerAwarenessUpdate: () => {},
    } as unknown as ElementData;

    const handler = new ElementHandler(elementData);

    expect(handler.data).toEqual({ a: 1, nested: { b: 2 } });
    expect(updateElement).toHaveBeenCalledTimes(1);
  });

  it("removes built-in click, drag, and reset listeners on destroy", () => {
    const onClick = vi.fn();
    const onDrag = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      onClick,
      onDrag,
      resetShortcut: "shiftKey",
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);
    const reset = vi.spyOn(handler, "reset");

    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));

    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);

    handler.destroy();
    handler.destroy();
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));

    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("element.reset() writes the default data when called off the element", () => {
    const writes: unknown[] = [];
    new ElementHandler({
      element,
      defaultData: { count: 0 },
      resetShortcut: "shiftKey",
      onChange: (data: unknown) => writes.push(data),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    (element as any).reset();

    expect(writes).toEqual([{ count: 0 }]);
  });

  it("removes an active drag's document listeners on destroy", () => {
    const onDrag = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      onDrag,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(element.classList.contains("cursordown")).toBe(true);

    handler.destroy();
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

    expect(onDrag).not.toHaveBeenCalled();
    expect(element.classList.contains("cursordown")).toBe(false);
  });

  it("removes an active touch drag's document listeners on destroy", () => {
    const onDrag = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      onDrag,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    element.dispatchEvent(new Event("touchstart", { bubbles: true, cancelable: true }));
    expect(element.classList.contains("cursordown")).toBe(true);

    handler.destroy();
    document.dispatchEvent(new Event("touchmove", { bubbles: true, cancelable: true }));
    document.dispatchEvent(new Event("touchend", { bubbles: true }));

    expect(onDrag).not.toHaveBeenCalled();
    expect(element.classList.contains("cursordown")).toBe(false);
  });

  it("reinstalls built-in listeners once after destroy and reinitialize", () => {
    const onClick = vi.fn();
    const onDrag = vi.fn();
    const elementData = {
      element,
      defaultData: {},
      onClick,
      onDrag,
      resetShortcut: "shiftKey" as const,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData;
    const handler = new ElementHandler(elementData);
    const reset = vi.spyOn(handler, "reset");

    handler.destroy();
    handler.reinitializeElementData(elementData);
    handler.reinitializeElementData(elementData);
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it("installs callbacks added after setup without duplicate listeners", () => {
    const onClick = vi.fn();
    const onDragStart = vi.fn();
    const onDrag = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    handler.setEventHandlers({ onClick, onDragStart, onDrag });
    handler.setEventHandlers({ onClick, onDragStart, onDrag });
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onDragStart).toHaveBeenCalledTimes(1);
    expect(onDrag).toHaveBeenCalledTimes(1);
  });

  it("installs onDragStart added after setup without onDrag", () => {
    const onDragStart = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    handler.setEventHandlers({ onDragStart });
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    element.dispatchEvent(new Event("touchstart", { bubbles: true, cancelable: true }));
    document.dispatchEvent(new Event("touchend", { bubbles: true }));

    expect(onDragStart).toHaveBeenCalledTimes(2);
  });

  it("stops drag behavior when callbacks are removed", () => {
    const onDrag = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      onDrag,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(element.classList.contains("cursordown")).toBe(true);

    handler.setEventHandlers({});
    expect(element.classList.contains("cursordown")).toBe(false);
    document.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));

    const mouseDown = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    const touchStart = new Event("touchstart", {
      bubbles: true,
      cancelable: true,
    });
    element.dispatchEvent(mouseDown);
    element.dispatchEvent(touchStart);

    expect(onDrag).not.toHaveBeenCalled();
    expect(mouseDown.defaultPrevented).toBe(false);
    expect(touchStart.defaultPrevented).toBe(false);
    expect(element.classList.contains("cursordown")).toBe(false);
  });

  it("keeps imperative callbacks disabled for views", () => {
    const onClick = vi.fn();
    const handler = new ElementHandler({
      element,
      defaultData: {},
      view: () => "" as any,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: vi.fn(),
    } as unknown as ElementData);

    handler.setEventHandlers({ onClick });
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onClick).not.toHaveBeenCalled();
  });

  it("setData calls onChange and does not directly mutate internal state", () => {
    const updateElement = vi.fn();
    const onChange = vi.fn();
    const onAwarenessChange = vi.fn();

    const handler = new ElementHandler({
      element,
      defaultData: { a: 1 },
      updateElement,
      onChange,
      onAwarenessChange,
      triggerAwarenessUpdate: () => {},
    } as unknown as ElementData);

    handler.setData({ a: 2 });
    expect(onChange).toHaveBeenCalledWith({ a: 2 });
    // Internal state only updates via __data setter (i.e., from sync layer)
    expect(handler.data).toEqual({ a: 1 });
  });

  it("can schedule setup setData writes without delaying public setData", () => {
    const updateElement = vi.fn();
    const onChange = vi.fn();
    const onAwarenessChange = vi.fn();
    const pendingWrites: Array<() => void> = [];

    const handler = new ElementHandler({
      element,
      defaultData: { a: 1 },
      updateElement,
      onChange,
      onAwarenessChange,
      triggerAwarenessUpdate: () => {},
      onMount: ({ setData }) => {
        setData({ a: 2 });
      },
    } as unknown as ElementData, {
      scheduleSetupDataWrite: (write) => {
        pendingWrites.push(write);
      },
    });

    expect(onChange).not.toHaveBeenCalled();
    expect(pendingWrites).toHaveLength(1);

    pendingWrites[0]();
    expect(onChange).toHaveBeenCalledWith({ a: 2 });

    handler.setData({ a: 3 });
    expect(onChange).toHaveBeenLastCalledWith({ a: 3 });
  });

  it("notifies data update listeners when internal data changes", () => {
    const updateElement = vi.fn();
    const onChange = vi.fn();
    const onAwarenessChange = vi.fn();

    const handler = new ElementHandler({
      element,
      defaultData: { a: 1 },
      updateElement,
      onChange,
      onAwarenessChange,
      triggerAwarenessUpdate: () => {},
    } as unknown as ElementData);

    const listener = vi.fn();
    const unsubscribe = handler.onDataUpdate(listener);

    handler.__data = { a: 2 };

    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    handler.__data = { a: 3 };

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("awareness setters call updateElementAwareness and onAwarenessChange", () => {
    const updateElement = vi.fn();
    const onChange = vi.fn();
    const onAwarenessChange = vi.fn();
    const updateElementAwareness = vi.fn(
      (data: ElementAwarenessEventHandlerData<any, any, any>) => {}
    );
    const triggerAwarenessUpdate = vi.fn();

    const handler = new ElementHandler({
      element,
      defaultData: {},
      updateElement,
      updateElementAwareness,
      onChange,
      onAwarenessChange,
      triggerAwarenessUpdate,
    } as unknown as ElementData);

    handler.updateAwareness(
      [{ who: "A" } as any, { who: "B" } as any],
      new Map([["stable-id-a", { who: "A" } as any], ["stable-id-b", { who: "B" } as any]])
    );
    expect(updateElementAwareness).toHaveBeenCalledTimes(1);

    handler.setMyAwareness({ me: "X" } as any);
    expect(onAwarenessChange).toHaveBeenCalledWith({ me: "X" });
    expect(triggerAwarenessUpdate).toHaveBeenCalled();
  });

  it("uses one update path for live changes and exposes live users", () => {
    const update = vi.fn();
    const updateElementAwareness = vi.fn();
    const onAwarenessChange = vi.fn();
    const remoteUser = {
      pid: "remote-user",
      name: "Mina",
      color: "blue",
      isMe: false,
    };

    const handler = new ElementHandler(
      {
        element,
        live: { typing: false },
        update,
        updateElementAwareness,
        onChange: vi.fn(),
        onAwarenessChange,
        triggerAwarenessUpdate: vi.fn(),
      } as any,
      {
        getUsers: (byStableId: Map<string, { typing: boolean }>) =>
          byStableId.has(remoteUser.pid)
            ? [{ user: remoteUser, live: byStableId.get(remoteUser.pid)! }]
            : [],
      } as any,
    );
    update.mockClear();
    updateElementAwareness.mockClear();

    handler.updateAwareness(
      [{ typing: true }],
      new Map([[remoteUser.pid, { typing: true }]]),
    );

    expect(updateElementAwareness).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        live: { typing: false },
        users: [{ user: remoteUser, live: { typing: true } }],
        setLive: expect.any(Function),
        myAwareness: { typing: false },
        setMyAwareness: expect.any(Function),
      }),
    );

    update.mock.calls[0][0].setLive({ typing: true });
    expect(onAwarenessChange).toHaveBeenCalledWith({ typing: true });
  });
});

describe("local data defaults", () => {
  it("gives each element sharing an initializer its own local data", () => {
    const onMountOnlyValue = document.createElement("canvas");
    const defaultLocalData = { open: false, ids: [], canvas: onMountOnlyValue };
    const [first, second] = [0, 1].map(
      () =>
        new ElementHandler({
          element: document.createElement("div"),
          defaultData: {},
          defaultLocalData,
          onChange: vi.fn(),
          onAwarenessChange: vi.fn(),
        } as unknown as ElementData),
    );

    first.setLocalData((draft: any) => {
      draft.open = true;
      draft.ids.push("a");
    });

    expect(first.localData).toMatchObject({ open: true, ids: ["a"] });
    expect(second.localData).toMatchObject({ open: false, ids: [] });
    expect(second.localData.canvas).toBe(onMountOnlyValue);
  });

  it("copies defaults that refer to themselves", () => {
    const defaultLocalData: any = { child: { open: false }, list: [] };
    defaultLocalData.child.parent = defaultLocalData;
    defaultLocalData.list.push(defaultLocalData.list);

    const { localData } = new ElementHandler({
      element: document.createElement("div"),
      defaultData: {},
      defaultLocalData,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
    } as unknown as ElementData) as any;

    expect(localData).not.toBe(defaultLocalData);
    expect(localData.child.parent).toBe(localData);
    expect(localData.list[0]).toBe(localData.list);
  });
});

describe("drags, clicks and taps", () => {
  let element: HTMLElement;
  let onDrag: ReturnType<typeof vi.fn>;
  let onClick: ReturnType<typeof vi.fn>;
  let handler: ElementHandler;

  beforeEach(() => {
    element = document.createElement("div");
    element.innerHTML = `<a href="#x">link</a><input /><p>text</p>`;
    document.body.appendChild(element);
    onDrag = vi.fn();
    onClick = vi.fn();
    handler = new ElementHandler({
      element,
      defaultData: {},
      onDrag,
      onClick,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
    } as unknown as ElementData);
  });

  afterEach(() => {
    handler.destroy();
    document.body.innerHTML = "";
  });

  const mouse = (
    target: EventTarget,
    type: string,
    init: MouseEventInit = {},
  ) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event;
  };

  // The browser sends one event per touched element, listing every finger that
  // is down or that changed.
  const touch = (
    type: string,
    target: Element,
    changed: Array<[id: number, x: number, target?: Element]>,
    down = changed,
  ) => {
    const toTouch = ([
      identifier,
      clientX,
      on = target,
    ]: (typeof changed)[number]) => ({
      identifier,
      clientX,
      clientY: 0,
      target: on,
    });
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, {
      touches: down.map(toTouch),
      targetTouches: down.map(toTouch).filter((t) => t.target === target),
      changedTouches: changed.map(toTouch),
    });
    target.dispatchEvent(event);
    return event;
  };

  it("only drags with the main mouse button", () => {
    mouse(element, "mousedown", { button: 2 });
    mouse(document, "mousemove");
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("ends a drag when a context menu opens", () => {
    mouse(element, "mousedown");
    mouse(document, "contextmenu");
    mouse(document, "mousemove");
    expect(onDrag).not.toHaveBeenCalled();
    expect(element.classList.contains("cursordown")).toBe(false);
  });

  it("leaves presses on a field inside the element to the browser", () => {
    const input = element.querySelector("input")!;
    expect(mouse(input, "mousedown").defaultPrevented).toBe(false);
    expect(touch("touchstart", input, [[1, 0]]).defaultPrevented).toBe(false);
    mouse(document, "mousemove");
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("does not click when a mouse drag is released, but clicks again after", async () => {
    const link = element.querySelector("a")!;
    mouse(link, "mousedown", { clientX: 0 });
    mouse(document, "mousemove", { clientX: 40 });
    mouse(link, "mouseup", { clientX: 40 });
    expect(mouse(link, "click").defaultPrevented).toBe(true);
    expect(onClick).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 0));
    mouse(link, "mousedown");
    mouse(link, "mouseup");
    mouse(link, "click");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("turns a tap into a click on what was tapped, once per element", () => {
    const second = new ElementHandler({
      element,
      defaultData: {},
      onDrag: vi.fn(),
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
    } as unknown as ElementData);
    const link = element.querySelector("a")!;
    touch("touchstart", link, [[1, 0]]);
    touch("touchend", link, [[1, 0]], []);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0][0].target).toBe(link);
    second.destroy();
  });

  it("does not click after a touch drag", () => {
    touch("touchstart", element, [[1, 0]]);
    touch("touchmove", element, [[1, 40]]);
    touch("touchend", element, [[1, 40]], []);
    expect(onDrag).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("ends a drag when the touch is cancelled", () => {
    touch("touchstart", element, [[1, 0]]);
    touch("touchcancel", element, [[1, 0]], []);
    expect(element.classList.contains("cursordown")).toBe(false);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("follows only the finger that started the drag", () => {
    const other = document.body.appendChild(document.createElement("div"));
    touch("touchstart", element, [[1, 0]]);
    touch(
      "touchstart",
      other,
      [[2, 90]],
      [
        [1, 0, element],
        [2, 90],
      ],
    );
    touch("touchmove", other, [
      [2, 99],
      [1, 0, element],
    ]);
    expect(onDrag).not.toHaveBeenCalled();
    touch("touchend", other, [[2, 99]], [[1, 0, element]]);
    touch("touchmove", element, [[1, 30]]);
    expect(onDrag).toHaveBeenCalledTimes(1);
  });
});

describe("resetShortcut on a form", () => {
  it("keeps the form's own reset()", () => {
    const form = document.createElement("form");
    form.innerHTML = `<input />`;
    const onChange = vi.fn();
    new ElementHandler({
      element: form,
      defaultData: { x: 0 },
      resetShortcut: "shiftKey",
      onChange,
      onAwarenessChange: vi.fn(),
    } as unknown as ElementData);
    form.querySelector("input")!.value = "typed";
    form.reset();
    expect(form.querySelector("input")!.value).toBe("");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("can-move without bounds", () => {
  it("still moves sideways when the element hangs below the viewport", () => {
    const element = document.createElement("div");
    element.getBoundingClientRect = () =>
      ({ left: 10, right: 110, top: 700, bottom: 5000 }) as DOMRect;
    const setData = vi.fn();
    const setLocalData = vi.fn();
    TagTypeToElement[TagType.CanMove].onDrag!(
      new MouseEvent("mousemove", { clientX: 30, clientY: 25 }),
      {
        element,
        data: { x: 0, y: 0 },
        localData: { startMouseX: 20, startMouseY: 20 },
        setData,
        setLocalData,
      } as any,
    );
    expect(setData).toHaveBeenCalledWith({ x: 10, y: 0 });
    expect(setLocalData).toHaveBeenCalledWith({
      startMouseX: 30,
      startMouseY: 20,
    });
  });
});

describe("CanGrow limits", () => {
  it("stops exactly at half and double size", () => {
    const { onClick } = TagTypeToElement[TagType.CanGrow];
    let data = { scale: 1 };
    const click = (altKey: boolean) =>
      onClick!(new MouseEvent("click", { altKey }), {
        data,
        element: document.createElement("div"),
        localData: { maxScale: 2, isHovering: true },
        setData: (next: typeof data) => (data = next),
      } as any);
    for (let i = 0; i < 10; i++) click(true);
    expect(data.scale).toBe(0.5);
    for (let i = 0; i < 30; i++) click(false);
    expect(data.scale).toBe(2);
  });
});

describe("CanGrow onMount cleanup", () => {
  let element: HTMLElement;

  beforeEach(() => {
    element = document.createElement("div");
    document.body.appendChild(element);
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("removes the document-level keydown/keyup listeners on destroy, even without a preceding mouseleave", () => {
    const canGrow = TagTypeToElement[TagType.CanGrow];
    const handler = new ElementHandler({
      element,
      defaultData: canGrow.defaultData,
      defaultLocalData: canGrow.defaultLocalData,
      updateElement: canGrow.updateElement,
      onMount: canGrow.onMount,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: () => {},
    } as unknown as ElementData);

    // Hover without a mouseleave — the failure scenario from a SPA
    // navigation/React unmount that removes the element mid-hover.
    element.dispatchEvent(new MouseEvent("mouseenter"));

    const removeSpy = vi.spyOn(document, "removeEventListener");
    handler.destroy();

    expect(removeSpy).toHaveBeenCalledWith("keydown", expect.any(Function));
    expect(removeSpy).toHaveBeenCalledWith("keyup", expect.any(Function));
    removeSpy.mockRestore();
  });

  it("does not leave a live keydown listener reacting after destroy", () => {
    const canGrow = TagTypeToElement[TagType.CanGrow];
    const handler = new ElementHandler({
      element,
      defaultData: canGrow.defaultData,
      defaultLocalData: canGrow.defaultLocalData,
      updateElement: canGrow.updateElement,
      onMount: canGrow.onMount,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: () => {},
    } as unknown as ElementData);

    // mouseenter arms the document keydown/keyup listeners AND sets the
    // cursor once (no altKey held yet, scale 1 < maxScale 2 -> grow cursor).
    element.dispatchEvent(new MouseEvent("mouseenter"));
    const cursorAfterMouseEnter = element.style.cursor;
    expect(cursorAfterMouseEnter).not.toBe("");

    // No mouseleave — destroy the handler while still "hovering".
    handler.destroy();

    // A leaked document keydown listener would flip the cursor to the
    // alt/cut style here; a cleaned-up one leaves it untouched.
    document.dispatchEvent(new KeyboardEvent("keydown", { altKey: true }));
    expect(element.style.cursor).toBe(cursorAfterMouseEnter);
  });
});

describe("CanGrow cursor", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows not-allowed when hovering an element already at its maximum size", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    const canGrow = TagTypeToElement[TagType.CanGrow];
    const handler = new ElementHandler({
      element,
      defaultData: { scale: canGrow.defaultLocalData!.maxScale },
      defaultLocalData: canGrow.defaultLocalData,
      updateElement: canGrow.updateElement,
      onMount: canGrow.onMount,
      onChange: vi.fn(),
      onAwarenessChange: vi.fn(),
      triggerAwarenessUpdate: () => {},
    } as unknown as ElementData);

    element.dispatchEvent(new MouseEvent("mouseenter"));
    expect(element.style.cursor).toBe("not-allowed");
    handler.destroy();
  });
});

describe("CanHover onMount cleanup", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("keeps the hover attribute when someone else is still hovering", () => {
    const element = document.createElement("div");
    TagTypeToElement[TagType.CanHover].onMount!({
      getElement: () => element,
      // Publishing re-renders with everyone's presence; another person hovers.
      setMyPresence: () => element.setAttribute("data-playhtml-hover", ""),
    } as any);

    element.dispatchEvent(new MouseEvent("mouseenter"));
    element.dispatchEvent(new MouseEvent("mouseleave"));
    expect(element.hasAttribute("data-playhtml-hover")).toBe(true);
  });

  it("stops publishing hover presence after cleanup", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    const published: unknown[] = [];
    const cleanup = TagTypeToElement[TagType.CanHover].onMount!({
      getElement: () => element,
      setMyPresence: (value: unknown) => published.push(value),
    } as any);

    element.dispatchEvent(new MouseEvent("mouseenter"));
    expect(published).toEqual([{ hover: true }]);

    (cleanup as () => void)();
    element.dispatchEvent(new MouseEvent("mouseleave"));
    element.dispatchEvent(new MouseEvent("mouseenter"));
    expect(published).toEqual([{ hover: true }]);
  });
});
