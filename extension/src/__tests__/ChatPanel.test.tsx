// ABOUTME: Tests what the Wikipedia chat box does with typed text.
// ABOUTME: Covers input-method composition and text that must survive in the box.

import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatPanel } from "../components/ChatPanel";

describe("ChatPanel", () => {
  let container: HTMLElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function renderPanel(
    props: Partial<React.ComponentProps<typeof ChatPanel>> = {},
  ) {
    await act(async () => {
      root.render(
        <ChatPanel
          messages={[]}
          handle="Sea otter"
          myColor="#4a9a8a"
          articleTitle="Lemon"
          currentArticleName="Lemon"
          sendError={null}
          focusNonce={0}
          initialDraft=""
          onDraftChange={() => {}}
          onSend={() => true}
          onClose={() => {}}
          onReroll={() => {}}
          onUsePage={() => {}}
          onClearError={() => {}}
          {...props}
        />,
      );
    });
    return container.querySelector("textarea")!;
  }

  async function type(box: HTMLTextAreaElement, text: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      )!.set!.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  async function press(
    box: HTMLTextAreaElement,
    key: string,
    init: KeyboardEventInit = {},
  ) {
    await act(async () => {
      box.dispatchEvent(
        new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    });
  }

  it("leaves Enter and Escape to the input method while composing", async () => {
    const onSend = vi.fn(() => true);
    const onClose = vi.fn();
    const box = await renderPanel({ onSend, onClose });
    await type(box, "にほん");

    await press(box, "Enter", { isComposing: true });
    await press(box, "Escape", { isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(box.value).toBe("にほん");

    await press(box, "Enter");
    expect(onSend).toHaveBeenCalledWith("にほん");
  });

  it("clears the box after sending but keeps a refused message", async () => {
    const onSend = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    const box = await renderPanel({ onSend });
    await type(box, "look at this great tit");

    await press(box, "Enter");
    expect(box.value).toBe("look at this great tit");
    await press(box, "Enter");
    expect(box.value).toBe("");
  });

  it("starts from unsent text and reports changes to it", async () => {
    const onDraftChange = vi.fn();
    const box = await renderPanel({
      initialDraft: "half a tho",
      onDraftChange,
    });
    expect(box.value).toBe("half a tho");
    expect(box.selectionStart).toBe("half a tho".length);
    await type(box, "half a thought");
    expect(onDraftChange).toHaveBeenLastCalledWith("half a thought");
  });
});
