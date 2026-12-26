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

/** The start of an email address. Hidden characters count, since the extension hides some at random. */
const EMAIL_START = /[\p{L}\p{N}._%+\u2588-]{2}@/u;

/**
 * The typed `texts` of one field, in order, with every word that has an email
 * address in it hidden. The words are judged across steps and with deleted
 * characters still in place, so an address that was corrected midway or left
 * unfinished counts too.
 */
export function hideEmails(texts: readonly string[]): string[] {
  const cleaned = texts
    .join("")
    .replace(/\S+/g, (word) =>
      EMAIL_START.test(word) ? HIDDEN_CHAR.repeat(word.length) : word,
    );
  let start = 0;
  return texts.map((text) => cleaned.slice(start, (start += text.length)));
}
