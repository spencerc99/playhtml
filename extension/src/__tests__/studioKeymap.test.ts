// ABOUTME: Tests which studio command each key press invokes.
// ABOUTME: Guards that typing is never interrupted and modes own their keys.

import { describe, expect, it, vi } from "vitest";
import {
  RESERVED_ACCELERATORS,
  isTypingTarget,
  releaseTypingFocus,
  studioCommandFor,
  STUDIO_SHORTCUTS,
  type KeyEventShape,
  type KeymapContext,
} from "../entrypoints/scraps/studioKeymap";

function press(
  key: string,
  overrides: Partial<KeyEventShape> = {},
): KeyEventShape {
  return {
    key,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    target: null,
    ...overrides,
  };
}

const IDLE: KeymapContext = {
  mode: "idle",
  hasSelection: true,
  multiple: false,
  hasClipboard: false,
};

describe("isTypingTarget", () => {
  it("does not count a slider or a tick box, which only keep focus", () => {
    const slider = { tagName: "INPUT", type: "range" };
    const tick = { tagName: "INPUT", type: "checkbox" };
    expect(isTypingTarget(press("a", { target: slider }))).toBe(false);
    expect(isTypingTarget(press("a", { target: tick }))).toBe(false);
    expect(
      isTypingTarget(press("a", { target: { tagName: "INPUT", type: "text" } })),
    ).toBe(true);
    const tuning = { ...IDLE, mode: "cutout" as const };
    expect(
      studioCommandFor(press("Escape", { target: slider }), tuning),
    ).toEqual({ kind: "cancel" });
    expect(studioCommandFor(press("Enter", { target: slider }), tuning)).toEqual(
      { kind: "confirm" },
    );
    expect(
      studioCommandFor(press("z", { ctrlKey: true, target: slider }), tuning),
    ).toEqual({ kind: "undo" });
    // The arrows still move the slider.
    expect(
      studioCommandFor(press("ArrowLeft", { target: slider }), IDLE),
    ).toBeNull();
  });

  it("recognizes the fields a person types into", () => {
    expect(isTypingTarget(press("a", { target: { tagName: "INPUT" } }))).toBe(
      true,
    );
    expect(
      isTypingTarget(press("a", { target: { tagName: "TEXTAREA" } })),
    ).toBe(true);
    expect(
      isTypingTarget(press("a", { target: { isContentEditable: true } })),
    ).toBe(true);
  });

  it("does not treat the frame or a button as typing", () => {
    expect(isTypingTarget(press("a", { target: { tagName: "DIV" } }))).toBe(
      false,
    );
    expect(isTypingTarget(press("a", { target: { tagName: "BUTTON" } }))).toBe(
      false,
    );
  });
});

describe("shortcuts while typing", () => {
  it("never fires a command from inside the title field", () => {
    const typing = { target: { tagName: "INPUT" } };
    for (const key of ["r", "s", "c", "b", "Backspace", "Escape", "Tab"]) {
      expect(studioCommandFor(press(key, typing), IDLE)).toBeNull();
    }
    expect(
      studioCommandFor(press("z", { ...typing, metaKey: true }), IDLE),
    ).toBeNull();
    expect(
      studioCommandFor(press("ArrowLeft", typing), IDLE),
    ).toBeNull();
  });
});

describe("controls that own their keys", () => {
  it("leaves every key but undo and redo to a control marked as owning them", () => {
    const owned = {
      target: {
        tagName: "BUTTON",
        closest: (selector: string) =>
          selector === "[data-owns-keys]" ? {} : null,
      },
    };
    for (const key of ["\\", "Enter", "Tab", "Escape", "r", "Backspace"]) {
      expect(studioCommandFor(press(key, owned), IDLE)).toBeNull();
    }
    expect(
      studioCommandFor(press("Escape", owned), { ...IDLE, mode: "crop" }),
    ).toBeNull();
  });

  it("still answers a button that does not own its keys", () => {
    const plain = { target: { tagName: "BUTTON", closest: () => null } };
    expect(studioCommandFor(press("\\", plain), IDLE)).toEqual({
      kind: "toggleDrawer",
    });
  });

  // The browser's own undo would reach back into the last text typed, such
  // as the drawer's search, so the studio keeps undo even from a filter chip.
  it("still takes undo and redo from a control that owns its keys", () => {
    const chip = {
      tagName: "BUTTON",
      closest: (selector: string) =>
        selector === "[data-owns-keys]" ? {} : null,
    };
    expect(
      studioCommandFor(press("z", { metaKey: true, target: chip }), IDLE),
    ).toEqual({ kind: "undo" });
    expect(
      studioCommandFor(
        press("z", { metaKey: true, shiftKey: true, target: chip }),
        IDLE,
      ),
    ).toEqual({ kind: "redo" });
  });

  it("leaves undo to a text field inside a control that owns its keys", () => {
    const field = {
      tagName: "INPUT",
      closest: (selector: string) =>
        selector === "[data-owns-keys]" ? {} : null,
    };
    expect(
      studioCommandFor(press("z", { metaKey: true, target: field }), IDLE),
    ).toBeNull();
  });
});

describe("modal transforms", () => {
  it("starts rotate and scale on their own keys", () => {
    expect(studioCommandFor(press("r"), IDLE)).toEqual({ kind: "beginRotate" });
    expect(studioCommandFor(press("s"), IDLE)).toEqual({ kind: "beginScale" });
  });

  it("needs a selection to start", () => {
    const empty = { ...IDLE, hasSelection: false };
    expect(studioCommandFor(press("r"), empty)).toBeNull();
    expect(studioCommandFor(press("s"), empty)).toBeNull();
  });

  it("lets only confirm and cancel through while transforming", () => {
    const rotating: KeymapContext = { ...IDLE, mode: "rotate" };
    expect(studioCommandFor(press("Enter"), rotating)).toEqual({
      kind: "confirm",
    });
    expect(studioCommandFor(press("Escape"), rotating)).toEqual({
      kind: "cancel",
    });
    expect(studioCommandFor(press("r"), rotating)).toBeNull();
    expect(studioCommandFor(press("Backspace"), rotating)).toBeNull();
  });

  // The studio finishes the running session before it steps. A press left to
  // the browser would undo the last text typed, such as the drawer's search.
  it("claims undo and redo while a session is running", () => {
    for (const mode of ["crop", "cutout", "rotate", "scale"] as const) {
      const running: KeymapContext = { ...IDLE, mode };
      expect(
        studioCommandFor(press("z", { metaKey: true }), running),
        `${mode} cmd+z`,
      ).toEqual({ kind: "undo" });
      expect(
        studioCommandFor(press("z", { ctrlKey: true }), running),
        `${mode} ctrl+z`,
      ).toEqual({ kind: "undo" });
      expect(
        studioCommandFor(press("Z", { metaKey: true, shiftKey: true }), running),
        `${mode} cmd+shift+z`,
      ).toEqual({ kind: "redo" });
      expect(
        studioCommandFor(press("y", { ctrlKey: true }), running),
        `${mode} ctrl+y`,
      ).toEqual({ kind: "redo" });
    }
  });

  it("leaves the shift key alone while rotating so snapping can read it", () => {
    expect(
      studioCommandFor(press("Shift"), { ...IDLE, mode: "rotate" }),
    ).toBeNull();
  });
});

describe("crop", () => {
  it("enters crop from C or Enter", () => {
    expect(studioCommandFor(press("c"), IDLE)).toEqual({ kind: "enterCrop" });
    expect(studioCommandFor(press("Enter"), IDLE)).toEqual({
      kind: "enterCrop",
    });
  });

  it("confirms and cancels while cropping", () => {
    const cropping: KeymapContext = { ...IDLE, mode: "crop" };
    expect(studioCommandFor(press("Enter"), cropping)).toEqual({
      kind: "confirm",
    });
    expect(studioCommandFor(press("Escape"), cropping)).toEqual({
      kind: "cancel",
    });
    expect(studioCommandFor(press("c"), cropping)).toBeNull();
  });

  it("lets the cutout's edge control own the keys until it is done", () => {
    const cuttingOut: KeymapContext = { ...IDLE, mode: "cutout" };
    expect(studioCommandFor(press("Enter"), cuttingOut)).toEqual({
      kind: "confirm",
    });
    expect(studioCommandFor(press("Escape"), cuttingOut)).toEqual({
      kind: "cancel",
    });
    // Nothing else may open a second tool over the edge control.
    expect(studioCommandFor(press("c"), cuttingOut)).toBeNull();
    expect(studioCommandFor(press("b"), cuttingOut)).toBeNull();
    expect(studioCommandFor(press("Delete"), cuttingOut)).toBeNull();
  });
});

describe("ordering", () => {
  it("maps the bare brackets to stacking moves", () => {
    expect(
      studioCommandFor(press("]", { code: "BracketRight" }), IDLE),
    ).toEqual({ kind: "order", to: "forward" });
    expect(studioCommandFor(press("[", { code: "BracketLeft" }), IDLE)).toEqual(
      { kind: "order", to: "backward" },
    );
  });

  it("still reads the bracket when shift rewrites it to a brace", () => {
    // Shift+[ prints "{", so matching on the character alone would miss.
    expect(
      studioCommandFor(
        press("}", { shiftKey: true, code: "BracketRight" }),
        IDLE,
      ),
    ).toEqual({ kind: "order", to: "front" });
    expect(
      studioCommandFor(
        press("{", { shiftKey: true, code: "BracketLeft" }),
        IDLE,
      ),
    ).toEqual({ kind: "order", to: "back" });
  });

  it("falls back to the character when no physical key is reported", () => {
    expect(studioCommandFor(press("]"), IDLE)).toEqual({
      kind: "order",
      to: "forward",
    });
  });

  it("never claims the accelerator brackets, which the browser keeps", () => {
    // Cmd+Shift+[ switches tabs and cannot be intercepted; Cmd+[ goes back.
    for (const held of [
      { metaKey: true },
      { ctrlKey: true },
      { metaKey: true, shiftKey: true },
      { ctrlKey: true, shiftKey: true },
    ]) {
      expect(
        studioCommandFor(press("]", { ...held, code: "BracketRight" }), IDLE),
      ).toBeNull();
      expect(
        studioCommandFor(press("[", { ...held, code: "BracketLeft" }), IDLE),
      ).toBeNull();
    }
  });

  it("does nothing without a selection", () => {
    expect(
      studioCommandFor(press("]", { code: "BracketRight" }), {
        ...IDLE,
        hasSelection: false,
      }),
    ).toBeNull();
  });
});

/**
 * A press as a US keyboard reports it: shift changes the printed character of
 * a digit or a bracket, while the physical key stays the same.
 */
function physicalPress(
  base: string,
  overrides: Partial<KeyEventShape> = {},
): KeyEventShape {
  const shifted: Record<string, string> = {
    "1": "!", "2": "@", "3": "#", "4": "$", "5": "%",
    "6": "^", "7": "&", "8": "*", "9": "(", "[": "{", "]": "}",
  };
  const codes: Record<string, string> = {
    "[": "BracketLeft",
    "]": "BracketRight",
    Tab: "Tab",
    PageUp: "PageUp",
    PageDown: "PageDown",
  };
  const code = /^[0-9]$/.test(base)
    ? `Digit${base}`
    : /^[a-z]$/.test(base)
      ? `Key${base.toUpperCase()}`
      : codes[base];
  const key = overrides.shiftKey
    ? (shifted[base] ?? (base.length === 1 ? base.toUpperCase() : base))
    : base;
  return press(key, { code, ...overrides });
}

/**
 * Every accelerator an event names, in the form the reserved list uses, or an
 * empty list when the event is a bare key the browser does not claim. "accel"
 * is cmd on a Mac and ctrl elsewhere, so a press with ctrl held names both its
 * "accel" form and its "ctrl" form, the latter for shortcuts such as ctrl+tab
 * that use ctrl on every platform.
 */
function acceleratorNames(event: KeyEventShape): string[] {
  if (!event.metaKey && !event.ctrlKey) return [];
  const rest: string[] = [];
  if (event.shiftKey) rest.push("shift");
  if (event.altKey) rest.push("alt");
  rest.push(acceleratorKey(event));
  const names = [["accel", ...rest].join("+")];
  if (event.ctrlKey) names.push(["ctrl", ...rest].join("+"));
  return names;
}

/**
 * The physical keys the reserved list names by their unshifted character.
 * Shift turns `[` into `{` and `1` into `!`, so these are read from the key's
 * position; letters are read from the printed character, so they follow the
 * keyboard layout the way the browser's own shortcuts do.
 */
const CODE_KEYS: Record<string, string> = {
  BracketLeft: "[",
  BracketRight: "]",
  ...Object.fromEntries(
    Array.from({ length: 10 }, (_, digit) => [`Digit${digit}`, String(digit)]),
  ),
};

function acceleratorKey(event: KeyEventShape): string {
  const fromCode = event.code ? CODE_KEYS[event.code] : undefined;
  return fromCode ?? event.key.toLowerCase();
}

/** Whether an event is one of the accelerators the browser keeps for itself. */
function isReservedAccelerator(event: KeyEventShape): boolean {
  return acceleratorNames(event).some((name) =>
    RESERVED_ACCELERATORS.includes(name),
  );
}

describe("reserved accelerators", () => {
  /** Every accelerator the studio could plausibly be asked about. */
  const letters = "abcdefghijklmnopqrstuvwxyz".split("");
  const digits = "123456789".split("");

  it("claims none of the combinations the browser keeps for itself", () => {
    const contexts = [
      IDLE,
      { ...IDLE, hasClipboard: true },
      { ...IDLE, hasSelection: false },
    ];
    const checked = new Set<string>();
    const keys = [...letters, ...digits, "[", "]", "Tab", "PageUp", "PageDown"];
    for (const key of keys) {
      for (const shiftKey of [false, true]) {
        for (const held of [{ metaKey: true }, { ctrlKey: true }]) {
          const event = physicalPress(key, { ...held, shiftKey });
          if (!isReservedAccelerator(event)) continue;
          for (const name of acceleratorNames(event)) checked.add(name);
          for (const context of contexts) {
            expect(
              studioCommandFor(event, context),
              `${acceleratorNames(event).join(" / ")} is reserved by the browser and must not be bound`,
            ).toBeNull();
          }
        }
      }
    }
    // Every reserved accelerator is actually reached by a press above.
    for (const reserved of RESERVED_ACCELERATORS) {
      expect(checked, `${reserved} was never exercised`).toContain(reserved);
    }
  });

  it("names an accelerator the way the reserved list spells it", () => {
    expect(acceleratorNames(press("w", { metaKey: true }))).toEqual([
      "accel+w",
    ]);
    expect(
      acceleratorNames(press("t", { ctrlKey: true, shiftKey: true })),
    ).toEqual(["accel+shift+t", "ctrl+shift+t"]);
    expect(acceleratorNames(press("r"))).toEqual([]);
  });

  it("lists the combinations that cannot be intercepted at all", () => {
    for (const reserved of [
      "accel+w",
      "accel+t",
      "accel+n",
      "accel+q",
      "accel+shift+[",
      "accel+shift+]",
    ]) {
      expect(RESERVED_ACCELERATORS).toContain(reserved);
    }
  });
});

describe("nudging", () => {
  it("moves one frame unit per arrow", () => {
    expect(studioCommandFor(press("ArrowLeft"), IDLE)).toEqual({
      kind: "nudge",
      dx: -1,
      dy: 0,
    });
    expect(studioCommandFor(press("ArrowDown"), IDLE)).toEqual({
      kind: "nudge",
      dx: 0,
      dy: 1,
    });
  });

  it("moves ten with shift held", () => {
    expect(studioCommandFor(press("ArrowRight", { shiftKey: true }), IDLE)).toEqual(
      { kind: "nudge", dx: 10, dy: 0 },
    );
  });

  it("leaves arrows to the page when nothing is selected", () => {
    expect(
      studioCommandFor(press("ArrowUp"), { ...IDLE, hasSelection: false }),
    ).toBeNull();
  });
});

describe("edit commands", () => {
  it("duplicates, copies and pastes on their accelerators", () => {
    expect(studioCommandFor(press("d", { metaKey: true }), IDLE)).toEqual({
      kind: "duplicate",
    });
    expect(studioCommandFor(press("c", { metaKey: true }), IDLE)).toEqual({
      kind: "copy",
    });
    expect(
      studioCommandFor(press("v", { metaKey: true }), {
        ...IDLE,
        hasClipboard: true,
      }),
    ).toEqual({ kind: "paste" });
  });

  it("does not paste an empty clipboard", () => {
    expect(studioCommandFor(press("v", { metaKey: true }), IDLE)).toBeNull();
  });

  it("undoes and redoes", () => {
    expect(studioCommandFor(press("z", { metaKey: true }), IDLE)).toEqual({
      kind: "undo",
    });
    expect(
      studioCommandFor(press("z", { metaKey: true, shiftKey: true }), IDLE),
    ).toEqual({ kind: "redo" });
    expect(studioCommandFor(press("y", { ctrlKey: true }), IDLE)).toEqual({
      kind: "redo",
    });
  });

  it("undoes even with nothing selected", () => {
    expect(
      studioCommandFor(press("z", { metaKey: true }), {
        ...IDLE,
        hasSelection: false,
      }),
    ).toEqual({ kind: "undo" });
  });
});

describe("selection", () => {
  it("steps through pieces with tab", () => {
    expect(studioCommandFor(press("Tab"), IDLE)).toEqual({
      kind: "selectNext",
    });
    expect(studioCommandFor(press("Tab", { shiftKey: true }), IDLE)).toEqual({
      kind: "selectPrevious",
    });
  });

  it("deselects on escape when nothing else is running", () => {
    expect(studioCommandFor(press("Escape"), IDLE)).toEqual({
      kind: "deselect",
    });
  });

  it("removes the selected piece", () => {
    expect(studioCommandFor(press("Backspace"), IDLE)).toEqual({
      kind: "delete",
    });
    expect(studioCommandFor(press("Delete"), IDLE)).toEqual({ kind: "delete" });
  });
});

describe("keys the studio does not own", () => {
  it("leaves unrelated accelerators to the browser", () => {
    for (const key of ["f", "p", "t", "w", "l", "n"]) {
      expect(
        studioCommandFor(press(key, { metaKey: true }), IDLE),
      ).toBeNull();
    }
  });

  it("leaves plain typing keys alone", () => {
    for (const key of ["a", "q", "z", "1", " "]) {
      expect(studioCommandFor(press(key), IDLE)).toBeNull();
    }
  });

  it("leaves alt combinations alone", () => {
    expect(studioCommandFor(press("r", { altKey: true }), IDLE)).toBeNull();
  });
});

describe("flipping", () => {
  it("flips across on H and down on V", () => {
    expect(studioCommandFor(press("h"), IDLE)).toEqual({
      kind: "flip",
      axis: "x",
    });
    expect(studioCommandFor(press("v"), IDLE)).toEqual({
      kind: "flip",
      axis: "y",
    });
  });

  it("does not collide with paste, which needs the accelerator", () => {
    expect(
      studioCommandFor(press("v", { metaKey: true }), {
        ...IDLE,
        hasClipboard: true,
      }),
    ).toEqual({ kind: "paste" });
  });

  it("needs a piece to flip", () => {
    const empty = { ...IDLE, hasSelection: false };
    expect(studioCommandFor(press("h"), empty)).toBeNull();
    expect(studioCommandFor(press("v"), empty)).toBeNull();
  });
});

describe("the drawer", () => {
  it("tucks away on the backslash", () => {
    expect(studioCommandFor(press("\\"), IDLE)).toEqual({
      kind: "toggleDrawer",
    });
  });

  it("works with nothing selected", () => {
    expect(
      studioCommandFor(press("\\"), { ...IDLE, hasSelection: false }),
    ).toEqual({ kind: "toggleDrawer" });
  });
});

describe("cutout", () => {
  it("starts a cutout on its own key", () => {
    expect(studioCommandFor(press("b"), IDLE)).toEqual({ kind: "cutout" });
  });
});

describe("turning the collage over", () => {
  const BACK: KeymapContext = { ...IDLE, mode: "back" };

  it("turns over on a bare T, with or without a piece in hand", () => {
    expect(studioCommandFor(press("t"), IDLE)).toEqual({ kind: "turnOver" });
    expect(
      studioCommandFor(press("t"), { ...IDLE, hasSelection: false }),
    ).toEqual({ kind: "turnOver" });
    expect(studioCommandFor(press("T", { shiftKey: true }), IDLE)).toBeNull();
  });

  it("turns face up again on T or escape", () => {
    expect(studioCommandFor(press("t"), BACK)).toEqual({ kind: "turnOver" });
    expect(studioCommandFor(press("Escape"), BACK)).toEqual({
      kind: "turnOver",
    });
  });

  it("reaches no piece while turned over", () => {
    for (const key of [
      "Delete",
      "Backspace",
      "Enter",
      "ArrowLeft",
      "Tab",
      "c",
      "r",
      "s",
      "b",
      "h",
      "v",
      ",",
      ".",
      "]",
      "\\",
    ]) {
      expect(studioCommandFor(press(key), BACK), key).toBeNull();
    }
    // Undo and redo are withheld from the browser, so they cannot reach
    // back into a field, but they change nothing while the back is read.
    for (const key of ["z", "y"]) {
      expect(
        studioCommandFor(press(key, { metaKey: true }), BACK),
        `cmd+${key}`,
      ).toEqual({ kind: "withhold" });
    }
    for (const key of ["d", "c", "v"]) {
      expect(
        studioCommandFor(press(key, { metaKey: true }), {
          ...BACK,
          hasClipboard: true,
        }),
        `cmd+${key}`,
      ).toBeNull();
    }
    expect(studioCommandFor(press("?"), BACK)).toEqual({ kind: "showKeys" });
  });

  it("leaves T alone while a crop or a transform owns the keys", () => {
    for (const mode of ["crop", "rotate", "scale"] as const) {
      expect(studioCommandFor(press("t"), { ...IDLE, mode })).toBeNull();
    }
  });

  it("is listed in the shortcut list", () => {
    const entries = STUDIO_SHORTCUTS.flatMap((group) => group.entries);
    expect(entries.some((entry) => entry.keys === "T")).toBe(true);
  });
});

describe("the shortcut list", () => {
  it("documents every group without repeating a key line", () => {
    const lines = STUDIO_SHORTCUTS.flatMap((group) =>
      group.entries.map((entry) => entry.keys),
    );
    expect(new Set(lines).size).toBe(lines.length);
    expect(STUDIO_SHORTCUTS.length).toBeGreaterThan(0);
  });

  it("carries no emoji", () => {
    const text = JSON.stringify(STUDIO_SHORTCUTS);
    expect(/\p{Extended_Pictographic}/u.test(text)).toBe(false);
  });
});

describe("several pieces in hand", () => {
  const SEVERAL: KeymapContext = { ...IDLE, multiple: true };

  it("selects every piece with cmd or ctrl + A", () => {
    expect(studioCommandFor(press("a", { metaKey: true }), IDLE)).toEqual({
      kind: "selectAll",
    });
    expect(
      studioCommandFor(press("a", { ctrlKey: true }), {
        ...IDLE,
        hasSelection: false,
      }),
    ).toEqual({ kind: "selectAll" });
  });

  it("leaves select-all to a field being typed in", () => {
    expect(
      studioCommandFor(
        press("a", { metaKey: true, target: { tagName: "INPUT" } }),
        IDLE,
      ),
    ).toBeNull();
  });

  it("keeps crop and cut-out for one picture at a time", () => {
    expect(studioCommandFor(press("c"), SEVERAL)).toBeNull();
    expect(studioCommandFor(press("Enter"), SEVERAL)).toBeNull();
    expect(studioCommandFor(press("b"), SEVERAL)).toBeNull();
  });

  it("turns, scales, flips, nudges, restacks and removes them all", () => {
    expect(studioCommandFor(press("r"), SEVERAL)).toEqual({ kind: "beginRotate" });
    expect(studioCommandFor(press("s"), SEVERAL)).toEqual({ kind: "beginScale" });
    expect(studioCommandFor(press("h"), SEVERAL)).toEqual({
      kind: "flip",
      axis: "x",
    });
    expect(studioCommandFor(press("ArrowLeft"), SEVERAL)).toEqual({
      kind: "nudge",
      dx: -1,
      dy: 0,
    });
    expect(
      studioCommandFor(press("]", { code: "BracketRight" }), SEVERAL),
    ).toEqual({ kind: "order", to: "forward" });
    expect(studioCommandFor(press("Delete"), SEVERAL)).toEqual({
      kind: "delete",
    });
    expect(studioCommandFor(press("d", { metaKey: true }), SEVERAL)).toEqual({
      kind: "duplicate",
    });
  });
});

describe("turning from a text field to the collage", () => {
  function field(tagName: string) {
    const blur = vi.fn();
    return { el: { tagName, blur } as unknown as Element & { blur: () => void }, blur };
  }

  it("puts down the drawer's search when a scrap is placed with focus still in it", () => {
    const search = field("INPUT");
    expect(releaseTypingFocus(search.el)).toBe(true);
    expect(search.blur).toHaveBeenCalledOnce();
  });

  it("puts down a focused field when the collage is pressed", () => {
    const search = field("INPUT");
    expect(releaseTypingFocus(search.el, { tagName: "DIV" })).toBe(true);
    expect(search.blur).toHaveBeenCalledOnce();
  });

  it("leaves a field alone when the press lands on a field", () => {
    const title = field("INPUT");
    expect(releaseTypingFocus(title.el, title.el as never)).toBe(false);
    expect(releaseTypingFocus(title.el, { tagName: "TEXTAREA" })).toBe(false);
    expect(title.blur).not.toHaveBeenCalled();
  });

  it("leaves focus on a button or the page alone", () => {
    const button = field("BUTTON");
    expect(releaseTypingFocus(button.el)).toBe(false);
    expect(button.blur).not.toHaveBeenCalled();
    expect(releaseTypingFocus(null)).toBe(false);
  });
});
