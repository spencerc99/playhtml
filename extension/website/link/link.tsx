// ABOUTME: Runs wewere.online/link: atproto OAuth sign-in, then a two-sided link with the extension's key.
// ABOUTME: The OAuth session is only used to write or delete the link record, and is signed out right after.

import {
  BrowserOAuthClient,
  atprotoLoopbackClientMetadata,
  type OAuthSession,
} from "@atproto/oauth-client-browser";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { CursorSvg } from "@extension/components/icons";
import { AtmosphereAccountPicker } from "@extension/components/AtmosphereAccountPicker";
import {
  LINK_COLLECTION,
  LINK_OAUTH_SCOPE,
  linkRecordKey,
} from "@extension/utils/atprotoLink";
import { findAtmosphereHost } from "@extension/utils/atprotoHosts";
import type {
  AtprotoLinkState,
  LinkedAtprotoAccount,
} from "@extension/features/atprotoLink/atprotoLinkBridge";
import { askExtension } from "./extensionBridge";
import "./link.scss";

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

// Settings opens this page with what to do: ?create=<host>, ?handle=<handle> or ?unlink=1.
const FROM_SETTINGS_KEY = "wwo-link-from-settings";
const autoAction = {
  create: params.get("create"),
  handle: params.get("handle"),
  unlink: params.get("unlink") === "1",
};
const hasAutoAction = Boolean(
  autoAction.create || autoAction.handle || autoAction.unlink,
);
if (hasAutoAction) {
  sessionStorage.setItem(FROM_SETTINGS_KEY, "1");
  // Going back from the host's page shouldn't start the sign-in again.
  window.history.replaceState(null, "", window.location.pathname);
}

function createClient(): BrowserOAuthClient {
  const handleResolver = localStack.pds ?? "https://bsky.social";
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
      ...(localStack.plc
        ? { plcDirectoryUrl: localStack.plc, allowHttp: true }
        : {}),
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

function shortId(value: string): string {
  return value.length > 28 ? `${value.slice(0, 18)}…${value.slice(-6)}` : value;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Status = { text: string; tone?: "error" };

function LinkPage() {
  const clientRef = useRef<BrowserOAuthClient | null>(null);
  const [browserState, setBrowserState] = useState<AtprotoLinkState | null>(
    null,
  );
  const [missing, setMissing] = useState<string | null>(null);
  const [account, setAccount] = useState<LinkedAtprotoAccount | null>(null);
  const [status, setStatus] = useState<Status>({ text: "" });
  const [busy, setBusy] = useState(false);

  const signIn = (target: string, state: "link" | "unlink", create = false) => {
    const client = clientRef.current;
    if (!client) return;
    setBusy(true);
    setStatus({
      text: create
        ? "Opening the host's sign-up…"
        : "Opening your account's sign-in…",
    });
    client
      .signIn(target, {
        state,
        ...(create ? { prompt: "create" as const } : {}),
      })
      .catch((error: unknown) => {
        setBusy(false);
        setStatus({ text: errorText(error), tone: "error" });
      });
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let state: AtprotoLinkState;
      try {
        state = await askExtension<AtprotoLinkState>("state");
      } catch (error) {
        if (cancelled) return;
        const text = errorText(error);
        setMissing(
          text === "timeout"
            ? "Open this page in a browser with we were online installed."
            : text,
        );
        return;
      }
      if (cancelled) return;
      setBrowserState(state);
      setAccount(state.account);

      const client = createClient();
      clientRef.current = client;
      const result = await client.init().catch((error: unknown) => {
        setStatus({
          text: `Sign-in didn't finish: ${errorText(error)}`,
          tone: "error",
        });
        return undefined;
      });
      const closeNote = sessionStorage.getItem(FROM_SETTINGS_KEY)
        ? " You can close this tab."
        : "";

      // Only act on a sign-in that just came back from this page.
      if (result && "state" in result && result.state) {
        const { session } = result;
        setBusy(true);
        try {
          if (result.state === "unlink") {
            setStatus({ text: "Unlinking…" });
            await xrpc(session, "com.atproto.repo.deleteRecord", {
              repo: session.sub,
              collection: LINK_COLLECTION,
              rkey: linkRecordKey(state.key),
            });
            await askExtension("forget");
            setAccount(null);
            setStatus({ text: `Unlinked.${closeNote}` });
          } else {
            setStatus({ text: "Linking…" });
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
            const linked = await askExtension<LinkedAtprotoAccount>("save", {
              account: session.sub,
              ...(localStack.plc ? { plcDirectory: localStack.plc } : {}),
            });
            setAccount(linked);
            setStatus({ text: `Linked.${closeNote}` });
          }
        } catch (error) {
          setStatus({ text: errorText(error), tone: "error" });
        } finally {
          sessionStorage.removeItem(FROM_SETTINGS_KEY);
          setBusy(false);
          // The link is in the account now; this page keeps no sign-in around.
          await session.signOut().catch(() => {});
        }
        return;
      }

      if (autoAction.unlink && state.account) {
        signIn(state.account.handle ?? state.account.did, "unlink");
      } else if (autoAction.handle) {
        signIn(autoAction.handle, "link");
      } else if (autoAction.create) {
        const host = findAtmosphereHost(autoAction.create);
        const url = localStack.pds ?? host?.url;
        if (url) signIn(url, "link", true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const linked = account !== null;

  return (
    <main className="link-page">
      <a className="link-page__wordmark" href="/">
        we were online
      </a>
      <header>
        <h1>link an Atmosphere account</h1>
        <p className="link-page__lead">
          Connect this browser to your Bluesky or other Atmosphere account.
          Everything keeps working without one.
        </p>
      </header>

      <section className="link-page__card" aria-live="polite">
        <div className="link-pair">
          <div className="link-pair__side" data-testid="browser-side">
            <span className="link-pair__label">this browser</span>
            {browserState && (
              <CursorSvg size={36} color={browserState.color ?? "#3d3833"} />
            )}
            <span
              className="link-pair__name"
              data-empty={!browserState || undefined}
            >
              {browserState
                ? browserState.name?.trim() || "Anonymous"
                : missing
                  ? "we were online not found"
                  : "looking for we were online…"}
            </span>
            {browserState && (
              <code className="link-pair__id" title={browserState.key}>
                {shortId(browserState.key)}
              </code>
            )}
          </div>
          <div className="link-pair__tie" data-linked={linked || undefined} />
          <div className="link-pair__side" data-testid="account-side">
            <span className="link-pair__label">account</span>
            <span className="link-pair__name" data-empty={!linked || undefined}>
              {linked
                ? account.handle
                  ? `@${account.handle}`
                  : "linked"
                : "not linked"}
            </span>
            {linked && <code className="link-pair__id">{account.did}</code>}
          </div>
        </div>

        {browserState && !linked && (
          <AtmosphereAccountPicker
            busy={busy}
            startWithHandle={Boolean(autoAction.handle)}
            onCreate={(host) =>
              signIn(localStack.pds ?? host.url, "link", true)
            }
            onSignIn={(handle) => signIn(handle, "link")}
          />
        )}

        {browserState && linked && (
          <button
            type="button"
            className="link-page__quiet"
            disabled={busy}
            onClick={() => signIn(account.handle ?? account.did, "unlink")}
          >
            Unlink
          </button>
        )}

        <p
          className="link-page__status"
          role="status"
          data-testid="status"
          data-tone={missing || status.tone === "error" ? "error" : undefined}
        >
          {missing ?? status.text}
        </p>
      </section>

      <div className="link-page__notes">
        <p>
          Linking saves one record in your account that names this browser. Your
          browsing stays in this browser, and nothing is posted.
        </p>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<LinkPage />);
