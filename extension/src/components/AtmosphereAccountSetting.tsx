// ABOUTME: Settings row for the Atmosphere (Bluesky, atproto) account this browser is linked to.
// ABOUTME: Linking happens on the wewere.online link page; this row shows the result and opens that page.

import { useEffect, useState } from "react";
import browser from "webextension-polyfill";
import {
  ATPROTO_ACCOUNT_STORAGE_KEY,
  getLinkedAtprotoAccount,
} from "../storage/atprotoAccount";
import type { LinkedAtprotoAccount } from "../features/atprotoLink/atprotoLinkBridge";

export const ATPROTO_LINK_PAGE_URL: string =
  import.meta.env.VITE_WWO_LINK_PAGE_URL || "https://wewere.online/link/";

export function AtmosphereAccountSetting() {
  const [account, setAccount] = useState<LinkedAtprotoAccount | null>(null);

  useEffect(() => {
    const refresh = () => {
      getLinkedAtprotoAccount()
        .then(setAccount)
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

  const openLinkPage = () => {
    void browser.tabs.create({ url: ATPROTO_LINK_PAGE_URL });
  };

  return (
    <div className="options-page__setting-row" data-testid="atmosphere-account">
      <div>
        <h2>Atmosphere account</h2>
        <p>
          {account
            ? "This browser is linked to this account."
            : "Link a Bluesky or other Atmosphere account to this browser."}
        </p>
      </div>
      <div className="options-page__key-actions">
        {account && (
          <code title={account.did}>
            {account.handle ? `@${account.handle}` : account.did}
          </code>
        )}
        <button type="button" onClick={openLinkPage}>
          {account ? "Manage" : "Link"}
        </button>
      </div>
    </div>
  );
}
