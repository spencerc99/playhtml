// ABOUTME: An armed tool takes clicks before the page does, except those on the satchel itself.
// ABOUTME: Without that exception a tool cannot be put away by clicking it again.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { BottleManager } from "../features/BottleManager";
import { SATCHEL_HOST_ID } from "../features/extensionPageUi";
import { InventoryManager } from "../features/inventory/InventoryManager";
import { initBottlePlacement } from "../features/social/bottle-placement";
import { QuarantineTapeManager } from "../features/social/quarantine-tape/QuarantineTapeManager";

vi.mock("webextension-polyfill", () => ({
  default: { runtime: { getURL: (path: string) => path } },
}));

function click(target: Element): MouseEvent {
  const event = new MouseEvent("click", {
    bubbles: true,
    cancelable: true,
    clientX: 5,
    clientY: 300,
  });
  target.dispatchEvent(event);
  return event;
}

describe("clicking the satchel with a tool armed", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("does not place a bottle", () => {
    document.body.innerHTML = `<p>page</p><div id="${SATCHEL_HOST_ID}"></div>`;
    const inventory = new InventoryManager().api;
    inventory.register({
      id: "message-bottle",
      tier: "system",
      label: "",
      icon: "",
    });
    const placeAndOpen = vi.fn();
    const stop = initBottlePlacement(
      inventory,
      { placeAndOpen } as unknown as BottleManager,
      document.body,
    );
    inventory.arm("message-bottle");

    const onSatchel = click(document.getElementById(SATCHEL_HOST_ID)!);
    expect(onSatchel.defaultPrevented).toBe(false);
    expect(placeAndOpen).not.toHaveBeenCalled();

    click(document.querySelector("p")!);
    expect(placeAndOpen).toHaveBeenCalledOnce();
    stop();
  });

  it("does not start a strip of tape", () => {
    document.body.innerHTML = `<div id="${SATCHEL_HOST_ID}"></div>`;
    const manager = new QuarantineTapeManager("me");
    Reflect.set(manager, "equipped", "slop");
    const onClick = Reflect.get(manager, "onClick") as (e: MouseEvent) => void;
    window.addEventListener("click", onClick, true);

    const event = click(document.getElementById(SATCHEL_HOST_ID)!);

    window.removeEventListener("click", onClick, true);
    expect(event.defaultPrevented).toBe(false);
    expect(Reflect.get(manager, "pending")).toBeNull();
  });
});
