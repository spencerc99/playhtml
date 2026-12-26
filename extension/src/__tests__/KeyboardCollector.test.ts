// ABOUTME: Tests for KeyboardCollector privacy and emission behavior.
// ABOUTME: Ensures captured typing stays inside the extension collector pipeline.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import browser from "webextension-polyfill";
import { KeyboardCollector } from "../collectors/KeyboardCollector";
import type { KeyboardEventData } from "../collectors/types";

describe("KeyboardCollector", () => {
  let storageChangeListener: {
    addListener: ReturnType<typeof vi.fn>;
    removeListener: ReturnType<typeof vi.fn>;
  };

  function appendInput(): HTMLInputElement {
    const input = document.createElement("input");
    input.id = "message";
    input.getBoundingClientRect = () =>
      ({
        left: 10,
        top: 20,
        width: 200,
        height: 40,
        right: 210,
        bottom: 60,
        x: 10,
        y: 20,
        toJSON: () => ({}),
      }) as DOMRect;
    document.body.appendChild(input);
    return input;
  }

  function insertText(input: HTMLInputElement, value: string, data: string): void {
    input.value = value;
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data,
      }),
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    storageChangeListener = {
      addListener: vi.fn(),
      removeListener: vi.fn(),
    };
    (browser.storage as any).onChanged = storageChangeListener;
    document.body.innerHTML = "";
    vi.spyOn(window, "getComputedStyle").mockReturnValue({
      backgroundColor: "rgb(255, 255, 255)",
      borderStyle: "solid",
      borderTopLeftRadius: "4px",
    } as CSSStyleDeclaration);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("emits typing data without posting it to the page window", async () => {
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const postMessageSpy = vi.spyOn(window, "postMessage");
    const input = appendInput();

    collector.enable();
    input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    insertText(input, "h", "h");

    await vi.advanceTimersByTimeAsync(5_000);

    expect(emitted).toHaveLength(1);
    expect(postMessageSpy).not.toHaveBeenCalled();

    collector.disable();
  });

  it("emits a pending typing sequence after the input blurs", async () => {
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const input = appendInput();

    collector.enable();
    input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    insertText(input, "h", "h");
    input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

    await vi.advanceTimersByTimeAsync(5_000);

    expect(emitted).toHaveLength(1);

    collector.disable();
  });

  it("accumulates typing when the same input regains focus before debouncing", async () => {
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const input = appendInput();

    collector.enable();
    input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    insertText(input, "h", "h");
    input.dispatchEvent(new FocusEvent("blur", { bubbles: true }));

    await vi.advanceTimersByTimeAsync(4_000);

    input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    insertText(input, "hi", "i");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(emitted).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(4_000);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].sequence).toHaveLength(1);
    expect(emitted[0].sequence?.[0].action).toBe("type");
    expect(emitted[0].sequence?.[0].text).toHaveLength(2);

    collector.disable();
  });

  it("records each typing burst while the same field stays focused", async () => {
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const input = appendInput();
    collector.enable();
    input.focus();

    insertText(input, "one", "one");
    await vi.advanceTimersByTimeAsync(5_000);
    insertText(input, "onetwo", "two");
    await vi.advanceTimersByTimeAsync(5_000);
    insertText(input, "onetwothree", "three");
    collector.disable();

    expect(emitted).toHaveLength(3);
    expect(emitted.map((event) => event.t)).toEqual([
      "#message", "#message", "#message",
    ]);
    expect(emitted.map((event) => event.sequence?.[0].text)).toEqual([
      "███", "███", "█████",
    ]);
  });

  it("keeps typing associated with its field after an idle flush", async () => {
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const first = appendInput();
    const second = appendInput();
    second.id = "reply";
    collector.enable();
    first.focus();

    insertText(first, "one", "one");
    await vi.advanceTimersByTimeAsync(5_000);
    insertText(first, "onetwo", "two");
    second.focus();
    insertText(second, "reply", "reply");
    second.blur();
    await vi.advanceTimersByTimeAsync(5_000);
    collector.disable();

    expect(emitted).toHaveLength(3);
    expect(emitted.map((event) => event.t)).toEqual([
      "#message", "#message", "#reply",
    ]);
    expect(emitted.map((event) => event.sequence?.[0].text)).toEqual([
      "███", "███", "█████",
    ]);
  });

  describe("sensitive fields", () => {
    async function typeInto(prepare: (input: HTMLInputElement) => void) {
      vi.mocked(browser.storage.local.get).mockImplementation(async (keys) =>
        (keys as string[]).includes("collection_keyboard_privacy_level")
          ? { collection_keyboard_privacy_level: 100 }
          : {},
      );
      const collector = new KeyboardCollector();
      const emitted: KeyboardEventData[] = [];
      collector.setEmitCallback((event) => {
        emitted.push(event);
      });
      const input = appendInput();
      collector.enable();
      prepare(input);
      await vi.advanceTimersByTimeAsync(0);
      input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
      insertText(input, "hello", "hello");
      await vi.advanceTimersByTimeAsync(5_000);
      collector.disable();
      return emitted.flatMap((event) => event.sequence?.map((a) => a.text));
    }

    it("records plain text fields in full at full legibility", async () => {
      expect(await typeInto(() => {})).toEqual(["hello"]);
    });

    it("records nothing in a password field a site shows as text", async () => {
      const typed = await typeInto((input) => {
        input.type = "password";
        input.type = "text";
      });
      expect(typed).toEqual([]);
    });

    it("records nothing in a field that becomes a password field on focus", async () => {
      const typed = await typeInto((input) => {
        input.addEventListener("focus", () => (input.type = "password"));
      });
      expect(typed).toEqual([]);
    });

    it("drops typing when its field becomes a password field afterwards", async () => {
      const typed = await typeInto((input) => {
        input.addEventListener("input", () =>
          setTimeout(() => (input.type = "password"), 100),
        );
      });
      expect(typed).toEqual([]);
    });

    it.each(["current-password", "one-time-code", "section-pay cc-number", "cc-csc"])(
      "records nothing in an autocomplete=%s field",
      async (autocomplete) => {
        const typed = await typeInto((input) =>
          input.setAttribute("autocomplete", autocomplete),
        );
        expect(typed).toEqual([]);
      },
    );

    it("records nothing in a text area labeled as a secret", async () => {
      vi.mocked(browser.storage.local.get).mockImplementation(async (keys) =>
        (keys as string[]).includes("collection_keyboard_privacy_level")
          ? { collection_keyboard_privacy_level: 100 }
          : {},
      );
      document.body.innerHTML = `
        <label for="f1">Secret</label><textarea id="f1"></textarea>
        <label for="f2">Notes</label><textarea id="f2"></textarea>`;
      const collector = new KeyboardCollector();
      const emitted: KeyboardEventData[] = [];
      collector.setEmitCallback((event) => {
        emitted.push(event);
      });
      collector.enable();
      await vi.advanceTimersByTimeAsync(0);
      for (const area of document.querySelectorAll("textarea")) {
        area.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
        area.value = "hello";
        area.dispatchEvent(
          new InputEvent("input", {
            bubbles: true,
            inputType: "insertText",
            data: "hello",
          }),
        );
        area.dispatchEvent(new FocusEvent("blur", { bubbles: true }));
      }
      await vi.advanceTimersByTimeAsync(5_000);
      collector.disable();
      expect(emitted.map((event) => event.t)).toEqual(["#f2"]);
    });

    it("records nothing in a field drawn as dots", async () => {
      const typed = await typeInto(() => {
        vi.mocked(window.getComputedStyle).mockReturnValue({
          backgroundColor: "",
          webkitTextSecurity: "disc",
        } as unknown as CSSStyleDeclaration);
      });
      expect(typed).toEqual([]);
    });

    it("keeps only the cadence in email and phone fields", async () => {
      expect(await typeInto((input) => (input.type = "email"))).toEqual(["█████"]);
      expect(await typeInto((input) => (input.type = "tel"))).toEqual(["█████"]);
    });
  });

  it("redacts a filtered word that was typed and then deleted", async () => {
    vi.mocked(browser.storage.local.get).mockImplementation(async () => ({
      collection_keyboard_privacy_level: 100,
      collection_keyboard_filter_substrings: ["hunter2"],
    }));
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const input = appendInput();
    collector.enable();
    await vi.advanceTimersByTimeAsync(0);
    input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    insertText(input, "a hunter2", "a hunter2");
    input.value = "a ";
    input.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "deleteWordBackward",
      }),
    );
    insertText(input, "a b", "b");
    await vi.advanceTimersByTimeAsync(5_000);
    collector.disable();

    expect(emitted[0].sequence?.map((action) => action.text)).toEqual([
      "█████████",
      undefined,
      "█",
    ]);
  });

  it("records composed text once, not every step of composing it", async () => {
    vi.mocked(browser.storage.local.get).mockImplementation(async () => ({
      collection_keyboard_privacy_level: 100,
    }));
    const collector = new KeyboardCollector();
    const emitted: KeyboardEventData[] = [];
    collector.setEmitCallback((event) => {
      emitted.push(event);
    });
    const input = appendInput();
    collector.enable();
    await vi.advanceTimersByTimeAsync(0);
    input.dispatchEvent(new FocusEvent("focus", { bubbles: true }));
    insertText(input, "a", "a");
    const compose = (type: string, data = "") =>
      input.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }));
    const update = (data: string, inputType = "insertCompositionText") => {
      input.value = `a${data}`;
      input.dispatchEvent(new InputEvent("input", { bubbles: true, inputType, data }));
    };

    compose("compositionstart");
    for (const text of ["n", "に", "にh", "にほ"]) update(text);
    // A long pause over the candidate list does not split the word.
    await vi.advanceTimersByTimeAsync(6_000);
    expect(emitted).toEqual([]);
    update("日本");
    compose("compositionend", "日本");

    // Safari's ending, then a composition the person cancels.
    compose("compositionstart");
    update("g");
    update("", "deleteCompositionText");
    update("語", "insertFromComposition");
    compose("compositionend", "語");
    compose("compositionstart");
    update("x");
    update("");
    compose("compositionend");
    await vi.advanceTimersByTimeAsync(5_000);
    collector.disable();

    expect(emitted).toHaveLength(1);
    expect(emitted[0].sequence?.map((action) => action.text)).toEqual(["a日本語"]);
  });

  it("removes storage change listeners when disabled", () => {
    const collector = new KeyboardCollector();

    collector.enable();
    expect(storageChangeListener.addListener).toHaveBeenCalledTimes(1);
    const firstHandler = storageChangeListener.addListener.mock.calls[0][0];

    collector.disable();
    expect(storageChangeListener.removeListener).toHaveBeenCalledWith(firstHandler);

    collector.enable();
    expect(storageChangeListener.addListener).toHaveBeenCalledTimes(2);
    const secondHandler = storageChangeListener.addListener.mock.calls[1][0];

    collector.disable();
    expect(storageChangeListener.removeListener).toHaveBeenCalledWith(secondHandler);
    expect(storageChangeListener.removeListener).toHaveBeenCalledTimes(2);
  });
});
