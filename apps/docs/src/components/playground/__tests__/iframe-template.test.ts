// ABOUTME: Verifies recipe iframes receive the requested room and panel behavior.
// ABOUTME: Protects the shared wrapper used by full playground and inline docs embeds.
import { describe, expect, it } from "vitest";
import { PLAYHTML_CDN_URL, buildIframeSrcdoc } from "../iframe-template";
import { playableRecipes } from "../recipes";

const recipeHtml =
  "<!doctype html><html><head><title>Test</title></head><body></body></html>";

describe("buildIframeSrcdoc", () => {
  it("injects the shared room and hides development chrome for docs embeds", () => {
    const result = buildIframeSrcdoc({
      recipeHtml,
      playhtmlUrl: "blob:test",
      roomId: "example-test-abcd1234",
      showDevPanel: false,
    });

    expect(result).toContain('const FORCED_ROOM = "example-test-abcd1234"');
    expect(result).toContain(
      "#playhtml-dev-root { display: none !important; }",
    );
    expect(result).toContain(
      'for (const storageName of ["localStorage", "sessionStorage"])',
    );
    expect(result).toContain("makeMemoryStorage()");
    expect(result).not.toContain("trigger.click()");
  });

  it("opens the development panel in the playground", () => {
    const result = buildIframeSrcdoc({
      recipeHtml,
      playhtmlUrl: "blob:test",
      roomId: "edit-test-abcd1234",
    });

    expect(result).toContain("trigger.click()");
    expect(result).toContain('root.dataset.position = "bottom"');
  });

  it("escapes room ids before embedding them in an inline script", () => {
    const result = buildIframeSrcdoc({
      recipeHtml,
      playhtmlUrl: "blob:test",
      roomId: "</script><script>window.injected = true</script>",
    });

    expect(result).not.toContain("</script><script>window.injected");
    expect(result).toContain("\\u003c/script>\\u003cscript>window.injected");
  });

  it("points the CDN import every recipe uses at the in-repo build", () => {
    const result = buildIframeSrcdoc({
      recipeHtml,
      playhtmlUrl: "blob:test",
      roomId: "edit-test-abcd1234",
    });

    expect(result).toContain(`"${PLAYHTML_CDN_URL}": "blob:test"`);
    expect(result).toContain('"playhtml": "blob:test"');
  });

  it("points the old unpkg import in saved drafts and remixes at the same build", () => {
    const result = buildIframeSrcdoc({
      recipeHtml,
      playhtmlUrl: "blob:test",
      roomId: "edit-test-abcd1234",
    });
    const importmap = result.match(
      /<script type="importmap">([\s\S]*?)<\/script>/,
    )?.[1];

    expect(JSON.parse(importmap ?? "").imports).toEqual({
      playhtml: "blob:test",
      "https://cdn.jsdelivr.net/npm/playhtml": "blob:test",
      "https://unpkg.com/playhtml@latest": "blob:test",
    });
  });

  it("keeps recipe sources copy-pasteable into any hosted page", () => {
    for (const recipe of playableRecipes) {
      expect(recipe.html).toContain(`from "${PLAYHTML_CDN_URL}"`);
      expect(recipe.html).not.toMatch(/from ["']playhtml["']/);
    }
  });

  it("lets the host frame show through only when asked", () => {
    const base = { recipeHtml, playhtmlUrl: "blob:test", roomId: "r-abcd1234" };
    const override = "background: transparent !important";

    expect(buildIframeSrcdoc(base)).not.toContain(override);
    expect(
      buildIframeSrcdoc({ ...base, transparentBackground: true }).endsWith(
        `<style>html, :root, body { ${override}; }</style>`,
      ),
    ).toBe(true);
  });
});
