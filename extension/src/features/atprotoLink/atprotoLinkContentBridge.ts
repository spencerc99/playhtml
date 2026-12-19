// ABOUTME: Relays the link page's requests through the content script to the background.
// ABOUTME: The background checks the tab's URL again, so a page elsewhere never gets a signature.

import browser from "webextension-polyfill";
import {
  ALLOW_LOCAL_ATPROTO_LINK_PAGES,
  ATPROTO_LINK_BRIDGE_SOURCE,
  ATPROTO_LINK_RESPONSE,
  isAtprotoLinkPageUrl,
  isAtprotoLinkRequest,
  type AtprotoLinkResponseMessage,
} from "./atprotoLinkBridge";

export function initAtprotoLinkContentBridge(): () => void {
  if (
    !isAtprotoLinkPageUrl(window.location.href, ALLOW_LOCAL_ATPROTO_LINK_PAGES)
  ) {
    return () => {};
  }
  const handled = new Set<string>();

  const receivePageMessage = (event: MessageEvent) => {
    if (event.source !== window || !isAtprotoLinkRequest(event.data)) return;
    const { requestId, action, account, createdAt, plcDirectory } = event.data;
    if (handled.has(requestId)) return;
    handled.add(requestId);
    browser.runtime
      .sendMessage({
        type: "ATPROTO_LINK",
        action,
        account,
        createdAt,
        plcDirectory,
      })
      .then(
        (answer: { ok: boolean; result?: unknown; error?: string } | null) => {
          // No answer means this page is not allowed; staying silent looks the
          // same to the page as having no extension.
          if (!answer) return;
          window.postMessage(
            {
              source: ATPROTO_LINK_BRIDGE_SOURCE,
              type: ATPROTO_LINK_RESPONSE,
              requestId,
              ok: answer.ok,
              result: answer.result,
              error: answer.error,
            } satisfies AtprotoLinkResponseMessage,
            window.location.origin,
          );
        },
      )
      .catch(() => {
        handled.delete(requestId);
      });
  };

  window.addEventListener("message", receivePageMessage);
  return () => window.removeEventListener("message", receivePageMessage);
}
