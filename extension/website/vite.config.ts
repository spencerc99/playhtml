// ABOUTME: Vite configuration for the wewere.online site (marketing pages + experiments).
// ABOUTME: Multi-page glob discovery, @movement alias to ./shared, @extension alias for preview pages.

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import directedit from "directedit";
import agentation from "../../scripts/vite-plugin-agentation.mjs";
import path from "path";
import { glob } from "glob";

// Benches that only work with files on a developer's machine. `vite dev`
// still serves them; production builds leave them out.
const DEV_ONLY_PAGES = [
  // Reads a gitignored local scraps export.
  "scraps-strip-dev",
  // Frame-time bench for the page overlay's trails; a tool, not a page.
  "trails-bench",
];

// https://vitejs.dev/config/
export default defineConfig({
  // directedit: Alt+E to edit copy in place. Saves to source in dev; on Cloudflare
  // preview builds it copies a `npx directedit apply` command. Not in main builds.
  // Agentation (feedback toolbar) follows the same rule: dev and preview builds only.
  plugins: [directedit(), agentation(), react()],
  resolve: {
    alias: {
      "@movement": path.resolve(__dirname, "./shared"),
      "@extension": path.resolve(__dirname, "../src"),
      // Extension social code (bottles, inventory) imports webextension-polyfill;
      // on the site there's no extension context, so alias it to a small shim
      // (getURL → /asset paths, storage.local → localStorage). Lets the social
      // playground run the real initGlobalFeatures unchanged.
      "webextension-polyfill": path.resolve(
        __dirname,
        "./shared/webext-shim.ts",
      ),
      playhtml: path.resolve(__dirname, "../../packages/playhtml/src/index.ts"),
      "@playhtml/react": path.resolve(__dirname, "../../packages/react/src"),
      "@playhtml/common": path.resolve(__dirname, "../../packages/common/src"),
      "@playhtml/extension-types": path.resolve(
        __dirname,
        "../../packages/extension-types/src",
      ),
      // Bun's hoisting puts react@19 in extension/node_modules and react@18 at
      // the workspace root. Node's upward resolution from extension/website/
      // hits the @19 copy first, even though the website declares @18.3.1.
      // Force every bare `react`/`react-dom` import to the root copy so all
      // consumers (including downshift) share one React instance — otherwise
      // hooks throw "Invalid hook call".
      react: path.resolve(__dirname, "../../node_modules/react"),
      "react-dom": path.resolve(__dirname, "../../node_modules/react-dom"),
    },
    dedupe: ["react", "react-dom"],
  },
  build: {
    // The internet map viewer loads its data with a top-level await, which
    // Vite's default target predates. Every browser the site supports has had
    // it for years.
    target: "es2022",
    rollupOptions: {
      input: glob.sync(path.resolve(__dirname, "**/*.html"), {
        ignore: [
          "**/node_modules/**",
          "**/dist/**",
          ...DEV_ONLY_PAGES.map((page) => path.resolve(__dirname, page, "**")),
        ],
      }),
    },
    emptyOutDir: true,
  },
});
