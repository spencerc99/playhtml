// ABOUTME: Keeps the background service worker running until a long database job is done.
// ABOUTME: Chrome stops a worker after 30 idle seconds, and database work does not count as activity.

// Under Chrome's 30 seconds, with room for a late timer.
const TOUCH_INTERVAL_MS = 20_000;

type ExtensionRuntime = { getPlatformInfo?: () => unknown };

function touchRuntime(): void {
  // Any extension call restarts the idle clock.
  const runtime = (globalThis as { chrome?: { runtime?: ExtensionRuntime } })
    .chrome?.runtime;
  void Promise.resolve(runtime?.getPlatformInfo?.()).catch(() => {});
}

/** Settles as `work` does, and keeps the service worker from idling out until then. */
export async function keepAwake<T>(work: Promise<T>): Promise<T> {
  const timer = setInterval(touchRuntime, TOUCH_INTERVAL_MS);
  try {
    return await work;
  } finally {
    clearInterval(timer);
  }
}
