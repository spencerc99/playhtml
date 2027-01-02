// ABOUTME: Names the picture each image scrap shows, so versions of it seen on one site can share a scrap.
// ABOUTME: Look-alikes met on different sites keep their own names; one exact file has one name everywhere.

/** What is known about the local copy behind an image scrap. */
export interface CopyLook {
  hash: string;
  storedAt: number;
  /** Shared by every copy that looks like this one, wherever it was met. */
  picture: string;
}

/** Finds the copy behind an image scrap, when that copy has been looked at. */
export type CopyLookup = (image: {
  src: string;
  contentHash?: string;
}) => CopyLook | undefined;

/**
 * Names the picture each image shows. Two images share a name when they are
 * the same file, or when they look alike and were met on the same site. The
 * name is the fingerprint of the first of those copies to be stored.
 */
export function nameSamePictures(
  images: { src: string; contentHash?: string; domain: string }[],
  lookup: CopyLookup,
): (string | undefined)[] {
  const parents = new Map<string, CopyLook>();
  const first = (copy: CopyLook): CopyLook => {
    let current = copy;
    for (;;) {
      const parent = parents.get(current.hash);
      if (!parent || parent.hash === current.hash) return current;
      current = parent;
    }
  };
  const isEarlier = (a: CopyLook, b: CopyLook) =>
    a.storedAt === b.storedAt ? a.hash < b.hash : a.storedAt < b.storedAt;

  const copies = images.map((image) => lookup(image));
  const bySite = new Map<string, CopyLook>();
  copies.forEach((copy, index) => {
    if (!copy) return;
    const key = `${images[index].domain}\u0000${copy.picture}`;
    const other = bySite.get(key);
    if (!other) {
      bySite.set(key, copy);
      return;
    }
    const a = first(copy);
    const b = first(other);
    if (a.hash === b.hash) return;
    if (isEarlier(a, b)) parents.set(b.hash, a);
    else parents.set(a.hash, b);
  });
  return copies.map((copy) => copy && first(copy).hash);
}
