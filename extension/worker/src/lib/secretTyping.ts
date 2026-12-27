// ABOUTME: Finds typing events that hold a secret or say who the person is and hides their text.
// ABOUTME: Used when events arrive and when they are read publicly; the timing of the typing is kept.

import { namesSecret } from "../../../src/utils/secretNames";
import { hideEmails, namesPerson } from "./personalTyping";

const HIDDEN_CHAR = "\u2588";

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
 * typing in a field that may hold a secret or says who the person is, and with
 * only the email addresses replaced in any other typing. Lengths, timestamps,
 * and deletions stay, so typing animations still play.
 */
export function hideSecretTyping(
  type: unknown,
  data: unknown,
  pageUrl: unknown,
): unknown {
  if (type !== "keyboard" || !isRecord(data) || !Array.isArray(data.sequence)) {
    return data;
  }
  const steps = data.sequence.map((step: unknown) => ({
    text: isRecord(step) && typeof step.text === "string" ? step.text : "",
    deletedCount:
      isRecord(step) && typeof step.deletedCount === "number"
        ? Math.max(0, Math.trunc(step.deletedCount) || 0)
        : 0,
  }));
  const hidden =
    (typeof data.t === "string" &&
      (namesSecret(data.t) || namesPerson(data.t))) ||
    (typeof pageUrl === "string" && isSignInPage(pageUrl)) ||
    typesLongNumber(data.sequence)
      ? steps.map(({ text }) => HIDDEN_CHAR.repeat(text.length))
      : hideEmails(steps);
  if (hidden.every((text, index) => text === steps[index].text)) return data;

  return {
    ...data,
    sequence: data.sequence.map((step: unknown, index) =>
      isRecord(step) && typeof step.text === "string"
        ? { ...step, text: hidden[index] }
        : step,
    ),
  };
}
