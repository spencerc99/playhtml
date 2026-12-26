// ABOUTME: Verifies the Internet Commute uses the extension's durable player identity.
// ABOUTME: Prevents the standalone train page from generating a mismatched cursor color.

import { describe, expect, it } from "vitest";
import type { PlayerIdentity } from "@playhtml/common";
import { createCommuteInitOptions } from "./commuteIdentity";

describe("commute identity", () => {
  it("passes the extension identity into PlayHTML", () => {
    const identity: PlayerIdentity = {
      publicKey: "extension-rider",
      createdAt: 1,
      playerStyle: { colorPalette: ["#c4724e"] },
    };

    expect(
      createCommuteInitOptions(identity, () => "night-line").playerIdentity,
    ).toBe(identity);
  });

  it("follows the rider from one train's room to the next", () => {
    let trainId = "night-line";
    const { room } = createCommuteInitOptions(null, () => trainId);
    expect(room()).toBe("wwo-internet-commute-train-night-line");

    trainId = "morning-line";
    expect(room()).toBe("wwo-internet-commute-train-morning-line");
  });

  it("lets the public commute use its browser-local identity", () => {
    expect(
      createCommuteInitOptions(null, () => "public-line"),
    ).not.toHaveProperty("playerIdentity");
  });
});
