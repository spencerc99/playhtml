// ABOUTME: Verifies can-duplicate resolves its template by bare id, #id, or selector.
// ABOUTME: Locks in that clone ids derive from the resolved template's own id.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { playhtml, resetPlayHTML } from "../index";

async function setupDuplicateButton(duplicateAttr: string, templateMarkup: string) {
  document.body.innerHTML = `
    ${templateMarkup}
    <button id="clone-btn" can-duplicate="${duplicateAttr}">clone</button>
  `;
  const button = document.getElementById("clone-btn")!;
  await playhtml.setupPlayElementForTag(button, "can-duplicate");
  return button;
}

describe("can-duplicate element reference resolution", () => {
  beforeEach(async () => {
    (globalThis as any).PLAYHTML_TEST_DISABLE_AUTO_SYNC = false;
    (globalThis as any).PLAYHTML_TEST_PROVIDER_THROW = false;
    (globalThis as any).PLAYHTML_TEST_PROVIDERS = [];
    await resetPlayHTML();
    document.body.innerHTML = "";
    delete (window as any).playhtml;
    delete document.documentElement.dataset.playhtml;
    await playhtml.init({});
    // The room's saved clones outlive resetPlayHTML.
    playhtml.deleteElementData("can-duplicate", "clone-btn");
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await resetPlayHTML();
    document.body.innerHTML = "";
  });

  it("resolves a bare id and clones it on click", async () => {
    const button = await setupDuplicateButton(
      "bunny-template",
      `<div id="bunny-template">bunny</div>`,
    );

    button.click();
    await new Promise((r) => queueMicrotask(r));

    const clones = document.querySelectorAll("[id^='bunny-template-']");
    expect(clones.length).toBe(1);
  });

  it("resolves an id with a leading #", async () => {
    const button = await setupDuplicateButton(
      "#bunny-template",
      `<div id="bunny-template">bunny</div>`,
    );

    button.click();
    await new Promise((r) => queueMicrotask(r));

    // Clone id is prefixed with the resolved element's own id, not the raw "#..." value.
    const clones = document.querySelectorAll("[id^='bunny-template-']");
    expect(clones.length).toBe(1);
    expect(document.querySelector("[id^='#']")).toBeNull();
  });

  it("resolves a CSS selector to the template element", async () => {
    const button = await setupDuplicateButton(
      ".bunny-template",
      `<div id="bunny-template" class="bunny-template">bunny</div>`,
    );

    button.click();
    await new Promise((r) => queueMicrotask(r));

    const clones = document.querySelectorAll("[id^='bunny-template-']");
    expect(clones.length).toBe(1);
  });

  it("keeps two triggers' clones apart", async () => {
    document.body.innerHTML = `
      <div id="cats"><b id="cat">cat</b> <i>end</i></div>
      <div id="dogs"><b id="dog">dog</b> <i>end</i></div>
      <button id="cat-btn" can-duplicate="cat">cat</button>
      <button id="dog-btn" can-duplicate="dog">dog</button>
    `;
    for (const id of ["cat-btn", "dog-btn"]) {
      const button = document.getElementById(id)!;
      await playhtml.setupPlayElementForTag(button, "can-duplicate");
      button.click();
      await new Promise((r) => queueMicrotask(r));
    }

    expect(document.querySelectorAll("#cats > [id^='cat-']").length).toBe(1);
    expect(document.querySelectorAll("#dogs > [id^='dog-']").length).toBe(1);
  });

  it("restores clones when the trigger and its clones leave and come back", async () => {
    const markup = `<div id="bunny-template">bunny</div>`;
    const button = await setupDuplicateButton("bunny-template", markup);
    button.click();
    await new Promise((r) => queueMicrotask(r));

    playhtml.removePlayElement(button);
    await setupDuplicateButton("bunny-template", markup);
    expect(document.querySelectorAll("[id^='bunny-template-']").length).toBe(1);
  });

  it("does not clone twice when the trigger is set up again next to its clones", async () => {
    const button = await setupDuplicateButton(
      "bunny-template",
      `<div id="bunny-template">bunny</div>`,
    );
    button.click();
    await new Promise((r) => queueMicrotask(r));

    playhtml.removePlayElement(button);
    await playhtml.setupPlayElementForTag(button, "can-duplicate");
    expect(document.querySelectorAll("[id^='bunny-template-']").length).toBe(1);
  });

  it("removes clones whose ids leave the shared list", async () => {
    const button = await setupDuplicateButton(
      "bunny-template",
      `<div id="bunny-template">bunny</div>`,
    );
    button.click();
    button.click();
    await new Promise((r) => queueMicrotask(r));
    expect(document.querySelectorAll("[id^='bunny-template-']").length).toBe(2);

    const handle = playhtml.getHandle("clone-btn", "can-duplicate");
    const [, kept] = handle.getData() as string[];
    handle.setData([kept]);
    await new Promise((r) => queueMicrotask(r));

    const clones = document.querySelectorAll("[id^='bunny-template-']");
    expect(Array.from(clones, (clone) => clone.id)).toEqual([kept]);
  });

  it("does not push clone data when the template is missing", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const button = await setupDuplicateButton("does-not-exist", "");

    button.click();
    await new Promise((r) => queueMicrotask(r));

    expect(document.querySelectorAll("[id^='does-not-exist-']").length).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(
      'can-duplicate element (clone-btn) duplicate element ("does-not-exist") not found.',
    );
    expect(errorSpy).toHaveBeenCalledWith(
      "Element does-not-exist not found. Cannot duplicate.",
    );
  });
});
