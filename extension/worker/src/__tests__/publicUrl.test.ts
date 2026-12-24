// ABOUTME: Tests the URL cleaning shared by the live stream and GET /events/recent.
// ABOUTME: Covers dropped query strings, fragments, and credentials, the YouTube video id, and favicon links.

import { describe, expect, it } from 'vitest';
import { sanitizePublicFaviconUrl, sanitizePublicUrl } from '../lib/publicUrl';

describe('sanitizePublicUrl', () => {
  it.each([
    ['https://example.com/reset?token=abc#frag', 'https://example.com/reset'],
    ['https://user:pass@example.com/', 'https://example.com/'],
    ['https://www.google.com/search?q=private+thing', 'https://www.google.com/search'],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1&si=share', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ'],
    ['https://notyoutube.com/watch?v=dQw4w9WgXcQ', 'https://notyoutube.com/watch'],
    ['https://www.youtube.com/results?search_query=private', 'https://www.youtube.com/results'],
    ['https://www.youtube.com/embed/x?v=dQw4w9WgXcQ', 'https://www.youtube.com/embed/x'],
    ['https://www.youtube.com/watch?v=not-an-id-secret-token', 'https://www.youtube.com/watch'],
  ])('cleans %s', (input, expected) => {
    expect(sanitizePublicUrl(input)).toBe(expected);
  });

  it('returns undefined for non-strings and unparseable URLs', () => {
    expect(sanitizePublicUrl(undefined)).toBeUndefined();
    expect(sanitizePublicUrl(42)).toBeUndefined();
    expect(sanitizePublicUrl('not a url')).toBeUndefined();
  });
});

describe('sanitizePublicFaviconUrl', () => {
  it.each([
    [
      'https://www.notion.so/image/https%3A%2F%2Fexample.com%2Ficon.png?table=block&id=abc&width=32',
      'https://www.notion.so/image/https%3A%2F%2Fexample.com%2Ficon.png?table=block&id=abc&width=32',
    ],
    ['https://cdn.example.com/favicon.ico?v=3#frag', 'https://cdn.example.com/favicon.ico?v=3'],
    ['https://user:pass@cdn.example.com/favicon.ico?v=3', 'https://cdn.example.com/favicon.ico?v=3'],
    [
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><path fill='#f00'/></svg>",
      "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><path fill='#f00'/></svg>",
    ],
  ])('keeps the query string of %s', (input, expected) => {
    expect(sanitizePublicFaviconUrl(input)).toBe(expected);
  });

  it('returns undefined for non-strings and unparseable URLs', () => {
    expect(sanitizePublicFaviconUrl(null)).toBeUndefined();
    expect(sanitizePublicFaviconUrl('not a url')).toBeUndefined();
  });
});
