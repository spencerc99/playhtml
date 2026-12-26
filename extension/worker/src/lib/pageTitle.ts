// ABOUTME: Removes email addresses from page titles, where webmail and account pages put the reader's own.
// ABOUTME: Used when titles arrive and when they are read publicly.

/**
 * The part before the "@" is capped at 64, as in mail itself, so a long title
 * stays quick to search. The last part starts with a letter, which leaves
 * package versions such as `react@18.2.0` alone.
 */
const EMAIL =
  /[\p{L}\p{N}._%+-]{1,64}@(?:[\p{L}\p{N}-]+\.)+\p{L}[\p{L}\p{N}-]+/gu;

/** `title` with "[email]" in place of each email address, and the rest as it is. */
export function cleanPageTitle(title: string): string {
  return title.replace(EMAIL, "[email]");
}
