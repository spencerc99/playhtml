// ABOUTME: Checks that a sync server serves rooms, relays changes, and hosts presence.
// ABOUTME: Safe for production: it only touches one room reserved for this check.
import {
  WebSocket,
  Y,
  connectRoom,
  createStore,
  deriveRoomId,
  getHost,
  getNumberEnv,
  getPresenceWebSocketUrl,
  sleep,
  waitForSync,
} from "./shared.mjs";

const host = getHost();
const timeoutMs = getNumberEnv("PARTYKIT_CHECK_TIMEOUT_MS", 60_000);
// One room reused by every run, so checks don't add a saved document each time.
const room = deriveRoomId("playhtml.fun", "/deploy-check");
const stamp = new Date().toISOString();

// A room only finishes syncing once its document has loaded from the database,
// so this also covers the server's database connection.
async function checkRoomRelaysChanges() {
  const writerDoc = new Y.Doc();
  const readerDoc = new Y.Doc();
  const writer = connectRoom(host, room, writerDoc);
  const reader = connectRoom(host, room, readerDoc);

  try {
    await Promise.all([
      waitForSync(writer, "writer", timeoutMs),
      waitForSync(reader, "reader", timeoutMs),
    ]);

    const writerStore = createStore(writerDoc);
    const readerStore = createStore(readerDoc);
    writerStore.play["can-play"] ??= {};
    writerStore.play["can-play"]["deploy-check"] = { checkedAt: stamp };

    const deadline = Date.now() + timeoutMs;
    while (
      readerStore.play["can-play"]?.["deploy-check"]?.checkedAt !== stamp
    ) {
      if (Date.now() > deadline) {
        throw new Error(
          `a change did not reach a second client within ${timeoutMs}ms`,
        );
      }
      await sleep(50);
    }
  } finally {
    writer.destroy();
    reader.destroy();
  }
}

function openPresenceRoom() {
  return new Promise((resolveOpen, reject) => {
    const socket = new WebSocket(getPresenceWebSocketUrl(host, room));
    const timer = setTimeout(() => {
      finish(new Error("no presence snapshot within 10000ms"));
    }, 10_000);

    function finish(error) {
      clearTimeout(timer);
      // Closing a socket that is still connecting emits an error; ignore it.
      socket.removeAllListeners();
      socket.on("error", () => {});
      socket.close();
      if (error) reject(error);
      else resolveOpen();
    }

    socket.on("message", (data) => {
      if (JSON.parse(String(data)).type === "presence-sync") finish();
    });
    socket.on("error", finish);
    socket.on("close", (code, reason) => {
      finish(new Error(`presence socket closed: ${code} ${reason}`));
    });
  });
}

// Unlike the room provider above, a raw socket does not reconnect by itself.
async function checkPresence() {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      return await openPresenceRoom();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      console.log(`presence: retrying after: ${error.message}`);
      await sleep(3_000);
    }
  }
}

console.log(`Checking ${host}, room ${room}`);
const checks = [
  ["room loads and relays changes", checkRoomRelaysChanges()],
  ["presence responds", checkPresence()],
];
const results = await Promise.allSettled(checks.map(([, check]) => check));
results.forEach((result, index) => {
  const [name] = checks[index];
  if (result.status === "fulfilled") console.log(`ok: ${name}`);
  else console.error(`FAILED: ${name}: ${result.reason?.message}`);
});
process.exit(results.every(({ status }) => status === "fulfilled") ? 0 : 1);
