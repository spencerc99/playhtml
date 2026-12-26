// ABOUTME: Judges from a field's name whether what is typed in it says who the person is.
// ABOUTME: Also hides email addresses typed in any other field.

import { nameWords } from "../../../src/utils/secretNames";

const HIDDEN_CHAR = "\u2588";

/** A longer name is judged by its start, so matching one stays quick. */
const MAX_NAME_LENGTH = 200;

/** Names that contain a word below but hold something else, such as `emailSubject`. */
const NOT_PERSONAL =
  /search|subject|title|template|filter|message|editor|notification|captcha|code|otp|twofactor|token|prompt|composer|threads|button|bindaddr|birthyear\d?$/;

/**
 * What a field's name contains when it holds something that leads to one
 * person, read in lower case with its separators removed. A town, a postcode,
 * or a company name describes many people, so those fields stay readable.
 */
const PERSONAL_NAMES: readonly RegExp[] = [
  // Government ids and bank accounts
  /ssn$|^ssn|socialsecurity|passport(num|no|id|$)|driver.?s?licen|licen[cs]e(num|no$|plate)|nationalid|taxpayer|taxid/,
  /routingnum|accountnum|accountno$|sortcode/,
  // Email, phone, and account names
  /email|courriel|correo(electr|$)/,
  /(^|[^os])phone(no|num|input|field|\d|$)|phonenumber|telephone|telefon|mobile(no|num|phone|$)|cell(no|num|phone)|whatsapp|msisdn/,
  /user(name|id)(?!.*(length|prefix))|userlogin|login(name|id|field|email)|signinname|identifiant|benutzername|useridentifier|^identifier(id)?$|^login$|^user$|accountname$/,
  // A person's name
  /(first|last|full|given|family|middle|maiden|sur|fore|legal)name|nameoncard|prenom|vorname|nachname|apellido|^nombres?$|^noms?$|^names?$|^ccname|nomusage|nomdusage/,
  /(billing|shipping|delivery|contact|recipient|holder|beneficiary|passenger|travell?er|guest|patient|student|customer|parent|father|mother|spouse|emergency|your|real|person|payer|sender|attendee)name/,
  // Date of birth
  /dateofbirth|birth(date|day|year|month)|datenaissance|datedenaissance|geburtsdatum|geburtstag|fechanac/,
];

/** Whole words in a field's name that say the same. */
const PERSONAL_WORD =
  /^(ssn|nir|cpf|nif|dni|curp|aadhaar|aadhar|iban|mail|tel|handle|fname|lname|dob)$/;

const STREET_ADDRESS =
  /street(?!view)|addressline|homeaddress|address\d?$|^address|(shipping|billing|delivery|postal|mailing|residential|cur|current)address|strasse|direccion|adresse/;

/** Names with "address" in them that hold another part of one, or no street at all. */
const NOT_STREET_ADDRESS =
  /city|state$|zip|postalcode|country|company|ipaddr|macaddr|url|webaddr|siteaddr|bar$|serveraddr/;

/**
 * Whether a field's name, such as `firstName` or `#shipping-address1`, says
 * that it holds something that leads to one person: a name, an account, a way
 * to reach them, a date of birth, or an official number.
 */
export function namesPerson(name: string): boolean {
  const words = nameWords(name.slice(0, MAX_NAME_LENGTH)).filter(Boolean);
  const joined = words.join("");
  if (NOT_PERSONAL.test(joined)) return false;
  return (
    PERSONAL_NAMES.some((pattern) => pattern.test(joined)) ||
    words.some((word) => PERSONAL_WORD.test(word)) ||
    ((STREET_ADDRESS.test(joined) || words.includes("addr")) &&
      !NOT_STREET_ADDRESS.test(joined))
  );
}

/** What a step of typing added, and how many characters it deleted before that. */
export interface TypedText {
  text: string;
  deletedCount: number;
}

/** A character of the part of an address before the "@". Hidden ones count, since the extension hides some at random. */
const MAILBOX_CHAR = /[\p{L}\p{N}._%+'\u2588-]/u;
/** The longest that part can be. */
const MAX_MAILBOX_LENGTH = 64;
/** A word with an address in it. One letter before the "@" only counts with a whole domain after it. */
const EMAIL_WORD =
  /[\p{L}\p{N}._%+'\u2588-]{2}@|[\p{L}\p{N}\u2588]@[^\s@]+\.\p{L}/u;

/**
 * The texts typed in one field, in order, with every email address hidden,
 * including one left unfinished. Words are judged with deleted characters
 * still in place, so an address corrected midway counts. When an "@" is typed,
 * what the field shows before it is hidden too, in case a space came between
 * and was deleted.
 */
export function hideEmails(steps: readonly TypedText[]): string[] {
  const typed = steps.map(({ text }) => text).join("");
  const mailbox = new Set<number>();
  const shown: number[] = [];
  let at = 0;
  for (const { text, deletedCount } of steps) {
    shown.length = Math.max(0, shown.length - deletedCount);
    for (const end = at + text.length; at < end; at++) {
      if (typed[at] === "@") {
        const before = shown.slice(-MAX_MAILBOX_LENGTH).reverse();
        const other = before.findIndex((i) => !MAILBOX_CHAR.test(typed[i]));
        const found = other === -1 ? before : before.slice(0, other);
        if (found.length > 1) found.forEach((i) => mailbox.add(i));
      }
      shown.push(at);
    }
  }

  const cleaned = typed
    .replace(/\S+/g, (word) =>
      EMAIL_WORD.test(word) ? HIDDEN_CHAR.repeat(word.length) : word,
    )
    .replace(/[^]/g, (char, i: number) =>
      mailbox.has(i) ? HIDDEN_CHAR : char,
    );
  let start = 0;
  return steps.map(({ text }) => cleaned.slice(start, (start += text.length)));
}
