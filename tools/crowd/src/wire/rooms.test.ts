// ABOUTME: Tests that a crowd names rooms the way the extension does and stays on this computer.
// ABOUTME: Real people are in the production rooms, so the refusal matters more than anything else here.

import { expect, test } from "bun:test";
import { mirrorBrowserArgs } from "../town/mirror.ts";
import { assertLocal, lobbyRoom, pageRoom } from "./rooms.ts";

test("rooms carry the page's address", () => {
  expect(pageRoom("en.wikipedia.org", "Octopus")).toBe(
    "en.wikipedia.org-%2Fwiki%2FOctopus",
  );
  expect(lobbyRoom("en.wikipedia.org")).toBe("en.wikipedia.org-lobby");
});

test("only this computer's servers are allowed", () => {
  expect(assertLocal("127.0.0.1:1999")).toBe("127.0.0.1:1999");
  expect(assertLocal("localhost:1999")).toBe("localhost:1999");
  for (const real of [
    "api.playhtml.fun",
    "wss://api.playhtml.fun/parties",
    "localhost.example.com",
    "192.168.1.4:1999",
  ]) {
    expect(() => assertLocal(real)).toThrow("only runs against this computer");
  }
});

test("a crowd's browsers send every address to the mirror", () => {
  expect(mirrorBrowserArgs(8443)[0]).toStartWith(
    "--host-resolver-rules=MAP * 127.0.0.1:8443",
  );
});
