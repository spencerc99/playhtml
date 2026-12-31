// ABOUTME: Makes the random ids the protocol uses for clients and for array items.
// ABOUTME: Works on plain http pages, where the browser hides crypto.randomUUID.

const ID_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const CLIENT_ID_LENGTH = 12;
const ITEM_ID_LENGTH = 8;

// `crypto.randomUUID` only exists on https and localhost pages, so ids are
// built from `crypto.getRandomValues`, which every page has.
function randomUrlSafeId(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let id = "";
  for (const byte of bytes) id += ID_ALPHABET[byte & 63];
  return id;
}

/**
 * Returns a random id for one client: 12 URL-safe characters, 72 random
 * bits. A client id names the client's connection and is saved with the
 * room, so it is kept short. It only has to be unique among the clients a
 * room has heard from recently.
 */
export function randomClientId(): string {
  return randomUrlSafeId(CLIENT_ID_LENGTH);
}

/**
 * Returns a random id for one array item: 8 URL-safe characters, 48 random
 * bits. An item id only has to be unique inside its own array, and a room
 * stores one per array item, so it is kept shorter than a client id.
 */
export function randomItemId(): string {
  return randomUrlSafeId(ITEM_ID_LENGTH);
}

/** Returns `count` item ids that are all different from each other. */
export function randomItemIds(count: number): string[] {
  const ids = new Set<string>();
  while (ids.size < count) ids.add(randomItemId());
  return [...ids];
}
