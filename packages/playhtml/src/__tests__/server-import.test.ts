// ABOUTME: Checks that the lit-html copy bundled into playhtml loads without a DOM.
// ABOUTME: Server-rendered apps (Next.js, Astro) import playhtml in Node before any browser exists.
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import type { Plugin } from "vite";
import { expect, it, vi } from "vitest";
import config from "../../vite.config";

// Only the config object is needed; esbuild can't load under jsdom.
vi.mock("vite", () => ({ defineConfig: (value: unknown) => value }));
vi.mock("vite-plugin-dts", () => ({ default: () => ({ name: "dts" }) }));

it.each(["lit-html", "lit-html/directives/repeat.js"])(
  "bundles a %s that Node can import",
  (id) => {
    const plugin = (config.plugins as Plugin[]).find(
      ({ name }) => name === "lit-html-for-server-import",
    );
    const resolveId = plugin?.resolveId as unknown as (
      id: string,
    ) => string | undefined;
    const file = resolveId(id);
    expect(file).toBeDefined();
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `await import(${JSON.stringify(pathToFileURL(file!).href)}); console.log(typeof document);`,
      ],
      { encoding: "utf8" },
    );
    expect(output.trim()).toBe("undefined");
  },
);
