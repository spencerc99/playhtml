// ABOUTME: Tests the URL cleaning shared by the live stream and GET /events/recent.
// ABOUTME: Covers dropped query strings, fragments, and credentials, and the YouTube video id.

import { describe, expect, it } from 'vitest';
import { sanitizePublicUrl } from '../lib/publicUrl';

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
