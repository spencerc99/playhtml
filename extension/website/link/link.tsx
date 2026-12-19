// ABOUTME: Runs wewere.online/link: Bluesky (atproto) OAuth sign-in, then a two-sided link with the extension's key.
// ABOUTME: The OAuth session is only used to write or delete the link record, and is signed out right after.

import {
  BrowserOAuthClient,
  atprotoLoopbackClientMetadata,
  type OAuthSession,
} from "@atproto/oauth-client-browser";
import { createRoot } from "react-dom/client";
import { CursorSvg } from "@extension/components/icons";
import {
  LINK_COLLECTION,
  LINK_OAUTH_SCOPE,
  linkRecordKey,
} from "@extension/utils/atprotoLink";
import type {
  AtprotoLinkState,
  LinkedAtprotoAccount,
} from "@extension/features/atprotoLink/atprotoLinkBridge";
import { askExtension } from "./extensionBridge";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const isLoopback = LOOPBACK_HOSTS.has(window.location.hostname);
const params = new URLSearchParams(window.location.search);

// Local atproto stack for development: ?pds=http://localhost:2583&plc=http://localhost:2582
// Kept for the tab, since the sign-in comes back to /link/ without the query.
const LOCAL_STACK_KEY = "wwo-link-local-stack";
const localStack: { pds: string | null; plc: string | null } = isLoopback
  ? params.has("pds") || params.has("plc")
    ? { pds: params.get("pds"), plc: params.get("plc") }
    : (JSON.parse(sessionStorage.getItem(LOCAL_STACK_KEY) ?? "null") ?? {
        pds: null,
        plc: null,
      })
  : { pds: null, plc: null };
if (isLoopback)
  sessionStorage.setItem(LOCAL_STACK_KEY, JSON.stringify(localStack));
const localPds = localStack.pds;
const localPlc = localStack.plc;

const elements = {
  browserCursor: document.getElementById("browser-cursor")!,
  browserName: document.getElementById("browser-name")!,
  browserKey: document.getElementById("browser-key")!,
  accountSide: document.getElementById("account-side")!,
  accountName: document.getElementById("account-name")!,
  accountDid: document.getElementById("account-did")!,
  tie: document.getElementById("tie")!,
  form: document.getElementById("link-form") as HTMLFormElement,
  handle: document.getElementById("handle") as HTMLInputElement,
  linkButton: document.getElementById("link-button") as HTMLButtonElement,
  linkedActions: document.getElementById("linked-actions")!,
  unlinkButton: document.getElementById("unlink-button") as HTMLButtonElement,
  status: document.getElementById("status")!,
};

function setStatus(text: string, tone: "info" | "error" = "info") {
  elements.status.textContent = text;
  elements.status.dataset.tone = tone;
}

function createClient(): BrowserOAuthClient {
  const handleResolver = localPds ?? "https://bsky.social";
  if (isLoopback) {
    // Loopback clients need no hosted metadata; the redirect must be on 127.0.0.1.
    const redirect = `http://127.0.0.1:${window.location.port}/link/`;
    const clientId =
      `http://localhost?redirect_uri=${encodeURIComponent(redirect)}` +
      `&scope=${encodeURIComponent(LINK_OAUTH_SCOPE)}`;
    return new BrowserOAuthClient({
      clientMetadata: atprotoLoopbackClientMetadata(clientId),
      handleResolver,
      responseMode: "fragment",
      ...(localPlc ? { plcDirectoryUrl: localPlc, allowHttp: true } : {}),
    });
  }
  return new BrowserOAuthClient({
    clientMetadata: {
      client_id: "https://wewere.online/oauth-client-metadata.json",
      client_name: "we were online",
      client_uri: "https://wewere.online",
      logo_uri: "https://wewere.online/favicon.png",
      policy_uri: "https://wewere.online/privacy.html",
      redirect_uris: ["https://wewere.online/link/"],
      scope: LINK_OAUTH_SCOPE,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      application_type: "web",
      dpop_bound_access_tokens: true,
    },
    handleResolver,
    responseMode: "fragment",
  });
}

function renderBrowser(state: AtprotoLinkState) {
  createRoot(elements.browserCursor).render(
    <CursorSvg size={40} color={state.color ?? "#3d3833"} />,
  );
  elements.browserName.textContent = state.name?.trim() || "Anonymous";
  elements.browserKey.textContent = shortId(state.key);
  elements.browserKey.title = state.key;
}

function renderAccount(account: LinkedAtprotoAccount | null) {
  const linked = account !== null;
  elements.accountSide.dataset.linked = String(linked);
  elements.tie.dataset.state = linked ? "linked" : "open";
  elements.accountName.textContent = linked
    ? account.handle
      ? `@${account.handle}`
      : "linked"
    : "not linked";
  elements.accountDid.textContent = linked ? account.did : "";
  elements.form.hidden = linked;
  elements.linkedActions.hidden = !linked;
}

function shortId(value: string): string {
  return value.length > 28 ? `${value.slice(0, 18)}…${value.slice(-6)}` : value;
}

async function xrpc(session: OAuthSession, method: string, body: unknown) {
  const response = await session.fetchHandler(`/xrpc/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`${method} failed (${response.status}) ${detail}`.trim());
  }
}

async function finishLink(session: OAuthSession, state: AtprotoLinkState) {
  setStatus("Linking…");
  const record = await askExtension<unknown>("sign", {
    account: session.sub,
    createdAt: new Date().toISOString(),
  });
  await xrpc(session, "com.atproto.repo.putRecord", {
    repo: session.sub,
    collection: LINK_COLLECTION,
    rkey: linkRecordKey(state.key),
    record,
    // The PDS doesn't know this record type; it's checked by its signature.
    validate: false,
  });
  const account = await askExtension<LinkedAtprotoAccount>("save", {
    account: session.sub,
    ...(localPlc ? { plcDirectory: localPlc } : {}),
  });
  renderAccount(account);
  setStatus("Linked.");
}

async function finishUnlink(session: OAuthSession, state: AtprotoLinkState) {
  setStatus("Unlinking…");
  await xrpc(session, "com.atproto.repo.deleteRecord", {
    repo: session.sub,
    collection: LINK_COLLECTION,
    rkey: linkRecordKey(state.key),
  });
  await askExtension("forget");
  renderAccount(null);
  setStatus("Unlinked.");
}

async function main() {
  let state: AtprotoLinkState;
  try {
    state = await askExtension<AtprotoLinkState>("state");
  } catch (error) {
    elements.browserName.textContent = "we were online not found";
    setStatus(
      error instanceof Error && error.message !== "timeout"
        ? error.message
        : "Open this page in a browser with we were online installed.",
      "error",
    );
    return;
  }
  renderBrowser(state);
  renderAccount(state.account);

  const client = createClient();
  const result = await client.init().catch((error: unknown) => {
    setStatus(`Sign-in didn't finish: ${String(error)}`, "error");
    return undefined;
  });

  // Only act on a sign-in that just came back from this page's own button.
  if (result && "state" in result && result.state) {
    const { session } = result;
    try {
      if (result.state === "unlink") await finishUnlink(session, state);
      else await finishLink(session, state);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    } finally {
      // The link is in the account now; this page keeps no sign-in around.
      await session.signOut().catch(() => {});
    }
  }

  elements.form.addEventListener("submit", (event) => {
    event.preventDefault();
    const handle = elements.handle.value.trim().replace(/^@/, "");
    if (!handle) return;
    elements.linkButton.disabled = true;
    setStatus("Opening your account's sign-in…");
    client.signIn(handle, { state: "link" }).catch((error: unknown) => {
      elements.linkButton.disabled = false;
      setStatus(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    });
  });

  elements.unlinkButton.addEventListener("click", () => {
    const current = state.account;
    elements.unlinkButton.disabled = true;
    setStatus("Sign in to remove the link from your account…");
    const target = current?.handle ?? current?.did;
    if (!target) return;
    client.signIn(target, { state: "unlink" }).catch((error: unknown) => {
      elements.unlinkButton.disabled = false;
      setStatus(
        error instanceof Error ? error.message : String(error),
        "error",
      );
    });
  });
}

void main();
