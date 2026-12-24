// ABOUTME: Tests recognition of login, session, and signing secrets and personal details in query parameters.
// ABOUTME: Covers secret names, harmless look-alikes, secrets nested inside values, and emails or phones.

import { describe, expect, it } from "vitest";
import {
  isPersonalParam,
  isSecretParam,
  isSecretParamName,
  valueCarriesSecret,
} from "../lib/secretParams";

describe("isSecretParamName", () => {
  it.each([
    "access_token",
    "id_token",
    "refresh-token",
    "authToken",
    "code",
    "state",
    "nonce",
    "dd-nonce",
    "session_id",
    "sessionId",
    "PHPSESSID",
    "sid",
    "sig",
    "sign",
    "Signature",
    "X-Amz-Signature",
    "X-Amz-Credential",
    "AWSAccessKeyId",
    "Key-Pair-Id",
    "api_key",
    "apiKey",
    "password",
    "otp",
    "oauth_verifier",
    "SAMLRequest",
    "login_hint",
    "ticket",
    "client_secret",
    "csrf",
    "auth",
  ])("treats %s as a secret", (name) => {
    expect(isSecretParamName(name)).toBe(true);
  });

  it.each([
    "q",
    "v",
    "i",
    "keyword",
    "keywords",
    "author",
    "page",
    "id",
    "width",
    "hash",
    "cb",
    "search_query",
    "p",
    "wd",
    "text",
  ])("leaves %s alone", (name) => {
    expect(isSecretParamName(name)).toBe(false);
  });
});

describe("valueCarriesSecret", () => {
  it.each([
    "https://example.com/reset?token=abc",
    "https%3A%2F%2Fexample.com%2Freset%3Ftoken%3Dabc",
    "https%253A%252F%252Fexample.com%252Freset%253Ftoken%253Dabc",
    "https://user:pass@example.com/",
    "callback?code=4/0AY0e",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123",
    "pasted0key0AbCdEfGh1jKlMnOpQrStUvWx9z",
  ])("finds a secret in %s", (value) => {
    expect(valueCarriesSecret(value)).toBe(true);
  });

  it.each([
    "cats",
    "how to bake bread",
    "https://example.com/page?id=5",
    "site:example.com recipes",
  ])("finds nothing in %s", (value) => {
    expect(valueCarriesSecret(value)).toBe(false);
  });

  it("can skip the long-token check for cache-busting hashes", () => {
    const hash = "d41d8cd98f00b204e9800998ecf8427e";
    expect(valueCarriesSecret(hash)).toBe(true);
    expect(valueCarriesSecret(hash, { tokens: false })).toBe(false);
  });
});

describe("isSecretParam", () => {
  it("flags a secret name or a secret value", () => {
    expect(isSecretParam("token", "x")).toBe(true);
    expect(isSecretParam("q", "https://example.com/?session=1")).toBe(true);
    expect(isSecretParam("q", "cats")).toBe(false);
  });
});

describe("isPersonalParam", () => {
  it.each([
    ["q", "jane.doe@gmail.com"],
    ["q", "jane.doe%40gmail.com"],
    ["q", "415-555-0123"],
    ["q", "+1 (415) 555-0123"],
    ["q", "123-45-6789"],
    ["q", "reset password for my account"],
    ["email", "x"],
    ["userPhone", "x"],
  ])("flags %s=%s", (name, value) => {
    expect(isPersonalParam(name, value)).toBe(true);
  });

  it.each([
    ["q", "cats"],
    ["q", "weather in 94110"],
    ["q", "iphone 15 pro"],
    ["keyword", "how to email a pdf"],
  ])("leaves %s=%s alone", (name, value) => {
    expect(isPersonalParam(name, value)).toBe(false);
  });
});
