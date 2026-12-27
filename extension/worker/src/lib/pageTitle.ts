// ABOUTME: Removes email addresses from page titles, where webmail and account pages put the reader's own.
// ABOUTME: Used when titles arrive and when they are read publicly.

/**
 * An address, with its first part plain or in double quotes. It has to start a
 * word, and that part has a limit, so a long title stays quick to search. One
 * right after an "@" is a public handle such as `@ada@mastodon.social`. The
 * last part starts with a letter, unlike in a package version such as
 * `react@18.2.0`.
 */
const EMAIL =
  /(?<![@\p{L}\p{N}._%+-])(?:"[^"@]{1,200}"|[\p{L}\p{N}._%+-][\p{L}\p{N}._%+'\u2019&!#$*^~-]{0,200})@(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+/gu;

/**
 * What an address becomes: the block that hidden typing uses. Always the same
 * number of them, so a title doesn't tell how long the address was.
 */
const HIDDEN_EMAIL = "\u2588".repeat(8);

/** `title` with blocks in place of each email address, and the rest as it is. */
export function cleanPageTitle(title: string): string {
  return title.includes("@") ? title.replace(EMAIL, HIDDEN_EMAIL) : title;
}
