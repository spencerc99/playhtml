// ABOUTME: Finds typing events from password, card, and one-time-code fields and hides their text.
// ABOUTME: Used when events arrive and when they are read publicly; the timing of the typing is kept.

const HIDDEN_CHAR = "\u2588";

/**
 * What a field's name contains when it holds a secret, read in lower case with
 * its separators removed: `card-number`, `cardNumber`, and `CARD_NUMBER` are
 * all `cardnumber`.
 */
const SECRET_NAME = new RegExp(
  [
    "passw|passcode|passphrase|passkey|pwd|pswd",
    "contrase[n\u00f1]a|motdepasse|kennwort|wachtwoord",
    "cvv|cvc|cardnum|cardexp|ccnum|ccexp|creditcard|debitcard",
    "2fa|twofa|onetime|socialsecurity",
    "(verif.{0,20}|confirm.{0,5}|auth.{0,10}|security|sms|email|phone|mobile|login|access|backup|recovery|reset)code",
    "(api|private|recovery|secret)key|seedphrase|mnemonic",
  ].join("|"),
);

/** Whole words in a field's name that say it holds a secret, such as `otp` in `otpInput`. */
const SECRET_WORD =
  /^((user|sms|email|card|login|my|new|old|enter|input|txt)?(pw|psw|senha|csc|cvn|otc|mfa|tfa|pin|ssn|secret|token)|[a-z]*otp)(code|input|field)?$/;

/** A word ending in "pass", as in `userpass`, but not an ordinary one. */
const PASS_WORD = /(?<!^(?:com|encom|by|over|under|tres))pass$/;

/**
 * Pages for signing in or up. A password field there often has a name that
 * says nothing about it, so all typing on them is hidden. The lookbehinds
 * keep out "blog-in", "designing", and theregister.com.
 */
const SIGN_IN_PAGE =
  /(?<!b)log[-_]?in|(?<!de)sign[-_]?in|sign[-_]?up|(?<!the)register|passw|(?<![a-z])(auth|oauth2?|sso|2fa|mfa|t?otp|two[-_]?factor)(?![a-z])/i;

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
 * Whether a field's selector (`#id`, `.class`, or tag name) names a secret.
 * Capitals, digits, and separators all start a new word.
 */
function namesSecret(selector: string): boolean {
  const words = selector
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{L})(\d)/gu, "$1 $2")
    .replace(/(\d)(\p{L})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\d]+/u);
  return (
    SECRET_NAME.test(words.join("")) ||
    words.some((word) => SECRET_WORD.test(word) || PASS_WORD.test(word))
  );
}

/** Whether the readable part of `text` is only digits, four or more long counting hidden ones. */
function isLongNumber(text: string): boolean {
  const typed = text.replace(/[\s-]/g, "");
  return typed.length >= 4 && /^[\d\u2588]+$/.test(typed) && /\d/.test(typed);
}

/** The part of `text` before its first readable character that isn't in a number. */
function leadingNumber(text: string): string {
  return /^[\d\u2588\s-]*/.exec(text)![0];
}

/**
 * Whether the field ended up holding only a long number, or started with one
 * that was then deleted into. That covers a card number or one-time code in a
 * field whose name says nothing about it, including one corrected or cleared
 * midway. An address like "1234 Main St" with its end corrected stays.
 */
function typesLongNumber(steps: readonly unknown[]): boolean {
  let shown = "";
  for (const step of steps) {
    if (!isRecord(step)) continue;
    if (typeof step.deletedCount === "number" && step.deletedCount > 0) {
      const kept = Math.max(0, shown.length - step.deletedCount);
      const number = leadingNumber(shown);
      if (kept < number.length && isLongNumber(number)) return true;
      shown = shown.slice(0, kept);
    }
    if (typeof step.text === "string") shown += step.text;
  }
  return isLongNumber(shown);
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
    (typeof data.t === "string" && namesSecret(data.t)) ||
    (typeof pageUrl === "string" && isSignInPage(pageUrl)) ||
    typesLongNumber(data.sequence);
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
