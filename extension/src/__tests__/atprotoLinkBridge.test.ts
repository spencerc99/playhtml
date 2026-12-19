import { describe, expect, it } from "vitest";
import {
  isAtprotoLinkPageUrl,
  isAtprotoLinkRequest,
} from "../features/atprotoLink/atprotoLinkBridge";
import { signAtprotoLink } from "../storage/atprotoAccount";

describe("atproto link bridge", () => {
  it("answers only the link page, and local pages only in dev builds", () => {
    expect(isAtprotoLinkPageUrl("https://wewere.online/link/")).toBe(true);
    expect(isAtprotoLinkPageUrl("https://wewere.online/link")).toBe(true);
    expect(isAtprotoLinkPageUrl("https://wewere.online/")).toBe(false);
    expect(isAtprotoLinkPageUrl("https://wewere.online/linkfarm")).toBe(false);
    expect(isAtprotoLinkPageUrl("https://evil.example/link/")).toBe(false);
    expect(isAtprotoLinkPageUrl("http://127.0.0.1:5174/link/")).toBe(false);
    expect(isAtprotoLinkPageUrl("http://127.0.0.1:5174/link/", true)).toBe(
      true,
    );
  });

  it("recognizes well-formed requests only", () => {
    const base = {
      source: "wwo-atproto-link",
      type: "request",
      requestId: "r1",
    };
    expect(isAtprotoLinkRequest({ ...base, action: "state" })).toBe(true);
    expect(isAtprotoLinkRequest({ ...base, action: "delete-everything" })).toBe(
      false,
    );
    expect(isAtprotoLinkRequest({ ...base, action: "sign", account: 5 })).toBe(
      false,
    );
    expect(
      isAtprotoLinkRequest({ ...base, source: "other", action: "state" }),
    ).toBe(false);
  });

  it("refuses to sign for a non-account DID or a stale request", async () => {
    await expect(
      signAtprotoLink(
        "did:key:zDnaerDaTF5BXEavCrfRZEk316dpbLsfPDZ3WJ5hRTPFU2169",
        new Date().toISOString(),
      ),
    ).rejects.toThrow(/Not an Atmosphere account/);
    await expect(
      signAtprotoLink(
        "did:plc:ewvi7nxzyoun6zhxrhs64oiz",
        new Date(Date.now() - 60 * 60_000).toISOString(),
      ),
    ).rejects.toThrow(/too old/);
  });
});
