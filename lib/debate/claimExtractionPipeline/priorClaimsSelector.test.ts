import { describe, expect, it } from 'vitest';
import { selectPriorClaims, DECLARED_TARGETS_CAP, RECENT_CLAIMS_CAP } from './priorClaimsSelector.js';

const claims = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `AN-${i + 1}`, text: `claim ${i + 1}` }));
const ids = (r: { claims: { id: string }[] }) => r.claims.map(c => c.id);

describe('selectPriorClaims (t/2844)', () => {
  it('sends everything when there are no more than 30', () => {
    const r = selectPriorClaims(claims(12));
    expect(r.claims).toHaveLength(12);
    expect(r.dropped).toBe(0);
  });
  it('keeps the last 30 when nothing is declared', () => {
    const r = selectPriorClaims(claims(45));
    expect(ids(r)[0]).toBe('AN-16');
    expect(r.claims).toHaveLength(RECENT_CLAIMS_CAP);
    expect(r.dropped).toBe(15);
  });
  it('adds a declared target older than the window, in chronological order, without duplicates', () => {
    const r = selectPriorClaims(claims(45), ['AN-3', 'AN-40', 'AN-3', 'AN-nope']);
    expect(ids(r).slice(0, 2)).toEqual(['AN-3', 'AN-16']);
    expect(r.claims).toHaveLength(31);
    expect(new Set(ids(r)).size).toBe(31);
    expect(r.dropped).toBe(14);
  });
  it('caps the declared set at 10, most recent first', () => {
    const declared = Array.from({ length: 14 }, (_, i) => `AN-${i + 1}`); // AN-1..AN-14, all outside the window
    const r = selectPriorClaims(claims(60), declared);
    expect(r.claims).toHaveLength(RECENT_CLAIMS_CAP + DECLARED_TARGETS_CAP);
    expect(ids(r)).toContain('AN-14');
    expect(ids(r)).toContain('AN-5');
    expect(ids(r)).not.toContain('AN-4');
  });
  it('is deterministic for the same inputs', () => {
    expect(selectPriorClaims(claims(50), ['AN-2'])).toEqual(selectPriorClaims(claims(50), ['AN-2']));
  });
});
