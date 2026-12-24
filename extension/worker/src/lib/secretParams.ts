// ABOUTME: Recognizes query parameters that carry login, session, or signing secrets, or personal details.
// ABOUTME: Public URL cleaning drops any such parameter, whatever else would keep it.

import { containsPII } from "../../../src/utils/keyboardRedaction";

/**
 * Words that mark a parameter name as a secret when they are a whole word of
 * it (`access_token`, `X-Amz-Signature`, `sessionId`), so `keyword` or
 * `author` are not caught by `key` or `auth`.
 */
const SECRET_WORDS = new Set([
  "auth",
  "authorization",
  "authuser",
  "code",
  "cred",
  "creds",
  "credential",
  "credentials",
  "csrf",
  "hmac",
  "jwt",
  "key",
  "nonce",
  "oauth",
  "otp",
  "pass",
  "passcode",
  "passwd",
  "password",
  "pin",
  "pwd",
  "saml",
  "secret",
  "session",
  "sid",
  "sig",
  "sign",
  "signature",
  "signed",
  "ssid",
  "state",
  "ticket",
  "token",
  "verifier",
  "xsrf",
]);

/** Pieces that mark a name as a secret wherever they appear in it. */
const SECRET_PIECES = [
  "accesskey",
  "apikey",
  "credential",
  "login",
  "logon",
  "logout",
  "nonce",
  "oauth",
  "passw",
  "samlre",
  "secret",
  "sessid",
  "session",
  "signature",
  "signin",
  "signon",
  "token",
];

/** Whether a query parameter name says it holds a login, session, or signing secret. */
export function isSecretParamName(name: string): boolean {
  const lower = name.toLowerCase();
  if (SECRET_PIECES.some((piece) => lower.includes(piece))) return true;
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return words.some((word) => SECRET_WORDS.has(word));
}

/** A run of 32 or more token characters mixing letters and digits: a pasted key or JWT. */
const LONG_TOKEN = /[A-Za-z0-9_\-+/=.]{32,}/g;

/** `value` as given and decoded up to twice, for links nested and encoded more than once. */
function decodedForms(value: string): Set<string> {
  const forms = new Set([value]);
  let current = value;
  for (let i = 0; i < 2; i += 1) {
    try {
      current = decodeURIComponent(current);
    } catch {
      break;
    }
    forms.add(current);
  }
  return forms;
}

/**
 * Whether a parameter value carries a secret of its own: a URL with a
 * username or password, an embedded query with a secret parameter (a login
 * link nested in another link, searched for, or passed as a redirect), or a
 * long token-like run such as a pasted key or JWT (skipped with
 * `tokens: false`, for icon links whose cache-busting hashes look the same).
 * Checks the value as given and decoded up to twice more, since nested links
 * are often encoded again at each level.
 */
export function valueCarriesSecret(
  value: string,
  { tokens = true }: { tokens?: boolean } = {},
): boolean {
  for (const text of decodedForms(value)) {
    if (/[a-z][a-z0-9+.-]*:\/\/[^\s/?#]*@/i.test(text)) return true;
    for (const match of text.matchAll(/[?&#;]([^=&?#;\s]+)=/g)) {
      if (isSecretParamName(match[1])) return true;
    }
    if (!tokens) continue;
    for (const match of text.matchAll(LONG_TOKEN)) {
      if (/[A-Za-z]/.test(match[0]) && /\d/.test(match[0])) return true;
    }
  }
  return false;
}

/** Whether `name=value` must never reach a public response. */
export function isSecretParam(name: string, value: string): boolean {
  return isSecretParamName(name) || valueCarriesSecret(value);
}

/** Name words that mark a parameter as a person's contact or identity details. */
const PERSONAL_WORDS = new Set([
  "birthday",
  "dob",
  "email",
  "mail",
  "mobile",
  "phone",
  "ssn",
  "tel",
  "telephone",
]);

/**
 * Whether free text kept in a public URL (search words, a canonical's values)
 * would reveal a person: a name like `email` or `phone`, or a value holding an
 * email address, phone number, or SSN (the patterns typed text is redacted
 * with), or a password mentioned alongside other words.
 */
export function isPersonalParam(name: string, value: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  if (words.some((word) => PERSONAL_WORDS.has(word))) return true;
  for (const text of decodedForms(value)) {
    if (containsPII(text)) return true;
    if (/\b(password|passwd|passcode|pwd)\b/i.test(text)) return true;
  }
  return false;
}
