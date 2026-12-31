// ABOUTME: Names the sync rooms a page uses, the way playhtml names them in a browser.
// ABOUTME: Refuses any server that isn't on this computer, so a crowd can't reach real people.

export function pageRoom(host: string, slug: string): string {
  // playhtml drops a trailing ".ext" from the path when it names a room.
  return encodeURIComponent(
    `${host}-/wiki/${slug}`.replace(/\.[^/.]+$/, (end) =>
      end.includes("/") ? end : "",
    ),
  );
}

export function lobbyRoom(host: string): string {
  return encodeURIComponent(`${host}-lobby`);
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function assertLocal(address: string): string {
  const { hostname } = new URL(
    address.includes("://") ? address : `ws://${address}`,
  );
  if (!LOCAL_HOSTS.has(hostname)) {
    throw new Error(
      `A crowd only runs against this computer. Refusing to connect to ${hostname}.`,
    );
  }
  return address;
}
