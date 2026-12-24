// ABOUTME: WXT build configuration for the browser extension.
// ABOUTME: Defines manifest metadata, output settings, and Vite aliases.
import { defineConfig } from "wxt";
import path from "path";

export default defineConfig({
  srcDir: "src",
  manifest: ({ browser }) => ({
    name: "we were online",
    description:
      "A quiet portrait of your time online. See who else is here, chat, and collect traces of where you've been.",
    permissions: [
      "storage",
      "tabs",
      "alarms",
      ...(browser === "safari" ? [] : ["idle", "webNavigation"]),
      "unlimitedStorage",
    ],
    // tabs.captureVisibleTab (portrait "save image") only accepts the literal
    // <all_urls> host permission or activeTab; http/https patterns are refused.
    // Safari keeps the narrower origins its website-access flow requests.
    host_permissions:
      browser === "safari" ? ["http://*/*", "https://*/*"] : ["<all_urls>"],
    // The scraps page's opt-in picture search runs its model as WebAssembly,
    // which extension pages may only compile with 'wasm-unsafe-eval'.
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
    action: {
      default_title: "we were online",
    },
    // Firefox lets extensions own the new tab and asks the person to keep or
    // undo it, so the history page is the real new tab there: the address bar
    // stays empty and focused. Chromium has no way to make an override opt-in,
    // so it uses the runtime redirect in features/newtab/takeover.ts instead.
    ...(browser === "firefox"
      ? { chrome_url_overrides: { newtab: "walking-record.html" } }
      : {}),
    commands: {
      "open-inventory": {
        suggested_key: {
          default: "Ctrl+Shift+B", // Windows/Linux — B for bag (E is the emote wheel; Ctrl+Shift+I is DevTools)
          mac: "Command+Shift+I", // free on mac Chrome/Edge/Firefox (DevTools = Cmd+Option+I)
        },
        description: "Open the we-were-online inventory at the cursor",
      },
    },
    web_accessible_resources: [
      {
        resources: [
          "content-scripts/content.css",
          "installation.js",
          "historical-overlay.js",
          "inventory/*",
        ],
        matches: ["<all_urls>"],
      },
    ],
    browser_specific_settings: {
      gecko: {
        id: "we-were-online@spencerchang.com",
        data_collection_permissions: {
          required: ["browsingActivity", "websiteActivity"],
          optional: ["technicalAndInteraction"],
        },
      },
    },
  }),
  hooks: {
    // The runtime for the scraps page's picture-reading model ships with the
    // extension, since extension pages may not load code from elsewhere.
    "build:publicAssets": (_wxt, files) => {
      const dist = path.resolve(
        __dirname,
        "../node_modules/@huggingface/transformers/dist",
      );
      for (const file of [
        "ort-wasm-simd-threaded.jsep.mjs",
        "ort-wasm-simd-threaded.jsep.wasm",
      ]) {
        files.push({
          absoluteSrc: path.join(dist, file),
          relativeDest: `ort/${file}`,
        });
      }
    },
    "build:manifestGenerated": (wxt, manifest) => {
      if (wxt.config.browser === "safari" && manifest.options_ui) {
        delete manifest.options_ui.open_in_tab;
      }
    },
  },
  modules: ["@wxt-dev/module-react"],
  outDir: process.env.WXT_OUT_DIR || "dist",
  // Force ASCII output so Chrome doesn't reject content scripts as "not UTF-8
  // encoded" — esbuild can emit non-ASCII characters in string literals which
  // Chrome's manifest loader misidentifies as invalid encoding.
  vite: () => ({
    esbuild: {
      charset: "ascii",
    },
    resolve: {
      alias: {
        "@extension": path.resolve(__dirname, "src"),
        "@movement": path.resolve(__dirname, "website/shared"),
        "@playhtml/extension-types": path.resolve(
          __dirname,
          "../packages/extension-types/src/index.ts",
        ),
      },
    },
  }),
});
