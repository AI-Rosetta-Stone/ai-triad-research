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

describe('selectPriorClaims older-by-overlap (t/2856)', () => {
  const base = Array.from({ length: 40 }, (_, i) => ({ id: `AN-${i + 1}`, text: `filler remark ${i + 1}` }));
  base[1] = { id: 'AN-2', text: 'compute governance thresholds licensing regime' };
  base[4] = { id: 'AN-5', text: 'licensing regime enforcement' };
  base[6] = { id: 'AN-7', text: 'unrelated pottery glazing technique' };
  const statement = 'A licensing regime with compute governance thresholds is workable.';

  it('adds the older claims that share the most words with the statement, in chronological order', () => {
    const r = selectPriorClaims(base, [], { statement, olderTopK: 2 });
    const idsOut = r.claims.map(c => c.id);
    expect(idsOut.slice(0, 2)).toEqual(['AN-2', 'AN-5']);
    expect(idsOut).not.toContain('AN-7');
    expect(r.claims).toHaveLength(32);
  });
  it('respects K and does nothing without a statement', () => {
    expect(selectPriorClaims(base, [], { statement, olderTopK: 1 }).claims).toHaveLength(31);
    expect(selectPriorClaims(base).claims).toHaveLength(30);
  });
  it('does not re-add a claim already kept, and breaks ties toward the more recent', () => {
    const tied = [{ id: 'A', text: 'licensing regime' }, { id: 'B', text: 'licensing regime' }, ...base.slice(2).map((c, i) => ({ id: `Z${i}`, text: c.text }))];
    const r = selectPriorClaims(tied, [], { statement: 'licensing regime', olderTopK: 1 });
    expect(r.claims.map(c => c.id)).toContain('B');
    expect(r.claims.map(c => c.id)).not.toContain('A');
  });
});
