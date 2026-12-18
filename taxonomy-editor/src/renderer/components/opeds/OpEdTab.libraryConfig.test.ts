// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Unit tests for the pure LibraryListPage-adoption helpers in OpEdTab.tsx (t/3703). The full
// LibraryListPageConfig object itself is exercised indirectly via LibraryListPage.test.tsx's
// generic contract tests plus OpEdCampTags.test.tsx for the page-specific column renderer — these
// cover the per-page glue functions that don't need a component render to verify.

import { describe, it, expect } from 'vitest';
import { opEdLibDate, formatLibDate, opEdCommunityAuthor, opEdRowTitle, opEdRowTooltip } from './OpEdTab';

describe('opEdLibDate (t/3703)', () => {
  it('reads created_at on the My variant', () => {
    const row = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' } as never;
    expect(opEdLibDate(row, 'my')).toBe('2026-01-01T00:00:00Z');
  });

  it('reads updated_at on the Community variant', () => {
    const row = { created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' } as never;
    expect(opEdLibDate(row, 'community')).toBe('2026-01-02T00:00:00Z');
  });

  it('falls back to created_at when updated_at is absent on Community (OpEdSetSummary.updated_at is optional)', () => {
    const row = { created_at: '2026-01-01T00:00:00Z' } as never;
    expect(opEdLibDate(row, 'community')).toBe('2026-01-01T00:00:00Z');
  });
});

describe('formatLibDate (t/3703)', () => {
  it('renders month/day/24h-time with no AM/PM, matching the spec\'s "Aug 16, 10:48" shape', () => {
    const formatted = formatLibDate('2026-08-16T10:48:00Z');
    expect(formatted).not.toMatch(/AM|PM/i);
    expect(formatted).toMatch(/^[A-Za-z]{3}\s\d{1,2},\s\d{2}:\d{2}$/);
  });
});

describe('opEdCommunityAuthor (t/3703)', () => {
  it('reads submitted_by_display off community_metadata', () => {
    expect(opEdCommunityAuthor({ community_metadata: { submitted_by_display: 'Jane' } } as never)).toBe('Jane');
  });

  it('returns undefined when community_metadata is absent, not a crash', () => {
    expect(opEdCommunityAuthor({} as never)).toBeUndefined();
  });
});

// t/2494: the Headline column shows the short title, else the headline, else the topic unless it is a link; the full headline is the hover.
describe('opEdRowTitle / opEdRowTooltip (t/2494)', () => {
  const LONG = 'Why the containment failure at a closed lab should drive regulation, not open-weight release';
  it('prefers the short title, then the headline, then a non-link topic', () => {
    expect(opEdRowTitle({ short_title: 'Containment, not open weights', headline: LONG, topic: 't' })).toBe('Containment, not open weights');
    expect(opEdRowTitle({ headline: LONG, topic: 't' })).toBe(LONG);
    expect(opEdRowTitle({ topic: 'AI and jobs' })).toBe('AI and jobs');
  });
  it('never shows a link as the label: a URL topic with no headline reads Untitled op-ed', () => {
    expect(opEdRowTitle({ topic: 'https://example.com/a/very/long/article' })).toBe('Untitled op-ed');
    expect(opEdRowTitle({ topic: 'HTTP://EXAMPLE.COM' })).toBe('Untitled op-ed');
    expect(opEdRowTitle({ short_title: 'Jobs and AI', topic: 'https://example.com/x' })).toBe('Jobs and AI');
    expect(opEdRowTitle({ headline: LONG, topic: 'https://example.com/x' })).toBe(LONG);
  });
  it('the tooltip is the full headline when there is one, else the row title', () => {
    expect(opEdRowTooltip({ short_title: 'Short', headline: LONG })).toBe(LONG);
    expect(opEdRowTooltip({ short_title: 'Short' })).toBe('Short');
    expect(opEdRowTooltip({ topic: 'https://example.com/x' })).toBe('Untitled op-ed');
  });
});
