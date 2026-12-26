// ABOUTME: Tests which fields are judged to hold a secret from their name, label, and hints.
// ABOUTME: Covers single-line, multi-line, and editable boxes, and ordinary ones that stay recorded.

import { afterEach, describe, expect, it } from "vitest";
import { isSecretField } from "../utils/sensitiveFields";

function isSecret(html: string): boolean {
  document.body.innerHTML = html;
  return isSecretField(document.querySelector<HTMLElement>("[data-field]")!);
}

describe("isSecretField", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it.each([
    [
      "a named text area",
      `<textarea data-field name="secret_value"></textarea>`,
    ],
    [
      "a text area with an id",
      `<textarea data-field id="private-key"></textarea>`,
    ],
    ["a named input", `<input data-field name="apiKey">`],
    ["an input with a class", `<input data-field class="otp-digit wide">`],
    [
      "an editable box",
      `<div data-field contenteditable id="accessToken"></div>`,
    ],
    [
      "a tied label",
      `<label for="f1">Secret *</label><textarea data-field id="f1"></textarea>`,
    ],
    [
      "a wrapping label",
      `<label>Personal access token <input data-field></label>`,
    ],
    [
      "a label right before it",
      `<label>API key</label><textarea data-field></textarea>`,
    ],
    [
      "a spoken label",
      `<div data-field contenteditable aria-label="Recovery phrase or private key"></div>`,
    ],
    [
      "a label elsewhere",
      `<b id="l">Client secret</b><textarea data-field aria-labelledby="x l"></textarea>`,
    ],
    ["a hint", `<input data-field placeholder="Enter your PIN">`],
    [
      "a label with help text",
      `<label for="f2">Password (${"at least 12 letters, ".repeat(6)})</label><input data-field id="f2">`,
    ],
  ])("recognizes a secret by %s", (_, html) => {
    expect(isSecret(html)).toBe(true);
  });

  it.each([
    [
      "a comment box",
      `<label for="c">Leave a comment</label><textarea data-field id="c" name="comment"></textarea>`,
    ],
    [
      "a search box",
      `<input data-field name="q" placeholder="Search or jump to" aria-label="Search">`,
    ],
    [
      "an editor",
      `<div data-field contenteditable class="editor" aria-label="Message body"></div>`,
    ],
    [
      "a field after another field's label",
      `<label for="other">Secret</label><input data-field name="title">`,
    ],
    ["a field with no name", `<textarea data-field></textarea>`],
    [
      "a promo code",
      `<label for="p">Promo code</label><input data-field id="p">`,
    ],
    [
      "a field whose help text mentions passwords late",
      `<label for="n">Notes ${"for whoever looks after this next ".repeat(3)} not passwords</label><textarea data-field id="n"></textarea>`,
    ],
  ])("leaves %s alone", (_, html) => {
    expect(isSecret(html)).toBe(false);
  });
});
