// ABOUTME: Settings row for the Atmosphere (Bluesky, atproto) account this browser is linked to.
// ABOUTME: Picks a host or handle here; only the account's own sign-in happens on the wewere.online link page.

import { useEffect, useState } from "react";
import browser from "webextension-polyfill";
import {
  ATPROTO_ACCOUNT_STORAGE_KEY,
  getLinkedAtprotoAccount,
} from "../storage/atprotoAccount";
import type { LinkedAtprotoAccount } from "../features/atprotoLink/atprotoLinkBridge";
import { AtmosphereAccountPicker } from "./AtmosphereAccountPicker";

export const ATPROTO_LINK_PAGE_URL: string =
  import.meta.env.VITE_WWO_LINK_PAGE_URL || "https://wewere.online/link/";

/** The link page, told what to do as soon as it opens. */
export function linkPageUrl(params: Record<string, string>): string {
  const url = new URL(ATPROTO_LINK_PAGE_URL);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export function AtmosphereAccountSetting() {
  const [account, setAccount] = useState<LinkedAtprotoAccount | null>(null);
  const [picking, setPicking] = useState(false);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    const refresh = () => {
      getLinkedAtprotoAccount()
        .then((next) => {
          setAccount(next);
          setWaiting(false);
          if (next) setPicking(false);
        })
        .catch(() => {});
    };
    refresh();
    const handleChange = (
      changes: Record<string, browser.Storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName === "local" && changes[ATPROTO_ACCOUNT_STORAGE_KEY])
        refresh();
    };
    browser.storage.onChanged.addListener(handleChange);
    return () => browser.storage.onChanged.removeListener(handleChange);
  }, []);

  const openLinkPage = (params: Record<string, string>) => {
    setWaiting(true);
    void browser.tabs.create({ url: linkPageUrl(params) });
  };

  return (
    <div
      className="options-page__setting-block"
      data-testid="atmosphere-account"
    >
      <div className="options-page__setting-row">
        <div>
          <h2>Atmosphere account</h2>
          <p>
            {account
              ? "This browser is linked to this account."
              : "Link a Bluesky or other Atmosphere account to this browser."}
          </p>
        </div>
        <div className="options-page__key-actions">
          {account ? (
            <>
              <code title={account.did}>
                {account.handle ? `@${account.handle}` : account.did}
              </code>
              <button
                type="button"
                onClick={() => openLinkPage({ unlink: "1" })}
              >
                Unlink
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setPicking((open) => !open)}
              aria-expanded={picking}
            >
              {picking ? "Cancel" : "Link"}
            </button>
          )}
        </div>
      </div>
      {picking && !account && (
        <div className="options-page__atmosphere-picker">
          <AtmosphereAccountPicker
            onCreate={(host) => openLinkPage({ create: host.id })}
            onSignIn={(handle) => openLinkPage({ handle })}
          />
          {waiting && (
            <p className="options-page__mono-note">
              Finish signing in on the tab that opened. This updates when you're
              done.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
