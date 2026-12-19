// ABOUTME: Finds an Atmosphere account's PDS from its DID and reads a link record from it.
// ABOUTME: Public reads only; nothing here needs the account's sign-in.

import { LINK_COLLECTION, isAccountDid } from "./atprotoLink";

export const DEFAULT_PLC_DIRECTORY = "https://plc.directory";

interface DidDocument {
  id?: string;
  alsoKnownAs?: string[];
  service?: { id?: string; type?: string; serviceEndpoint?: unknown }[];
}

export interface ResolvedAccount {
  did: string;
  pds: string;
  /** The handle the DID document claims, without "at://". */
  handle: string | null;
}

async function fetchDidDocument(
  did: string,
  plcDirectory: string,
): Promise<DidDocument> {
  let url: string;
  if (did.startsWith("did:plc:")) {
    url = `${plcDirectory.replace(/\/$/, "")}/${did}`;
  } else {
    const host = decodeURIComponent(did.slice("did:web:".length));
    url = `https://${host}/.well-known/did.json`;
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`DID lookup failed (${response.status})`);
  return (await response.json()) as DidDocument;
}

export async function resolveAccount(
  did: string,
  plcDirectory = DEFAULT_PLC_DIRECTORY,
): Promise<ResolvedAccount> {
  if (!isAccountDid(did)) throw new Error("Not an account DID");
  const doc = await fetchDidDocument(did, plcDirectory);
  if (doc.id !== did) throw new Error("DID document is for another DID");
  const pds = doc.service?.find(
    (s) =>
      (s.id === "#atproto_pds" || s.id === `${did}#atproto_pds`) &&
      s.type === "AtprotoPersonalDataServer",
  )?.serviceEndpoint;
  if (typeof pds !== "string") throw new Error("Account has no PDS");
  const handle =
    doc.alsoKnownAs
      ?.find((aka) => aka.startsWith("at://"))
      ?.slice("at://".length) ?? null;
  return { did, pds, handle };
}

/** The link record at at://did/online.wewere.link/rkey, or null if there is none. */
export async function fetchLinkRecord(
  pds: string,
  did: string,
  rkey: string,
): Promise<unknown> {
  const url = new URL("/xrpc/com.atproto.repo.getRecord", pds);
  url.searchParams.set("repo", did);
  url.searchParams.set("collection", LINK_COLLECTION);
  url.searchParams.set("rkey", rkey);
  const response = await fetch(url);
  if (response.status === 400 || response.status === 404) return null;
  if (!response.ok) throw new Error(`Record read failed (${response.status})`);
  const body = (await response.json()) as { value?: unknown };
  return body.value ?? null;
}
