// ABOUTME: Recognizes form fields whose typed text must not be recorded, or only as cadence.
// ABOUTME: Covers passwords that are shown as plain text, one-time codes, card details, and masked inputs.

/** Autocomplete tokens for passwords, one-time codes, and card details. */
const SECRET_AUTOCOMPLETE =
  /^(current-password|new-password|one-time-code|cc-.+)$/;
/** Autocomplete tokens for contact details, which are always redacted. */
const CONTACT_AUTOCOMPLETE = /^(email|tel(-.+)?)$/;
/** Names sites give password and card fields, for ones shown as plain text from the start. */
const SECRET_NAME =
  /passw|passcode|passphrase|pwd|cvv|cvc|card[-_ ]?num|ccnum|one[-_ ]?time[-_ ]?code/i;

function autocompleteTokens(element: HTMLElement): string[] {
  return (element.getAttribute("autocomplete") ?? "")
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/** Whether the browser draws dots over what is typed, as a password field does. */
function isMasked(element: HTMLElement): boolean {
  const { webkitTextSecurity } = window.getComputedStyle(
    element,
  ) as CSSStyleDeclaration & { webkitTextSecurity?: string };
  return !!webkitTextSecurity && webkitTextSecurity !== "none";
}

/**
 * Remembers which inputs have been password fields. "Show password" buttons
 * turn one into a text field while it still holds the password.
 */
export class PasswordFieldMemory {
  private seen = new WeakSet<Element>();
  private observer: MutationObserver | null = null;

  start(): void {
    this.observer = new MutationObserver((mutations) => {
      for (const { target, oldValue } of mutations) {
        if (oldValue?.toLowerCase() === "password")
          this.seen.add(target as Element);
      }
    });
    this.observer.observe(document, {
      subtree: true,
      attributes: true,
      attributeFilter: ["type"],
      attributeOldValue: true,
    });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
  }

  /** Whether the input is a password field now, or was one earlier. */
  has(element: HTMLElement): boolean {
    if (!(element instanceof HTMLInputElement)) return false;
    if (element.type === "password") this.seen.add(element);
    return this.seen.has(element);
  }
}

/** Fields that hold a secret however they are drawn. Nothing typed in them is recorded. */
export function isSecretField(element: HTMLElement): boolean {
  if (
    autocompleteTokens(element).some((token) => SECRET_AUTOCOMPLETE.test(token))
  )
    return true;
  if (
    element instanceof HTMLInputElement &&
    (SECRET_NAME.test(element.name) || SECRET_NAME.test(element.id))
  )
    return true;
  return isMasked(element);
}

/** Fields made for an email address or phone number: only the cadence is kept. */
export function isContactField(element: HTMLElement): boolean {
  if (
    element instanceof HTMLInputElement &&
    (element.type === "email" || element.type === "tel")
  )
    return true;
  return autocompleteTokens(element).some((token) =>
    CONTACT_AUTOCOMPLETE.test(token),
  );
}
