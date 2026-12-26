// ABOUTME: Tests React hooks and element bindings against the real playhtml core.
// ABOUTME: Verifies binding cleanup and presence-room readiness across navigation.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { elementHandlers, playhtml, resetPlayHTML, TagType } from "playhtml";
import {
  CanDuplicateElement,
  CanHoverElement,
  CanMoveElement,
  CanToggleElement,
  PlayProvider,
  usePageData,
  usePresenceRoom,
  withSharedState,
} from "../index";

describe("CanPlayElement binding lifecycle", () => {
  beforeEach(async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    (globalThis as any).PLAYHTML_TEST_PROVIDER_THROW = false;
    (globalThis as any).PLAYHTML_TEST_PROVIDERS = [];
    await resetPlayHTML();
    document.body.innerHTML = "";
    await playhtml.init({});
  });

  afterEach(async () => {
    cleanup();
    await resetPlayHTML();
    document.body.innerHTML = "";
  });

  it("warns once about a missing id, and not for a selector-id", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const missingIdWarnings = () =>
      warn.mock.calls.filter(([message]) =>
        String(message).includes('has no "id" prop'),
      );
    const magnet = (
      <CanMoveElement>
        <div {...{ "selector-id": ".magnet" }}>love</div>
      </CanMoveElement>
    );
    const withoutId = (
      <CanMoveElement>
        <div>play</div>
      </CanMoveElement>
    );
    try {
      const selector = render(magnet);
      selector.rerender(React.cloneElement(magnet));
      expect(missingIdWarnings()).toHaveLength(0);

      const missing = render(withoutId);
      missing.rerender(React.cloneElement(withoutId));
      expect(missingIdWarnings()).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("removes the previous data-source handler after core assigns a DOM id", async () => {
    const SharedElement = withSharedState(
      ({ dataSource }: { dataSource: string }) => ({
        dataSource,
        defaultData: { count: 0 },
        standalone: true,
      }),
      ({ data }) => <div>{data.count}</div>,
    );

    const { container, rerender, unmount } = render(
      <SharedElement dataSource="/first#first-source" />,
    );
    const element = container.querySelector("[can-play]") as HTMLElement;

    await waitFor(() => {
      expect(
        elementHandlers.get(TagType.CanPlay)?.get("first-source")
          ?.element,
      ).toBe(element);
    });
    expect(element.id).not.toBe("");

    rerender(<SharedElement dataSource="/second#second-source" />);

    await waitFor(() => {
      expect(
        elementHandlers.get(TagType.CanPlay)?.get("second-source")
          ?.element,
      ).toBe(element);
    });
    expect(
      elementHandlers.get(TagType.CanPlay)?.has("first-source"),
    ).toBe(false);

    unmount();
  });

  it("lets a newly mounted movable element respond during the same commit", async () => {
    const MovableWord = withSharedState<
      { x: number; y: number },
      { startMouseX: number; startMouseY: number }
    >(
      {
        id: "new-word",
        standalone: true,
        tagInfo: [TagType.CanMove],
        defaultData: { x: 0, y: 0 },
        defaultLocalData: { startMouseX: 0, startMouseY: 0 },
        onDragStart: (event, { setLocalData }) => {
          const mouseEvent = event as MouseEvent;
          setLocalData({
            startMouseX: mouseEvent.clientX,
            startMouseY: mouseEvent.clientY,
          });
        },
        onDrag: (event, { data, localData, setData }) => {
          const mouseEvent = event as MouseEvent;
          setData({
            x: data.x + mouseEvent.clientX - localData.startMouseX,
            y: data.y + mouseEvent.clientY - localData.startMouseY,
          });
        },
      },
      ({ data }) => (
        <div
          data-testid="new-word"
          style={{ transform: `translate(${data.x}px, ${data.y}px)` }}
        />
      ),
    );

    function FridgeWordCommit() {
      React.useLayoutEffect(() => {
        const word = document.querySelector(
          '[data-testid="new-word"]',
        ) as HTMLElement;
        word.dispatchEvent(
          new MouseEvent("mousedown", {
            bubbles: true,
            clientX: 20,
            clientY: 30,
          }),
        );
        document.dispatchEvent(
          new MouseEvent("mousemove", {
            bubbles: true,
            clientX: 70,
            clientY: 80,
          }),
        );
        document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      }, []);

      return <MovableWord />;
    }

    const rendered = render(<FridgeWordCommit />);

    await waitFor(() => {
      expect(rendered.getByTestId("new-word").style.transform).toBe(
        "translate(50px, 50px)",
      );
    });
  });

  it("registers built-in capabilities with one renderer name", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <CanMoveElement standalone>
        <div id="moving-card">move me</div>
      </CanMoveElement>,
    );

    await waitFor(() => {
      expect(
        elementHandlers.get(TagType.CanMove)?.get("moving-card"),
      ).toBeDefined();
    });
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining("update and updateElement are mutually exclusive"),
    );
  });

  it("sets up CanHoverElement without a console error", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <CanHoverElement standalone>
        <div id="hover-card">hover me</div>
      </CanHoverElement>,
    );

    await waitFor(() => {
      expect(
        elementHandlers.get(TagType.CanHover)?.get("hover-card"),
      ).toBeDefined();
    });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  const Counter = withSharedState(
    ({ id }: { id: string }) => ({
      id,
      defaultData: { count: 0 },
      standalone: true,
    }),
    ({ data, setData }, { id }) => (
      <button
        data-testid={id}
        onClick={() =>
          setData((draft) => {
            draft.count += 1;
          })
        }
      >
        {data.count}
      </button>
    ),
  );

  it("keeps an element working when another component mounts with its id", async () => {
    const view = render(<Counter key="inline" id="shared" />);
    fireEvent.click(view.getByTestId("shared"));
    await waitFor(() =>
      expect(view.getByTestId("shared").textContent).toBe("1"),
    );

    view.rerender(<Counter key="modal" id="shared" />);
    expect(view.getByTestId("shared").textContent).toBe("1");
    fireEvent.click(view.getByTestId("shared"));
    await waitFor(() =>
      expect(view.getByTestId("shared").textContent).toBe("2"),
    );
  });

  it("follows ids that shift between components in a list keyed by index", async () => {
    const list = (ids: string[]) => (
      <>
        {ids.map((id, index) => (
          <Counter key={index} id={id} />
        ))}
      </>
    );
    const view = render(list(["a", "b", "c"]));
    fireEvent.click(view.getByTestId("b"));
    await waitFor(() => expect(view.getByTestId("b").textContent).toBe("1"));

    view.rerender(list(["b", "c"]));
    expect(view.getByTestId("b").textContent).toBe("1");
    expect(view.getByTestId("c").textContent).toBe("0");
    fireEvent.click(view.getByTestId("b"));
    await waitFor(() => expect(view.getByTestId("b").textContent).toBe("2"));

    view.rerender(list(["c", "b"]));
    expect(view.getByTestId("b").textContent).toBe("2");
    expect(view.getByTestId("c").textContent).toBe("0");
  });

  it("keeps working when the component renders a different root node", async () => {
    const Task = withSharedState(
      { id: "task", defaultData: { done: false }, standalone: true },
      ({ data, setData }) =>
        data.done ? (
          <s data-testid="task" onClick={() => setData({ done: false })} />
        ) : (
          <b data-testid="task" onClick={() => setData({ done: true })} />
        ),
    );
    const view = render(<Task />);
    for (const tagName of ["S", "B", "S"]) {
      fireEvent.click(view.getByTestId("task"));
      await waitFor(() =>
        expect(view.getByTestId("task").tagName).toBe(tagName),
      );
    }
  });

  it("frees the old id when a root node is replaced as a sibling takes it", async () => {
    const Task = withSharedState(
      ({ id }: { id: string }) => ({
        id,
        defaultData: { on: false },
        standalone: true,
      }),
      ({ data }, { id, as: Tag }: { id: string; as: "b" | "s" }) => (
        <Tag id={id}>{String(data.on)}</Tag>
      ),
    );
    const view = render(
      <>
        {null}
        <Task key="a" id="one" as="b" />
      </>,
    );
    view.rerender(
      <>
        <Task key="b" id="one" as="b" />
        <Task key="a" id="two" as="s" />
      </>,
    );
    for (const id of ["one", "two"]) {
      expect(elementHandlers.get(TagType.CanPlay)?.get(id)?.element).toBe(
        document.getElementById(id),
      );
    }
  });

  it("keeps the toggled class when the child's className changes", async () => {
    const lamp = (className: string) => (
      <CanToggleElement standalone>
        <div id="lamp" data-testid="lamp" className={className} />
      </CanToggleElement>
    );
    const view = render(lamp("small"));
    fireEvent.click(view.getByTestId("lamp"));
    await waitFor(() =>
      expect(view.getByTestId("lamp").classList).toContain("toggled"),
    );

    view.rerender(lamp("large"));
    expect(view.getByTestId("lamp").classList).toContain("large");
    expect(view.getByTestId("lamp").classList).toContain("toggled");
  });

  it("fills refs the child already has", () => {
    const objectRef = React.createRef<HTMLDivElement>();
    const callbackRef = vi.fn();
    const cards = () => (
      <>
        <CanMoveElement standalone>
          <div id="object-ref" ref={objectRef} />
        </CanMoveElement>
        <CanMoveElement standalone>
          <div id="callback-ref" ref={callbackRef} />
        </CanMoveElement>
      </>
    );
    const view = render(cards());
    view.rerender(cards());

    expect(objectRef.current?.id).toBe("object-ref");
    expect(callbackRef).toHaveBeenCalledTimes(1);
    expect(callbackRef.mock.calls[0][0].id).toBe("callback-ref");
    expect(
      elementHandlers.get(TagType.CanMove)?.get("object-ref")?.element,
    ).toBe(objectRef.current);

    view.unmount();
    expect(objectRef.current).toBeNull();
    expect(callbackRef).toHaveBeenLastCalledWith(null);
  });

  // React puts a controlled input's old value back when an event ends without
  // new state, and the caret goes to the end with it.
  it("updates a focused controlled input before its event ends", async () => {
    const Title = withSharedState(
      { id: "title", defaultData: { text: "" }, standalone: true },
      ({ data, setData }) => (
        <input
          data-testid="title"
          value={data.text}
          onChange={(event) =>
            setData((draft) => {
              draft.text = event.target.value;
            })
          }
        />
      ),
    );
    function Note() {
      const [note, setNote] = usePageData("note", "");
      return (
        <input
          data-testid="note"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      );
    }
    const view = render(
      <PlayProvider>
        <Title />
        <Note />
      </PlayProvider>,
    );
    await act(async () => {
      await playhtml.ready;
    });
    for (const testId of ["title", "note"]) {
      const input = view.getByTestId(testId) as HTMLInputElement;
      input.focus();
      fireEvent.input(input, { target: { value: "hello" } });
      expect(input.value, testId).toBe("hello");
    }
  });

  it("shows a duplicate trigger once its template mounts", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    function Stamp({ loaded }: { loaded: boolean }) {
      const template = React.useRef<HTMLDivElement>(null);
      return (
        <PlayProvider>
          {loaded && <div ref={template} id="stamp-template" />}
          <CanDuplicateElement elementToDuplicate={template}>
            <button id="stamp">stamp</button>
          </CanDuplicateElement>
        </PlayProvider>
      );
    }
    const view = render(<Stamp loaded={false} />);
    expect(view.queryByText("stamp")).toBeNull();
    view.rerender(<Stamp loaded />);
    expect(view.getByText("stamp").getAttribute("can-duplicate")).toBe(
      "stamp-template",
    );
    errorSpy.mockRestore();
  });

  it("shows a duplicate trigger when only the template re-renders", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const template = React.createRef<HTMLDivElement>();
    let load = () => {};
    function LateTemplate() {
      const [loaded, setLoaded] = React.useState(false);
      load = () => setLoaded(true);
      return loaded ? <div ref={template} id="late-template" /> : null;
    }
    const view = render(
      <PlayProvider>
        <LateTemplate />
        <CanDuplicateElement
          elementToDuplicate={template as React.RefObject<HTMLElement>}
        >
          <button id="late-stamp">stamp</button>
        </CanDuplicateElement>
      </PlayProvider>,
    );
    expect(view.queryByText("stamp")).toBeNull();
    act(() => load());
    const trigger = await view.findByText("stamp");
    expect(trigger.getAttribute("can-duplicate")).toBe("late-template");
    errorSpy.mockRestore();
  });
});

describe("usePageData during navigation", () => {
  const originalPath = window.location.pathname + window.location.search;

  beforeEach(async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    await resetPlayHTML();
    document.body.innerHTML = "";
    history.replaceState(null, "", "/page-data-a");
    await playhtml.init({});
  });

  afterEach(async () => {
    cleanup();
    history.replaceState(null, "", originalPath);
    await resetPlayHTML();
  });

  it("waits for the next room when a page mounts as its room starts loading", async () => {
    function Visits({ name }: { name: string }) {
      const [visits, setVisits] = usePageData(name, 0);
      return (
        <button data-testid={name} onClick={() => setVisits((n) => n + 1)}>
          {visits}
        </button>
      );
    }
    // Next.js changes the URL while committing the next page.
    function NextPage() {
      React.useInsertionEffect(() => {
        history.replaceState(null, "", "/page-data-b");
        void playhtml.handleNavigation();
      }, []);
      return <Visits name="visits-b" />;
    }
    const view = render(
      <PlayProvider>
        <Visits name="visits-a" />
      </PlayProvider>,
    );
    view.rerender(
      <PlayProvider>
        <NextPage />
      </PlayProvider>,
    );
    await act(async () => {
      await playhtml.ready;
    });
    fireEvent.click(view.getByTestId("visits-b"));
    await waitFor(() =>
      expect(view.getByTestId("visits-b").textContent).toBe("1"),
    );
  });
});

describe("usePresenceRoom navigation readiness", () => {
  const originalPath = window.location.pathname + window.location.search;

  beforeEach(async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    (globalThis as any).PLAYHTML_TEST_PROVIDER_THROW = false;
    (globalThis as any).PLAYHTML_TEST_PROVIDERS = [];
    await resetPlayHTML();
    document.body.innerHTML = "";
    history.replaceState(null, "", "/presence-room-a");
    await playhtml.init({});
  });

  afterEach(async () => {
    cleanup();
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    history.replaceState(null, "", originalPath);
    await resetPlayHTML();
    document.body.innerHTML = "";
  });

  it("recovers when the provider remounts while the next page is syncing", async () => {
    function RoomStatus() {
      const room = usePresenceRoom("chat");
      return <div data-testid="room">{room ? "ready" : "loading"}</div>;
    }

    const firstRender = render(
      <PlayProvider>
        <RoomStatus />
      </PlayProvider>,
    );
    await waitFor(() => {
      expect(firstRender.getByTestId("room").textContent).toBe("ready");
    });

    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = true;
    history.replaceState(null, "", "/presence-room-b");

    let navigation!: Promise<void>;
    act(() => {
      navigation = playhtml.handleNavigation();
    });
    firstRender.unmount();

    const secondRender = render(
      <PlayProvider>
        <RoomStatus />
      </PlayProvider>,
    );
    expect(secondRender.getByTestId("room").textContent).toBe("loading");

    const providers = (globalThis as any).PLAYHTML_TEST_PROVIDERS as Array<{
      emit: (type: string, value: boolean) => void;
    }>;
    act(() => {
      providers.at(-1)?.emit("sync", true);
    });
    await act(async () => {
      await navigation;
    });

    await waitFor(() => {
      expect(secondRender.getByTestId("room").textContent).toBe("ready");
    });
  });
});
