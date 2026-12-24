// ABOUTME: The message contract the wewere.online link page uses to link this browser to an Atmosphere account.
// ABOUTME: Only the link page (and local dev servers in dev builds) gets answers; anywhere else the extension stays silent.

/**
 * Both directions are posted to the page's own window and origin:
 *  - page → extension: { source, type: "request", requestId, action, ... }
 *  - extension → page: { source, type: "response", requestId, ok, result | error }
 *
 * Actions:
 *  - "state": this browser's key, name and color, and the account it's linked to
 *  - "sign": sign a link record naming `account`, created at `createdAt`
 *  - "save": after the page wrote the record, check it on the account's PDS and remember the link
 *  - "forget": drop the remembered link (the page deletes the record itself)
 */
export const ATPROTO_LINK_BRIDGE_SOURCE = "wwo-atproto-link";
export const ATPROTO_LINK_REQUEST = "request";
export const ATPROTO_LINK_RESPONSE = "response";

export const ATPROTO_LINK_ACTIONS = [
  "state",
  "sign",
  "save",
  "forget",
] as const;
export type AtprotoLinkAction = (typeof ATPROTO_LINK_ACTIONS)[number];

export interface AtprotoLinkRequestMessage {
  source: typeof ATPROTO_LINK_BRIDGE_SOURCE;
  type: typeof ATPROTO_LINK_REQUEST;
  requestId: string;
  action: AtprotoLinkAction;
  account?: string;
  createdAt?: string;
  /** Dev builds only: a local PLC directory to resolve the account with. */
  plcDirectory?: string;
}

export interface AtprotoLinkResponseMessage {
  source: typeof ATPROTO_LINK_BRIDGE_SOURCE;
  type: typeof ATPROTO_LINK_RESPONSE;
  requestId: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

/** What the extension remembers about the linked account. */
export interface LinkedAtprotoAccount {
  did: string;
  handle: string | null;
  pds: string;
  /** at:// URI of the link record in the account's repo. */
  recordUri: string;
  linkedAt: number;
}

export interface AtprotoLinkState {
  /** This browser's key as a did:key. */
  key: string;
  name: string | null;
  color: string | null;
  account: LinkedAtprotoAccount | null;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function isAtprotoLinkPageUrl(
  value: string,
  allowLocal = false,
): boolean {
  try {
    const url = new URL(value);
    if (url.origin === "https://wewere.online") {
      return url.pathname === "/link" || url.pathname.startsWith("/link/");
    }
    return (
      allowLocal && url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)
    );
  } catch {
    return false;
  }
}

/** Whether this build may serve local dev pages. */
export const ALLOW_LOCAL_ATPROTO_LINK_PAGES =
  import.meta.env.MODE !== "production";

export function isAtprotoLinkRequest(
  value: unknown,
): value is AtprotoLinkRequestMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as Partial<AtprotoLinkRequestMessage>;
  return (
    message.source === ATPROTO_LINK_BRIDGE_SOURCE &&
    message.type === ATPROTO_LINK_REQUEST &&
    typeof message.requestId === "string" &&
    ATPROTO_LINK_ACTIONS.includes(message.action as AtprotoLinkAction) &&
    (message.account === undefined || typeof message.account === "string") &&
    (message.createdAt === undefined ||
      typeof message.createdAt === "string") &&
    (message.plcDirectory === undefined ||
      typeof message.plcDirectory === "string")
  );
}
