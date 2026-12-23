// t/2928 step 1 (rule t/2928#3): a tier 3 source shows what it says about a target node; tiers 1, 2 and 4 are unchanged.
import { describe, expect, it } from 'vitest';
import { buildScopedCitationBank, formatCitationBank, tier3Line, type CitationBankEntry } from './citationResolution.js';
import type { SourceEvidenceIndex } from './evidenceFromSummaries.js';

const fact = (doc_id: string, claim: string) => ({ claim, label: '', doc_id, specificity: 'precise' });
const point = (doc_id: string, text: string) => ({ stance: 'supports', pov: 'safetyist', point: text, doc_id });
const entry = (doc_id: string, source_type: CitationBankEntry['source_type'] = 'report'): CitationBankEntry => ({
  doc_id, title: `Title ${doc_id}`, authors: [], year: '', url: null, key_findings: [`first claim anywhere of ${doc_id}`], source_type,
});

const index: SourceEvidenceIndex = {
  'saf-beliefs-009': { facts: [fact('buffer', 'off-target claim')], keyPoints: [] },
  'saf-beliefs-001': { facts: [fact('other', 'x')], keyPoints: [point('buffer', 'key point under the first target'), point('kp-only', 'what kp-only says')] },
  'saf-beliefs-002': { facts: [fact('buffer', 'claim under the second target'), fact('buffer', 'a later claim')], keyPoints: [] },
};
const targets = ['saf-beliefs-001', 'saf-beliefs-002'];

describe('tier3Line (t/2928 step 1)', () => {
  it('takes a fact claim under a target node before any key point, in plan then index order', () => {
    expect(tier3Line('buffer', targets, index)).toBe('claim under the second target');
  });
  it('falls back to the key point, then to nothing', () => {
    expect(tier3Line('kp-only', targets, index)).toBe('what kp-only says');
    expect(tier3Line('absent', targets, index)).toBeUndefined();
    expect(tier3Line('buffer', ['saf-beliefs-404'], index)).toBeUndefined();
  });
});

describe('buildScopedCitationBank: only the tier 3 line changes', () => {
  const full = [entry('evidence'), entry('prior'), entry('buffer'), entry('kp-only'), entry('other'), entry('law', 'legislation')];
  const scoped = buildScopedCitationBank(full, {
    evidenceDocIds: new Set(['evidence']), priorCitedDocIds: new Set(['prior']), targetNodeIds: targets, evidenceIndex: index,
  });
  const by = (id: string) => scoped.find(e => e.doc_id === id) as CitationBankEntry;

  it('keeps tiers 1, 2 and 4 byte for byte', () => {
    for (const id of ['evidence', 'prior', 'law']) expect(by(id)).toBe(full.find(e => e.doc_id === id));
  });
  it('keeps the same sources in the same order, with the linked line', () => {
    expect(scoped.map(e => e.doc_id)).toEqual(['evidence', 'prior', 'buffer', 'other', 'kp-only', 'law']);
    expect(formatCitationBank(scoped)).toContain('"Title buffer" — claim under the second target');
    expect(by('kp-only').key_findings).toEqual(['what kp-only says']);
  });
  it('does not change the full bank', () => {
    expect(full.find(e => e.doc_id === 'buffer')?.key_findings).toEqual(['first claim anywhere of buffer']);
  });
});
