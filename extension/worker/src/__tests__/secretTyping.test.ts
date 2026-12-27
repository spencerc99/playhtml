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
    "#otp1input",
    "#step2pin",
    "#smsotp",
    "#confirmotp",
    "#userpin",
  ])("hides everything typed in %s", (selector) => {
    expect(shownText(selector)).toBe("█".repeat(9));
  });

  it.each([
    "#search",
    ".comment-box",
    "textarea",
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
    "#author-name",
    undefined,
  ])("leaves typing in %s alone", (selector) => {
    expect(shownText(selector)).toBe("hello you");
  });

  it.each([
    "#email",
    "#user_email",
    "#verifyEmail",
    "#EmailAddress",
    "#phoneNumber",
    "#tel-local",
    "#username",
    "#user_login",
    "#identifierId",
    "#signup-handle",
    "#name",
    "#firstName",
    "#LAST_NAME",
    "#billing_first_name",
    "#passenger-name",
    "#card-holder-name",
    "#apellidos",
    "#shipping-address1",
    "#streetAddress",
    "#txtAddrHouseNumber",
    "#dateOfBirth",
    "#dob_month",
    "#passportNumber",
    "#national-id",
    "#accountNumber",
    "#iban",
  ])(
    "hides everything typed in %s, which says who the person is",
    (selector) => {
      expect(shownText(selector)).toBe("\u2588".repeat(9));
    },
  );

  it.each([
    "#folder_name",
    "#board-name",
    "#hostname",
    "#filename",
    "#company-name",
    "#companyName",
    "#delivery-addressCity",
    "#zipCode",
    "#email-subject",
    "#emailSearch",
    "#microphone",
    "#mobile-composer-prompt",
    "#hotel",
    "#streetview",
    "#ip-address",
    "#addressBar",
    "#caliban",
  ])("leaves typing in %s alone, which many people share", (selector) => {
    expect(shownText(selector)).toBe("hello you");
  });

  it.each([
    ["whole", ["write to ada@example.com now"], ["write to ", 15, " now"]],
    ["unfinished", ["ada@"], [4]],
    ["partly hidden already", ["\u2588d\u2588@ex\u2588"], [7]],
    [
      "corrected midway",
      ["hi ada@ex", "ample.com ok"],
      ["hi ", 6, "|", 9, " ok"],
    ],
  ])("hides only the email address when it is %s", (_, texts, shown) => {
    const data = {
      t: "textarea",
      sequence: texts.map((text) => ({ action: "type", text })),
    };
    const { sequence } = hideSecretTyping(
      "keyboard",
      data,
      PAGE,
    ) as typeof data;
    expect(sequence.map((step) => step.text).join("|")).toBe(
      shown
        .map((part) =>
          typeof part === "number" ? "\u2588".repeat(part) : part,
        )
        .join(""),
    );
  });

  it.each([
    ["one letter long", ["j@example.com hi"], 0, "\u2588".repeat(13) + " hi"],
    [
      "typed after a deleted space",
      ["to ada x", "@example.com"],
      2,
      `to ${"\u2588".repeat(3)} \u2588|${"\u2588".repeat(12)}`,
    ],
    ["with an apostrophe", ["o'neil@example.com"], 0, "\u2588".repeat(18)],
  ])("hides an email address %s", (_, texts, deletedCount, shown) => {
    const data = {
      t: "textarea",
      sequence: texts.map((text, i) =>
        i === 0
          ? { action: "type", text }
          : { action: "type", text, deletedCount },
      ),
    };
    const { sequence } = hideSecretTyping(
      "keyboard",
      data,
      PAGE,
    ) as typeof data;
    expect(sequence.map((step) => step.text).join("|")).toBe(shown);
  });

  it("stays fast on very long typing", () => {
    const started = performance.now();
    const sequence = Array.from({ length: 200_000 }, () => ({
      action: "type",
      text: "ab@ c",
    }));
    hideSecretTyping("keyboard", { t: "textarea", sequence }, PAGE);
    hideSecretTyping(
      "keyboard",
      typing("textarea", "a@".repeat(500_000)),
      PAGE,
    );
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it.each(["thanks @ada", "see you @ 5", "a@"])(
    "leaves %j alone, which holds no email address",
    (text) => {
      const data = typing("textarea", text);
      expect(hideSecretTyping("keyboard", data, PAGE)).toBe(data);
    },
  );

  // Every way of writing each secret word must be hidden, so that a change
  // made for one spelling can't let another through.
  it.each([
    "password",
    "pass",
    "pwd",
    "pw",
    "passcode",
    "passphrase",
    "cvv",
    "cvc",
    "csc",
    "pin",
    "otp",
    "totp",
    "otc",
    "mfa",
    "tfa",
    "2fa",
    "ssn",
    "secret",
    "token",
    "card number",
    "cc number",
    "credit card",
    "two factor",
    "two fa",
    "one time code",
    "verification code",
    "confirmation code",
    "authentication code",
    "security code",
    "sms code",
    "login code",
    "access code",
    "backup code",
    "recovery code",
    "reset code",
    "api key",
  ])("hides %s in every spelling", (phrase) => {
    const words = phrase.split(" ");
    const title = (word: string) => word[0].toUpperCase() + word.slice(1);
    const camel = words.map((word, i) => (i ? title(word) : word)).join("");
    const pascal = words.map(title).join("");
    const kebab = words.join("-");
    const snake = words.join("_");
    const upper = words.join("").toUpperCase();
    const bases = [camel, pascal, kebab, snake, words.join(""), upper];
    const names = [
      ...bases,
      snake.toUpperCase(),
      ...bases.flatMap((base) => [
        `${base}1`,
        `${base}-1`,
        `${base}_input`,
        `${base}1input`,
        `${base}2Field`,
        `1${base}`,
        `step2${base}`,
        `step2-${base}-3`,
        `user-${base}`,
        `form_${base}_field`,
      ]),
      `user${pascal}`,
      `user${upper}`,
      `${camel}Input`,
      `${pascal}Input`,
      `${upper}Input`,
      `user${upper}Input`,
      `form2${pascal}3Input`,
    ];
    const shown = names.filter((name) =>
      [`#${name}`, `.${name}`].some(
        (selector) => shownText(selector) !== "\u2588".repeat(9),
      ),
    );
    expect(shown).toEqual([]);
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
    shownText(`${"userid".repeat(200_000)}length`);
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
