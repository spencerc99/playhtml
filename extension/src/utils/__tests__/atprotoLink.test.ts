import { describe, expect, it } from "vitest";
import {
  didKeyToPublicId,
  linkRecordKey,
  publicIdToDidKey,
  signLink,
  verifyLinkRecord,
} from "../atprotoLink";
import { bytesToHex } from "../restoreRequest";

const ACCOUNT = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
const OTHER_ACCOUNT = "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa";

async function makeKey() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const raw = new Uint8Array(
    await crypto.subtle.exportKey("raw", pair.publicKey),
  );
  return {
    publicId: "pk_" + bytesToHex(raw),
    privateKey: await crypto.subtle.exportKey("jwk", pair.privateKey),
  };
}

describe("atproto link", () => {
  it("decodes the did:key spec's P-256 example", () => {
    // From the W3C did:key test vectors for P-256.
    const didKey = "did:key:zDnaerDaTF5BXEavCrfRZEk316dpbLsfPDZ3WJ5hRTPFU2169";
    const publicId = didKeyToPublicId(didKey);
    expect(publicId).toMatch(/^pk_04[0-9a-f]{128}$/);
    expect(publicIdToDidKey(publicId)).toBe(didKey);
  });

  it("round-trips a generated participant key", async () => {
    for (let i = 0; i < 20; i++) {
      const { publicId } = await makeKey();
      const didKey = publicIdToDidKey(publicId);
      expect(didKey).toMatch(/^did:key:zDn/);
      expect(didKeyToPublicId(didKey)).toBe(publicId);
      expect(linkRecordKey(didKey)).toBe(didKey.slice("did:key:".length));
    }
  });

  it("verifies a signed link only for the account it names", async () => {
    const { publicId, privateKey } = await makeKey();
    const key = publicIdToDidKey(publicId);
    const record = await signLink(privateKey, {
      key,
      account: ACCOUNT,
      createdAt: new Date().toISOString(),
    });

    expect(await verifyLinkRecord(record, { account: ACCOUNT, key })).toBe(
      true,
    );
    // Copying someone's record into another repo does not link it there.
    expect(await verifyLinkRecord(record, { account: OTHER_ACCOUNT })).toBe(
      false,
    );
    expect(
      await verifyLinkRecord(
        { ...record, account: OTHER_ACCOUNT },
        { account: OTHER_ACCOUNT },
      ),
    ).toBe(false);
  });

  it("refuses a record signed by a different key", async () => {
    const signer = await makeKey();
    const claimed = await makeKey();
    const record = await signLink(signer.privateKey, {
      key: publicIdToDidKey(claimed.publicId),
      account: ACCOUNT,
      createdAt: new Date().toISOString(),
    });
    expect(await verifyLinkRecord(record, { account: ACCOUNT })).toBe(false);
  });
});
