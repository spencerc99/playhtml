// ABOUTME: Tests which typing events have their text hidden by the Worker.
// ABOUTME: Covers field names, sign-in pages, and what is kept of a hidden event.

import { describe, expect, it } from "vitest";
import { hideSecretTyping } from "../lib/secretTyping";

const PAGE = "https://example.com/notes";

function typing(t: string | undefined, text = "hello you") {
  return {
    x: 0.5,
    y: 0.5,
    ...(t === undefined ? {} : { t }),
    event: "type",
    sequence: [
      { action: "type", text, timestamp: 0 },
      { action: "backspace", deletedCount: 2, timestamp: 300 },
    ],
  };
}

function shownText(t: string | undefined, url: unknown = PAGE): string {
  const data = hideSecretTyping("keyboard", typing(t), url) as ReturnType<
    typeof typing
  >;
  return data.sequence[0].text!;
}

describe("hideSecretTyping", () => {
  it.each([
    "#password",
    "#user_pass",
    "#userPass",
    ".PasswordInput",
    "#Passwd",
    "#new-pwd",
    "#cvv",
    "#cardNumber",
    "#card-number",
    "#security_code",
    "#otp",
    "#mfa-code",
    ".totp-input",
    "#one-time-code",
    "#verificationCode",
    "#pin",
    "#passField",
    "#otpCode",
    "#pinCode",
    "#mfaCode",
    "#userPin",
    "#smsOtp",
    "#OTPCode",
    "#PINInput",
    "#2FACode",
    "#user2FACode",
    "#user2FA",
    "#code2fa",
    "#twoFA",
    "#SMSOTP",
    "#otpcode",
    "#pincode",
    "#emailotp",
    "#userpass",
    "#pass1",
    "#user_pw",
    "#cc-number",
    "#creditCardNumber",
    "#cc-exp",
    "#cardCsc",
    "#authentication_code",
    "#confirmationCode",
    "#backup-code",
    "#recoveryCode",
    "#loginCode",
    "#ssn",
    "#apiKey",
    "#contrase\u00f1a",
  ])("hides everything typed in %s", (selector) => {
    expect(shownText(selector)).toBe("█".repeat(9));
  });

  it.each([
    "#search",
    ".comment-box",
    "textarea",
    "#passenger-name",
    "#spinner",
    "#pinned-note",
    "#compass",
    "#bypassReason",
    "#spin",
    "#opinion",
    "#cardTitle",
    "#company",
    "#adoption",
    "#promoCode",
    "#postcode",
    "#country-code",
    "#codeEditor",
    "#tokenizer",
    "#verifyEmail",
    "#author-name",
    undefined,
  ])("leaves typing in %s alone", (selector) => {
    expect(shownText(selector)).toBe("hello you");
  });

  it.each([
    "https://example.com/login",
    "https://example.com/users/sign_in",
    "https://example.com/sign-up?next=1",
    "https://login.example.com/",
    "https://example.com/account/register",
    "https://example.com/auth/start",
    "https://auth.example.com/",
    "https://example.com/reset-password",
    "https://example.com/two-factor",
    "https://example.com/index.php?action=login",
    "https://example.com/app#/login",
  ])("hides typing in an unnamed field on %s", (url) => {
    expect(shownText(".form-control", url)).toBe("█".repeat(9));
  });

  it.each([
    "https://www.theregister.com/",
    "https://example.com/authors/one",
    "https://example.com/designing",
    "https://example.com/blog-in-brief",
    "https://example.com/search?q=register",
    "https://example.com/results?query=how+to+login",
    undefined,
  ])("leaves an ordinary field on %s alone", (url) => {
    expect(shownText(".form-control", url)).toBe("hello you");
  });

  it.each(["123456", "4242 4242 4242 4242", "42-42-42", "1\u25883\u2588"])(
    "hides the number %s in a field with an ordinary name",
    (text) => {
      const data = hideSecretTyping("keyboard", typing(".input", text), PAGE);
      expect((data as ReturnType<typeof typing>).sequence[0].text).toBe(
        "\u2588".repeat(text.length),
      );
    },
  );

  it.each([
    ["corrected", "4242424x", 1, "242424242"],
    ["cleared", "4242424242424242", 16, "hello"],
    ["cleared after a typo", "4242424242424242x", 17, "hello"],
  ])(
    "hides a long number that was %s midway",
    (_, first, deletedCount, then) => {
      const data = {
        t: ".input",
        sequence: [
          { action: "type", text: first, timestamp: 0 },
          { action: "backspace", deletedCount, timestamp: 100 },
          { action: "type", text: then, timestamp: 200 },
        ],
      };
      const { sequence } = hideSecretTyping(
        "keyboard",
        data,
        PAGE,
      ) as typeof data;
      expect(sequence.map((step) => step.text)).toEqual([
        "\u2588".repeat(first.length),
        undefined,
        "\u2588".repeat(then.length),
      ]);
    },
  );

  it("leaves an address that starts with a number alone when its end is corrected", () => {
    const data = {
      t: ".input",
      sequence: [
        { action: "type", text: "1234 Main Stx", timestamp: 0 },
        { action: "backspace", deletedCount: 1, timestamp: 100 },
        { action: "type", text: "reet", timestamp: 200 },
      ],
    };
    expect(hideSecretTyping("keyboard", data, PAGE)).toBe(data);
  });

  it.each(["42", "room 1234", "2 eggs, 100 g flour"])(
    "leaves %s in a field with an ordinary name",
    (text) => {
      const data = typing(".input", text);
      expect(hideSecretTyping("keyboard", data, PAGE)).toBe(data);
    },
  );

  it("keeps timing, deletions, and position, and does not change its input", () => {
    const data = typing("#password");
    expect(hideSecretTyping("keyboard", data, PAGE)).toEqual({
      ...data,
      sequence: [
        { ...data.sequence[0], text: "█".repeat(9) },
        data.sequence[1],
      ],
    });
    expect(data.sequence[0].text).toBe("hello you");
  });

  it("stays fast on a very long field name", () => {
    const started = performance.now();
    expect(shownText("verif".repeat(200_000))).toBe("hello you");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("returns other events and malformed typing as they are", () => {
    const click = { event: "click", t: "#password" };
    expect(hideSecretTyping("cursor", click, PAGE)).toBe(click);
    for (const data of [null, "text", { t: "#password", sequence: null }]) {
      expect(hideSecretTyping("keyboard", data, PAGE)).toBe(data);
    }
    expect(
      hideSecretTyping(
        "keyboard",
        { t: "#password", sequence: [null, 3, { text: 5 }] },
        PAGE,
      ),
    ).toEqual({ t: "#password", sequence: [null, 3, { text: 5 }] });
  });
});
