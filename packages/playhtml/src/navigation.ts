// ABOUTME: Navigation subsystem — detects URL changes and runs a single
// ABOUTME: handleNavigation routine, collapsing concurrent triggers.

type Handler = () => Promise<void>;

export interface NavigationController {
  trigger(): Promise<void>;
  destroy(): void;
}

export function createNavigationController(
  handler: Handler,
  /** Called when a trigger has to wait for the handler that is running. */
  onQueued?: () => void,
): NavigationController {
  let isRunning = false;
  let queued = false;
  let destroyed = false;

  async function trigger(): Promise<void> {
    if (destroyed) return;
    if (isRunning) {
      queued = true;
      onQueued?.();
      return;
    }
    isRunning = true;
    try {
      await handler();
    } finally {
      isRunning = false;
      if (queued && !destroyed) {
        queued = false;
        await trigger();
      }
    }
  }

  return {
    trigger,
    destroy() {
      destroyed = true;
      queued = false;
    },
  };
}

export function attachNavigationListeners(
  ctrl: NavigationController,
): () => void {
  let handledUrl = window.location.href;
  const onPopState = () => {
    handledUrl = window.location.href;
    void ctrl.trigger();
  };
  const onCurrentEntryChange = () => {
    handledUrl = window.location.href;
    void ctrl.trigger();
  };
  // Some WebKit builds fire no currententrychange for pushState/replaceState,
  // only navigatesuccess.
  const onNavigateSuccess = () => {
    if (window.location.href !== handledUrl) onCurrentEntryChange();
  };

  window.addEventListener("popstate", onPopState);

  // Read the URL after the navigation commits, including pushState/replaceState.
  const nav = (window as any).navigation;
  if (nav && typeof nav.addEventListener === "function") {
    nav.addEventListener("currententrychange", onCurrentEntryChange);
    nav.addEventListener("navigatesuccess", onNavigateSuccess);
  }

  return () => {
    window.removeEventListener("popstate", onPopState);
    if (nav && typeof nav.removeEventListener === "function") {
      nav.removeEventListener("currententrychange", onCurrentEntryChange);
      nav.removeEventListener("navigatesuccess", onNavigateSuccess);
    }
  };
}

export function dispatchNavigated(room: string): void {
  document.dispatchEvent(
    new CustomEvent("playhtml:navigated", { detail: { room } }),
  );
}
