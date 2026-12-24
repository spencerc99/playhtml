// ABOUTME: The link page's side of the extension bridge: post a request, wait for the matching response.
// ABOUTME: Retries while the content script may still be starting; silence means no extension.

import {
  ATPROTO_LINK_BRIDGE_SOURCE,
  ATPROTO_LINK_REQUEST,
  ATPROTO_LINK_RESPONSE,
  type AtprotoLinkAction,
  type AtprotoLinkRequestMessage,
  type AtprotoLinkResponseMessage,
} from "@extension/features/atprotoLink/atprotoLinkBridge";

const RETRY_MS = 250;
const TIMEOUT_MS = 4000;
// "save" reads the record back from the account's PDS, which can be slow.
const SAVE_TIMEOUT_MS = 20_000;

export function askExtension<T>(
  action: AtprotoLinkAction,
  extra: Partial<
    Pick<AtprotoLinkRequestMessage, "account" | "createdAt" | "plcDirectory">
  > = {},
): Promise<T> {
  const requestId = crypto.randomUUID();
  return new Promise<T>((resolve, reject) => {
    const send = () =>
      window.postMessage(
        {
          source: ATPROTO_LINK_BRIDGE_SOURCE,
          type: ATPROTO_LINK_REQUEST,
          requestId,
          action,
          ...extra,
        } satisfies AtprotoLinkRequestMessage,
        window.location.origin,
      );
    const onMessage = (event: MessageEvent) => {
      const data = event.data as Partial<AtprotoLinkResponseMessage> | null;
      if (
        event.source !== window ||
        data?.source !== ATPROTO_LINK_BRIDGE_SOURCE ||
        data.type !== ATPROTO_LINK_RESPONSE ||
        data.requestId !== requestId
      ) {
        return;
      }
      cleanup();
      if (data.ok) resolve(data.result as T);
      else reject(new Error(data.error ?? "The extension refused"));
    };
    const retry = setInterval(send, RETRY_MS);
    const timeout = setTimeout(
      () => {
        cleanup();
        reject(new Error("timeout"));
      },
      action === "save" ? SAVE_TIMEOUT_MS : TIMEOUT_MS,
    );
    const cleanup = () => {
      clearInterval(retry);
      clearTimeout(timeout);
      window.removeEventListener("message", onMessage);
    };
    window.addEventListener("message", onMessage);
    send();
  });
}
