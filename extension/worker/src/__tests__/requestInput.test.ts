// ABOUTME: Tests the parsers Worker routes use for untrusted path, query, and body input.
// ABOUTME: Malformed input must come back as null or not-ok so routes answer 400.

import { describe, expect, it } from 'vitest';
import {
  decodePathSegment,
  parseOptionalIsoDate,
  parseOptionalPositiveInt,
  readBodyTextCapped,
  readJsonObject,
} from '../lib/requestInput';
import { isParticipantKey } from '../lib/participantKey';

describe('decodePathSegment', () => {
  it('decodes valid escapes and returns null for broken ones', () => {
    expect(decodePathSegment('pk_04%61b')).toBe('pk_04ab');
    expect(decodePathSegment('%E0%A4%A')).toBeNull();
    expect(decodePathSegment('%')).toBeNull();
  });
});

describe('readJsonObject', () => {
  const post = (body: string) =>
    new Request('https://worker.example/', { method: 'POST', body });

  it('returns objects and rejects null, arrays, primitives, and bad JSON', async () => {
    expect(await readJsonObject(post('{"a":1}'))).toEqual({ a: 1 });
    expect(await readJsonObject(post('null'))).toBeNull();
    expect(await readJsonObject(post('[1]'))).toBeNull();
    expect(await readJsonObject(post('"x"'))).toBeNull();
    expect(await readJsonObject(post('{'))).toBeNull();
  });
});

describe('parseOptionalIsoDate', () => {
  const params = (value: string) => new URLSearchParams({ from: value });

  it('accepts dates and ISO date-times', () => {
    expect(parseOptionalIsoDate(params('2026-11-11'), 'from')).toEqual({ ok: true, value: '2026-11-11' });
    expect(parseOptionalIsoDate(params('2026-11-11T10:00:00.000Z'), 'from').ok).toBe(true);
    expect(parseOptionalIsoDate(new URLSearchParams(), 'from')).toEqual({ ok: true, value: null });
  });

  it.each(['yesterday', '1', '2026-13-45', '2026-11-11 10:00'])('rejects %s', (value) => {
    expect(parseOptionalIsoDate(params(value), 'from')).toEqual({ ok: false });
  });

  it.each(['2026-02-31', '2026-04-31', '2025-02-29', '2026-02-30T10:00:00Z'])(
    'rejects %s, a day that does not exist',
    (value) => {
      expect(parseOptionalIsoDate(params(value), 'from')).toEqual({ ok: false });
    },
  );

  it('accepts a leap day', () => {
    expect(parseOptionalIsoDate(params('2024-02-29'), 'from').ok).toBe(true);
  });
});

describe('parseOptionalPositiveInt', () => {
  const params = (value: string) => new URLSearchParams({ limit: value });

  it('accepts positive integers and absence', () => {
    expect(parseOptionalPositiveInt(params('500'), 'limit')).toEqual({ ok: true, value: 500 });
    expect(parseOptionalPositiveInt(new URLSearchParams(), 'limit')).toEqual({ ok: true, value: null });
  });

  it.each(['abc', '0', '-5', '2.5', '1e3'])('rejects %s', (value) => {
    expect(parseOptionalPositiveInt(params(value), 'limit')).toEqual({ ok: false });
  });
});

describe('isParticipantKey', () => {
  it('accepts only lowercase uncompressed P-256 public keys', () => {
    expect(isParticipantKey(`pk_04${'a'.repeat(128)}`)).toBe(true);
    expect(isParticipantKey(`pk_${'a'.repeat(130)}`)).toBe(false);
    expect(isParticipantKey(`pk_04${'A'.repeat(128)}`)).toBe(false);
    expect(isParticipantKey('pk_04abc')).toBe(false);
    expect(isParticipantKey(42)).toBe(false);
  });
});

describe('readBodyTextCapped', () => {
  const post = (body: string, headers: Record<string, string> = {}) =>
    new Request('https://example.com/', { method: 'POST', body, headers });

  it('reads a body at the cap', async () => {
    await expect(readBodyTextCapped(post('abcd'), 4)).resolves.toEqual({ ok: true, text: 'abcd' });
  });

  it('refuses a body one byte over the cap', async () => {
    await expect(readBodyTextCapped(post('abcde'), 4)).resolves.toEqual({
      ok: false,
      problem: 'too-large',
    });
  });

  it('counts bytes, not characters', async () => {
    await expect(readBodyTextCapped(post('\u00e9\u00e9\u00e9'), 4)).resolves.toEqual({
      ok: false,
      problem: 'too-large',
    });
  });

  it('refuses a declared length over the cap', async () => {
    await expect(
      readBodyTextCapped(post('a', { 'Content-Length': '999' }), 4),
    ).resolves.toEqual({ ok: false, problem: 'too-large' });
  });

  it('reads an empty request as empty text', async () => {
    const request = new Request('https://example.com/', { method: 'POST' });
    await expect(readBodyTextCapped(request, 4)).resolves.toEqual({ ok: true, text: '' });
  });
});
