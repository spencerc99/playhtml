// ABOUTME: Builds the srcdoc wrapper used by playground and docs example iframes.
// ABOUTME: Injects the playhtml import, shared room, and optional development panel.

/**
 * CDN URL recipes import playhtml from, so their source works unchanged when
 * pasted into any hosted HTML file. Inside the preview iframe the importmap
 * points this URL at the in-repo build instead.
 */
export const PLAYHTML_CDN_URL = "https://cdn.jsdelivr.net/npm/playhtml";

/**
 * The CDN URL recipes used before jsDelivr. Saved drafts and remix links keep
 * their source verbatim, so the importmap has to cover it too: otherwise they
 * load a second copy of playhtml that never gets the forced room.
 */
export const LEGACY_PLAYHTML_CDN_URL = "https://unpkg.com/playhtml@latest";

export type IframeTemplateArgs = {
  /** Recipe source. Must be a complete <!doctype html> document. */
  recipeHtml: string;
  /** Self-contained URL for the built PlayHTML module. */
  playhtmlUrl: string;
  /** Room id the iframe's playhtml should join. */
  roomId: string;
  /** Whether the playground development panel should open below the recipe. */
  showDevPanel?: boolean;
  /** Let the host page's demo frame show through the recipe's own page color. */
  transparentBackground?: boolean;
};

// Inlined dev-panel-bottom CSS. Originally lived as a separate stylesheet at
// /docs/playground/dev-panel-bottom.css and was loaded via <link>, but
// Astro's dev server blocks cross-origin subresource fetches from sandboxed
// iframes (Sec-Fetch-Site: cross-site, no-cors). Inlining sidesteps that
// entirely and keeps the iframe self-contained for srcdoc loading.
const DEV_PANEL_BOTTOM_CSS = `
#playhtml-dev-root[data-position="bottom"] .ph-bar {
  top: auto;
  right: 0;
  bottom: 0;
  left: 0;
  width: 100% !important;
  height: 240px;
  border-left: none;
  border-top: 3px solid #3d3833;
  flex-direction: column;
}
#playhtml-dev-root[data-position="bottom"] .ph-bar-content {
  flex: 1;
  min-width: 0;
}
#playhtml-dev-root[data-position="bottom"] .ph-resize-handle {
  width: 100%;
  height: 6px;
  cursor: ns-resize;
  border-right: none;
  border-bottom: 1px solid #8a8279;
  flex-direction: row;
}
#playhtml-dev-root[data-position="bottom"] .ph-resize-handle::after {
  width: 40px;
  height: 2px;
}
#playhtml-dev-root[data-position="bottom"] .ph-trigger {
  bottom: 0;
  right: 16px;
  border-bottom: none;
  border-right: 3px solid;
  border-right-color: #6b6560;
}
`;

/**
 * Build the srcdoc string for the playground iframe.
 *
 * Strategy: the recipe's source is a complete HTML document (the playground
 * authors recipes as full pages, see _starter.ts). We inject our wrappers
 * by string-splicing into the recipe's <head>:
 *
 *   1. Importmap that points the recipe's CDN import (and the bare
 *      "playhtml" specifier older edits may still use) at the in-repo build.
 *   2. Inline <style> with dev-panel-bottom override CSS (inlined to avoid
 *      Astro dev-server cross-origin block on sandboxed iframe subresources).
 *   3. A small bootstrap script that overrides playhtml.init's room option
 *      and configures the development panel for the current surface.
 */
export function buildIframeSrcdoc(args: IframeTemplateArgs): string {
  const {
    recipeHtml,
    playhtmlUrl,
    roomId,
    showDevPanel = true,
    transparentBackground = false,
  } = args;

  // The recipe's <script type="module"> calls `playhtml.init({...})`. We
  // need to override that init's `room` option so the iframe joins the
  // editor's chosen room (private editor room or remix sessionId room)
  // instead of the URL-derived default. We do this by monkey-patching
  // playhtml.init in a script that runs BEFORE the recipe's module script.
  //
  // We also run a MutationObserver to catch the dev panel root the moment
  // playhtml mounts it, set data-position, and auto-open it.
  const developmentPanelBootstrap = showDevPanel
    ? `
  let positioned = false;
  let opened = false;
  const obs = new MutationObserver(() => {
    const root = document.getElementById("playhtml-dev-root");
    if (!root) return;
    if (!positioned) {
      root.dataset.position = "bottom";
      positioned = true;
    }
    if (!opened) {
      const trigger = root.querySelector(".ph-trigger");
      if (trigger instanceof HTMLElement && trigger.style.display !== "none") {
        trigger.click();
        opened = true;
        obs.disconnect();
      }
    }
  });
  obs.observe(document.documentElement, { childList: true, subtree: true });`
    : `
  const panelStyles = document.createElement("style");
  panelStyles.textContent = "#playhtml-dev-root { display: none !important; }";
  document.head.append(panelStyles);`;

  const serializedPlayhtmlUrl = JSON.stringify(playhtmlUrl);
  const serializedRoomId = JSON.stringify(roomId).replaceAll("<", "\\u003c");
  const bootstrap = `
<script type="importmap">
{
  "imports": {
    "playhtml": ${serializedPlayhtmlUrl},
    ${JSON.stringify(PLAYHTML_CDN_URL)}: ${serializedPlayhtmlUrl},
    ${JSON.stringify(LEGACY_PLAYHTML_CDN_URL)}: ${serializedPlayhtmlUrl}
  }
}
</script>
<style>${DEV_PANEL_BOTTOM_CSS}</style>
<script>
  function makeMemoryStorage() {
    const values = new Map();
    return {
      get length() { return values.size; },
      clear() { values.clear(); },
      getItem(key) { return values.has(String(key)) ? values.get(String(key)) : null; },
      key(index) { return Array.from(values.keys())[index] ?? null; },
      removeItem(key) { values.delete(String(key)); },
      setItem(key, value) { values.set(String(key), String(value)); },
    };
  }

  for (const storageName of ["localStorage", "sessionStorage"]) {
    try {
      window[storageName].length;
    } catch {
      Object.defineProperty(window, storageName, { value: makeMemoryStorage() });
    }
  }

</script>
<script type="module">
  // Monkey-patch playhtml.init to inject our roomId. Static import (not
  // dynamic) so the bootstrap's body runs before the recipe's <script
  // type="module"> body — both modules await the same playhtml import,
  // but document order determines which body runs first once the module
  // record resolves. With a static import the patch lands BEFORE the
  // recipe's call to playhtml.init runs.
  import { playhtml } from "playhtml";
  const FORCED_ROOM = ${serializedRoomId};
  const originalInit = playhtml.init;
  playhtml.init = function patchedInit(opts) {
    return originalInit.call(this, { ...(opts ?? {}), room: FORCED_ROOM });
  };

  ${developmentPanelBootstrap}
</script>
`;

  // Appended after the recipe so it wins over the recipe's own page color.
  const backgroundOverride = transparentBackground
    ? `<style>html, :root, body { background: transparent !important; }</style>`
    : "";

  // Splice bootstrap into the recipe's <head>. Recipes are expected to have
  // a <head> tag; if not, fall back to inserting after <html>.
  const headIdx = recipeHtml.search(/<head[^>]*>/i);
  if (headIdx === -1) {
    // No <head> — wrap minimally
    return `<!doctype html><html><head>${bootstrap}</head><body>${recipeHtml}${backgroundOverride}</body></html>`;
  }
  const insertAfter = recipeHtml.indexOf(">", headIdx) + 1;
  return (
    recipeHtml.slice(0, insertAfter) +
    bootstrap +
    recipeHtml.slice(insertAfter) +
    backgroundOverride
  );
}
