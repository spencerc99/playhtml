// ABOUTME: Stores the Atmosphere (atproto) account this browser is linked to, and answers the link page.
// ABOUTME: The link itself lives in the account's repo; this is the browser's memory of it.

import browser from "webextension-polyfill";
import { getStoredPlayerIdentity } from "./playerIdentity";
import {
  LINK_COLLECTION,
  LINK_SIGNATURE_MAX_AGE_MS,
  isAccountDid,
  linkRecordKey,
  publicIdToDidKey,
  signLink,
  verifyLinkRecord,
  type LinkRecord,
} from "../utils/atprotoLink";
import {
  DEFAULT_PLC_DIRECTORY,
  fetchLinkRecord,
  resolveAccount,
} from "../utils/atprotoResolve";
import type {
  AtprotoLinkAction,
  AtprotoLinkState,
  LinkedAtprotoAccount,
} from "../features/atprotoLink/atprotoLinkBridge";

export const ATPROTO_ACCOUNT_STORAGE_KEY = "atprotoAccount";

function isLinkedAccount(value: unknown): value is LinkedAtprotoAccount {
  if (!value || typeof value !== "object") return false;
  const account = value as Partial<LinkedAtprotoAccount>;
  return (
    isAccountDid(account.did) &&
    typeof account.pds === "string" &&
    typeof account.recordUri === "string" &&
    typeof account.linkedAt === "number" &&
    (account.handle === null || typeof account.handle === "string")
  );
}

export async function getLinkedAtprotoAccount(): Promise<LinkedAtprotoAccount | null> {
  const result = await browser.storage.local.get(ATPROTO_ACCOUNT_STORAGE_KEY);
  const value = result[ATPROTO_ACCOUNT_STORAGE_KEY];
  return isLinkedAccount(value) ? value : null;
}

export async function forgetLinkedAtprotoAccount(): Promise<void> {
  await browser.storage.local.remove(ATPROTO_ACCOUNT_STORAGE_KEY);
}

async function requireIdentity() {
  const identity = await getStoredPlayerIdentity();
  if (!identity) throw new Error("Set up we were online first");
  return identity;
}

export async function getAtprotoLinkState(): Promise<AtprotoLinkState> {
  const identity = await requireIdentity();
  return {
    key: publicIdToDidKey(identity.public.publicKey),
    name: identity.public.name ?? null,
    color: identity.public.playerStyle.colorPalette[0] ?? null,
    account: await getLinkedAtprotoAccount(),
  };
}

export async function signAtprotoLink(
  account: unknown,
  createdAt: unknown,
  now = Date.now(),
): Promise<LinkRecord> {
  if (!isAccountDid(account)) throw new Error("Not an Atmosphere account");
  const time = typeof createdAt === "string" ? Date.parse(createdAt) : NaN;
  if (
    !Number.isFinite(time) ||
    Math.abs(now - time) > LINK_SIGNATURE_MAX_AGE_MS
  ) {
    throw new Error("Link request is too old");
  }
  const identity = await requireIdentity();
  return signLink(identity.privateKey, {
    key: publicIdToDidKey(identity.public.publicKey),
    account,
    createdAt: createdAt as string,
  });
}

/**
 * Reads the link record back from the account's own PDS and keeps the link
 * only if it is there and signed by this browser.
 */
export async function saveAtprotoLink(
  account: unknown,
  plcDirectory = DEFAULT_PLC_DIRECTORY,
): Promise<LinkedAtprotoAccount> {
  if (!isAccountDid(account)) throw new Error("Not an Atmosphere account");
  const identity = await requireIdentity();
  const key = publicIdToDidKey(identity.public.publicKey);
  const rkey = linkRecordKey(key);
  const resolved = await resolveAccount(account, plcDirectory);
  const record = await fetchLinkRecord(resolved.pds, account, rkey);
  if (!(await verifyLinkRecord(record, { account, key }))) {
    throw new Error("The account doesn't have this browser's link record");
  }
  const linked: LinkedAtprotoAccount = {
    did: account,
    handle: resolved.handle,
    pds: resolved.pds,
    recordUri: `at://${account}/${LINK_COLLECTION}/${rkey}`,
    linkedAt: Date.now(),
  };
  await browser.storage.local.set({ [ATPROTO_ACCOUNT_STORAGE_KEY]: linked });
  return linked;
}

export async function answerAtprotoLinkRequest(
  message: {
    action: AtprotoLinkAction;
    account?: unknown;
    createdAt?: unknown;
    plcDirectory?: unknown;
  },
  allowLocalPlc: boolean,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  try {
    switch (message.action) {
      case "state":
        return { ok: true, result: await getAtprotoLinkState() };
      case "sign":
        return {
          ok: true,
          result: await signAtprotoLink(message.account, message.createdAt),
        };
      case "save": {
        const plc =
          allowLocalPlc && typeof message.plcDirectory === "string"
            ? message.plcDirectory
            : DEFAULT_PLC_DIRECTORY;
        return {
          ok: true,
          result: await saveAtprotoLink(message.account, plc),
        };
      }
      case "forget":
        await forgetLinkedAtprotoAccount();
        return { ok: true, result: null };
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
