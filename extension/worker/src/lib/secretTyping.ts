// ABOUTME: Finds typing events from password, card, and one-time-code fields and hides their text.
// ABOUTME: Used when events arrive and when they are read publicly; the timing of the typing is kept.

const HIDDEN_CHAR = "\u2588";

/** Ids, class names, and tag names (`data.t`) of fields that hold a secret. */
const SECRET_FIELD = new RegExp(
  [
    "passw|passcode|passphrase|pwd|pass(?![a-z])",
    "cvv|cvc|card[-_ ]?num|ccnum|security[-_ ]?code",
    "(^|[^a-z])(otp|otc|mfa|2fa|totp|pin)(?![a-z])",
    "one[-_ ]?time|verif.{0,20}code|sms[-_ ]?code|twofactor|two[-_]factor|authcode",
  ].join("|"),
  "i",
);

/**
 * Pages for signing in or up. A password field there often has a name that
 * says nothing about it, so all typing on them is hidden. The lookbehinds
 * keep out "blog-in", "designing", and theregister.com.
 */
const SIGN_IN_PAGE =
  /(?<!b)log[-_]?in|(?<!de)sign[-_]?in|sign[-_]?up|(?<!the)register|passw|(?<![a-z])(auth|oauth2?|sso|2fa|mfa)(?![a-z])/i;

/** Query parameters some sites use to pick the page, as in `?action=login`. */
const PAGE_PARAMS = ["action", "do", "mode", "page", "route", "view"];

/** Whether the address is a sign-in page. Other query parameters can hold search words, so they don't count. */
function isSignInPage(pageUrl: string): boolean {
  let address = pageUrl;
  try {
    const url = new URL(pageUrl);
    const pages = PAGE_PARAMS.map((name) => url.searchParams.get(name) ?? "");
    address = [url.host + url.pathname, url.hash, ...pages].join(" ");
  } catch {
    // Not a URL: judge the text as it is.
  }
  return SIGN_IN_PAGE.test(address);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether the readable part of what was typed is only digits, as in a card
 * number or a one-time code in a field whose name says nothing about it.
 */
function isLongNumber(steps: readonly unknown[]): boolean {
  const typed = steps
    .map((step) =>
      isRecord(step) && typeof step.text === "string" ? step.text : "",
    )
    .join("")
    .replace(/[\s-]/g, "");
  return typed.length >= 4 && /^[\d\u2588]+$/.test(typed);
}

/**
 * `data` of an event with every typed character replaced when the event is
 * typing in a field that may hold a secret; otherwise `data` itself. Lengths,
 * timestamps, and deletions stay, so typing animations still play.
 */
export function hideSecretTyping(
  type: unknown,
  data: unknown,
  pageUrl: unknown,
): unknown {
  if (type !== "keyboard" || !isRecord(data) || !Array.isArray(data.sequence)) {
    return data;
  }
  const isSecret =
    (typeof data.t === "string" && SECRET_FIELD.test(data.t)) ||
    (typeof pageUrl === "string" && isSignInPage(pageUrl)) ||
    isLongNumber(data.sequence);
  if (!isSecret) return data;

  return {
    ...data,
    sequence: data.sequence.map((step: unknown) =>
      isRecord(step) && typeof step.text === "string"
        ? { ...step, text: HIDDEN_CHAR.repeat(step.text.length) }
        : step,
    ),
  };
}
