// ABOUTME: A cursor client reference that keeps working when playhtml changes rooms.
// ABOUTME: playhtml replaces its cursor client on a room change; a held one goes dead.

interface ConfigurableCursorClient {
  configure(options: object): void;
}

/**
 * Wraps playhtml's cursor client so every call reaches the current one, and
 * options set through `configure` are applied again to each replacement.
 */
export function createLiveCursorClient<T extends ConfigurableCursorClient>(
  getCurrent: () => T | null,
): { client: T; destroy: () => void } {
  let client = getCurrent() as T;
  let configured: object = {};
  const current = (): T => {
    const latest = getCurrent();
    if (latest && latest !== client) {
      client = latest;
      client.configure(configured);
    }
    return client;
  };

  const live = new Proxy(client, {
    get(_target, property) {
      const owner = current();
      if (property === "configure") {
        return (options: object) => {
          configured = { ...configured, ...options };
          owner.configure(options);
        };
      }
      const value = Reflect.get(owner, property, owner);
      return typeof value === "function" ? value.bind(owner) : value;
    },
  });

  const onNavigated = () => void current();
  document.addEventListener("playhtml:navigated", onNavigated);
  return {
    client: live,
    destroy: () =>
      document.removeEventListener("playhtml:navigated", onNavigated),
  };
}
