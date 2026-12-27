// ABOUTME: Judges from a field's name or label whether what is typed in it is a secret.
// ABOUTME: Shared by the extension, which skips such fields, and its Worker, which hides their text.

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

/** The words of a field's name in lower case. Capitals, digits, and separators all start a new one. */
export function nameWords(name: string): string[] {
  return name
    .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{Ll})(\p{Lu})/gu, "$1 $2")
    .replace(/(\p{L})(\d)/gu, "$1 $2")
    .replace(/(\d)(\p{L})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\d]+/u);
}

/**
 * Whether a name, such as `secret_value` or `newPassword`, or a label, such as
 * "API key", says that a field holds a secret.
 */
export function namesSecret(name: string): boolean {
  const words = nameWords(name);
  return (
    SECRET_NAME.test(words.join("")) ||
    words.some((word) => SECRET_WORD.test(word) || PASS_WORD.test(word))
  );
}
