// ABOUTME: Decides when a room's Durable Object should stay in memory instead of hibernating.
// ABOUTME: Large documents are expensive to reload, so busy large rooms skip hibernation.

// Rooms whose saved document (base64 characters) is at least this big stay in
// memory while anyone is connected. A hibernated room reloads its whole document
// from the database on the next message, and for a multi-megabyte room that
// reload takes seconds of database time and CPU during which every new message
// and connection queues. Busy large rooms woke up this way every 10-30 seconds,
// and the queue overflowed into "Durable Object is overloaded" 503s.
// Override with KEEP_WARM_MIN_DOCUMENT_BYTES.
export const DEFAULT_KEEP_WARM_MIN_DOCUMENT_BYTES = 1_000_000;

// A pending timer keeps a Durable Object from hibernating. The timer re-arms
// itself while the room still qualifies, so one is always pending.
export const KEEP_WARM_TICK_MS = 30_000;

export function shouldKeepRoomWarm({
  documentBytes,
  openConnections,
  minDocumentBytes,
}: {
  documentBytes: number;
  openConnections: number;
  minDocumentBytes: number;
}): boolean {
  return openConnections > 0 && documentBytes >= minDocumentBytes;
}
