// ABOUTME: Tests the cursor client reference that survives playhtml room changes.
// ABOUTME: Calls must reach the current client, with earlier options applied to it.

import { describe, expect, it, vi } from "vitest";
import { createLiveCursorClient } from "../features/liveCursorClient";

function fakeClient(name: string) {
  return { name, configure: vi.fn(), whoami: () => name };
}

describe("createLiveCursorClient", () => {
  it("moves calls and options to the replacement client", () => {
    let current: ReturnType<typeof fakeClient> | null = fakeClient("first");
    const { client, destroy } = createLiveCursorClient(() => current);
    client.configure({ a: 1 });
    client.configure({ b: 2 });
    expect(client.whoami()).toBe("first");

    const second = fakeClient("second");
    current = null;
    expect(client.whoami()).toBe("first");
    current = second;
    document.dispatchEvent(new CustomEvent("playhtml:navigated"));
    expect(second.configure).toHaveBeenCalledWith({ a: 1, b: 2 });
    expect(client.whoami()).toBe("second");
    expect(second.configure).toHaveBeenCalledTimes(1);
    destroy();
  });

  it("configures a replacement that is used before the room change is announced", () => {
    let current = fakeClient("first");
    const { client, destroy } = createLiveCursorClient(() => current);
    client.configure({ a: 1 });
    current = fakeClient("second");
    expect(client.whoami()).toBe("second");
    expect(current.configure).toHaveBeenCalledWith({ a: 1 });
    destroy();
  });
});
