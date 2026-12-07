// ABOUTME: Builds only the trails bench as a static folder, to run in browsers without the dev server.
// ABOUTME: BENCH_OUT=/tmp/bench npx vite build --config trails-bench/bench.vite.config.mjs (from extension/website).

import path from "path";
import base from "../vite.config.ts";

export default {
  ...base,
  base: "./",
  publicDir: false,
  build: {
    ...base.build,
    outDir: process.env.BENCH_OUT ?? path.resolve(__dirname, "../dist-trails-bench"),
    emptyOutDir: true,
    rollupOptions: { input: path.resolve(__dirname, "index.html") },
  },
};
