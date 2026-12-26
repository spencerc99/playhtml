// ABOUTME: Keeps a copy of a large room's saved document in the room's own Durable Object storage.
// ABOUTME: A waking room checks the copy is current with a tiny query instead of downloading the document again.
import { Buffer } from "node:buffer";

type RoomStorage = {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
};

type CopyInfo = {
  /** The database row version the copied document came from. */
  version: string;
  chunkCount: number;
  bytes: number;
};

/**
 * Postgres gives a row a new `xmin` on every write, whoever makes it. Matching
 * it proves a copy is current even after a direct edit in the database, or
 * after a rollback to server code that saves without updating the copy.
 */
export const DOCUMENT_VERSION_COLUMN = "version:xmin::text";

// Below this many base64 characters, downloading the document costs about the
// same as asking for its version, so a copy would not help.
export const MIN_COPIED_DOCUMENT_CHARS = 64 * 1024;

const INFO_KEY = "documentCopy";
const chunkKey = (index: number) => `documentCopy:${index}`;

// A stored value can be at most 2 MB, key included.
const CHUNK_BYTES = 1024 * 1024;

function isCopyInfo(value: unknown): value is CopyInfo {
  return (
    typeof value === "object" &&
    value !== null &&
    "version" in value &&
    typeof value.version === "string" &&
    "chunkCount" in value &&
    typeof value.chunkCount === "number" &&
    "bytes" in value &&
    typeof value.bytes === "number"
  );
}

export class RoomDocumentCopy {
  constructor(private storage: RoomStorage) {}

  /** The database row version of the copy, or null when there is no copy. */
  async getVersion(): Promise<string | null> {
    const info = await this.storage.get(INFO_KEY);
    return isCopyInfo(info) ? info.version : null;
  }

  /** The copied document as base64, or null when it is missing or incomplete. */
  async read(): Promise<string | null> {
    const info = await this.storage.get(INFO_KEY);
    if (!isCopyInfo(info)) return null;

    const chunks = await Promise.all(
      Array.from({ length: info.chunkCount }, (_, index) =>
        this.storage.get(chunkKey(index))
      )
    );
    const parts: Uint8Array[] = [];
    let bytes = 0;
    for (const chunk of chunks) {
      if (!(chunk instanceof Uint8Array)) return null;
      parts.push(chunk);
      bytes += chunk.byteLength;
    }
    if (bytes !== info.bytes) return null;
    return Buffer.concat(parts, bytes).toString("base64");
  }

  /** Replaces the copy, or removes it when the document is small. */
  async write(documentBase64: string, version: string): Promise<void> {
    const previous = await this.storage.get(INFO_KEY);
    const previousChunkCount = isCopyInfo(previous) ? previous.chunkCount : 0;
    const document =
      documentBase64.length >= MIN_COPIED_DOCUMENT_CHARS
        ? new Uint8Array(Buffer.from(documentBase64, "base64"))
        : new Uint8Array(0);
    const chunkCount = Math.ceil(document.byteLength / CHUNK_BYTES);

    // Removed first and written last, so chunks from two saves never mix.
    if (previousChunkCount > 0) await this.storage.delete(INFO_KEY);
    for (let index = 0; index < chunkCount; index += 1) {
      const start = index * CHUNK_BYTES;
      await this.storage.put(
        chunkKey(index),
        document.slice(start, start + CHUNK_BYTES)
      );
    }
    for (let index = chunkCount; index < previousChunkCount; index += 1) {
      await this.storage.delete(chunkKey(index));
    }
    if (chunkCount === 0) return;
    await this.storage.put(INFO_KEY, {
      version,
      chunkCount,
      bytes: document.byteLength,
    } satisfies CopyInfo);
  }
}
