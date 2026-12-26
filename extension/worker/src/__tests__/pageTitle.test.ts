// ABOUTME: Tests that page titles lose email addresses and keep everything else.
// ABOUTME: Covers titles that only look like addresses, which stay as they are.

import { describe, expect, it } from 'vitest';
import { cleanPageTitle } from '../lib/pageTitle';

describe('cleanPageTitle', () => {
  it.each([
    ['Inbox (3) - ada@example.com - Gmail', 'Inbox (3) - ████████ - Gmail'],
    ['Lunch on Friday? - ada@example.com - Gmail', 'Lunch on Friday? - ████████ - Gmail'],
    ['Inbox | ada@example.com | Proton Mail', 'Inbox | ████████ | Proton Mail'],
    ['ada.l+news@mail.example.co.uk | Account', '████████ | Account'],
    ['Ada <ada@example.com>, bob@example.com', 'Ada <████████>, ████████'],
    ['jos\u00e9@ejemplo.es', '████████'],
    ["Inbox - jane.o'connor@example.com - Mail", 'Inbox - ████████ - Mail'],
    ['From "jane doe"@example.com', 'From ████████'],
    ["Results for 'ada@example.com'", "Results for '████████'"],
  ])('replaces the addresses in %j', (title, cleaned) => {
    expect(cleanPageTitle(title)).toBe(cleaned);
  });

  it.each([
    'Ada (@ada) on Example',
    'Ada (@ada@mastodon.social) - Mastodon',
    'Party @ 7.30pm',
    '@scope/package - npm',
    'package@1 released',
    'react@18.2.0 - npm',
    'How to Write an Email',
  ])('leaves %j alone', (title) => {
    expect(cleanPageTitle(title)).toBe(title);
  });

  it('stays quick on a very long title', () => {
    const start = performance.now();
    cleanPageTitle(`@${'a'.repeat(100_000)}`);
    cleanPageTitle(`a@${'a.'.repeat(50_000)}1`);
    cleanPageTitle("a'".repeat(50_000) + '@');
    cleanPageTitle('"a'.repeat(50_000) + '@');
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});
