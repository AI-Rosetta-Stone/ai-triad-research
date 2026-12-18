// @vitest-environment node
// t/2574: the counts-only inquiry probe. The tally is pure; the item-name filter keeps the read inside community/inquiries/inquiry-*.json; nothing but counts is printed.

import { describe, it, expect } from 'vitest';
import { tallyInquiry, emptyCounts, countLines, isInquiryItemName, SUPPRESSION_CUTOFF } from '../community/inquiryHeadlineCount.js';

const cal = (verdict: string, terminationReason?: string) => ({ metric: 'm', value: 1, trust: { verdict, reason: 'r', ...(terminationReason ? { terminationReason } : {}) } });
const item = (over: Record<string, unknown>) => JSON.stringify({ id: 'x', community_metadata: { approved_at: '2026-09-27T00:00:00Z' }, calibration: [cal('trusted')], ...over });

describe('tallyInquiry', () => {
  it('counts an old item with a headline on a censored run, and one on a truncated run', () => {
    const c = emptyCounts();
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: [cal('censored')] }));
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: [cal('trusted', 'api_ceiling')] }));
    expect(c).toMatchObject({ items: 2, approvedBeforeCutoff: 2, approvedBeforeCutoffWithDegradedHeadline: 2, allWithDegradedHeadline: 2 });
  });

  it('does not count a trusted run, a missing or blank headline, or a non-truncating reason', () => {
    const c = emptyCounts();
    tallyInquiry(c, item({ synthesizedHeadline: 'H' }));
    tallyInquiry(c, item({ calibration: [cal('censored')] }));
    tallyInquiry(c, item({ synthesizedHeadline: '   ', calibration: [cal('censored')] }));
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: [cal('trusted', 'converged')] }));
    expect(c.approvedBeforeCutoff).toBe(4);
    expect(c.approvedBeforeCutoffWithDegradedHeadline).toBe(0);
    expect(c.allWithDegradedHeadline).toBe(0);
  });

  it('a degraded headline approved on or after the cutoff counts only in the all-items number', () => {
    const c = emptyCounts();
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: [cal('censored')], community_metadata: { approved_at: SUPPRESSION_CUTOFF } }));
    expect(c).toMatchObject({ approvedBeforeCutoff: 0, approvedBeforeCutoffWithDegradedHeadline: 0, allWithDegradedHeadline: 1 });
  });

  it('an item with no usable approved_at is counted apart; a bad calibration is not degraded', () => {
    const c = emptyCounts();
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: [cal('censored')], community_metadata: {} }));
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: 'nope' }));
    tallyInquiry(c, item({ synthesizedHeadline: 'H', calibration: [null] }));
    expect(c).toMatchObject({ items: 3, noApprovedAt: 1, approvedBeforeCutoff: 2, approvedBeforeCutoffWithDegradedHeadline: 0, allWithDegradedHeadline: 1 });
  });

  it('a blob that is not a JSON object is counted as unparseable and read no further', () => {
    const c = emptyCounts();
    for (const raw of ['{not json', '[]', '"s"', 'null', '']) tallyInquiry(c, raw);
    expect(c).toMatchObject({ items: 5, unparseable: 5, approvedBeforeCutoff: 0 });
  });
});

describe('isInquiryItemName', () => {
  it.each([
    ['community/inquiries/inquiry-abc.json', true], ['community/inquiries/_index.json', false], ['community/inquiries/inquiry-abc-glossary.json', true],
    ['community/inquiries/sub/inquiry-abc.json', false], ['community/debates/debate-abc.json', false], ['community/inquiries/inquiry-abc.lead.jpg', false],
  ])('%s -> %s', (name, ok) => { expect(isInquiryItemName(name)).toBe(ok); });
});

describe('what is printed', () => {
  it('is six lines of counts and the cutoff date, with no free text from an item', () => {
    const c = emptyCounts();
    tallyInquiry(c, item({ synthesizedHeadline: 'SECRET HEADLINE', title: 'SECRET TITLE', calibration: [cal('censored')] }));
    const out = countLines(c).join('\n');
    expect(countLines(c)).toHaveLength(6);
    expect(out).not.toMatch(/SECRET|inquiry-|\.json/);
    for (const line of countLines(c)) expect(line).toMatch(/^\s*[A-Za-z][^:]*: \d+$/);
  });
});
