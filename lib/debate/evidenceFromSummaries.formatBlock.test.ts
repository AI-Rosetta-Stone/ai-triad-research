// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence } from './evidenceFromSummaries.js';
import type { SourceEvidenceIndex } from './evidenceFromSummaries.js';

// t/1129 (c): the evidence block shows the verbatim quote BEFORE the summariser's point and labels the
// point as interpretive. Prompt text only: [N] numbering, attribution and the facts block are unchanged.

const TITLES = { 'doc-a': { title: 'Doc A' }, 'doc-b': { title: 'Doc B' } };

const index = {
  'saf-beliefs-001': {
    facts: [{ claim: 'Audit deficiencies reached 40 percent in 2022.', label: 'Audit quality', doc_id: 'doc-a', specificity: 'precise' }],
    keyPoints: [
      { stance: 'supports', pov: 'safetyist', point: 'Disclosure sharply reduces audit failures.', verbatim: 'Disclosure was associated with fewer audit findings.', doc_id: 'doc-a' },
      { stance: 'opposes', pov: 'safetyist', point: 'Compliance costs outweigh the benefit.', doc_id: 'doc-b' },
    ],
  },
} as unknown as SourceEvidenceIndex;

const block = () => retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', index, 3, 2, TITLES as never).formattedBlock;

describe('formatEvidenceBrief key-point order and labels (t/1129 c)', () => {
  it('prints the quote first, then the point labelled as the summariser\'s interpretive reading, keeping [N]', () => {
    const lines = block().split('\n');
    const q = lines.findIndex(l => l.includes('[2] Quote: "Disclosure was associated with fewer audit findings."'));
    expect(q).toBeGreaterThan(-1);
    expect(lines[q + 1]).toBe('      Summary of the quote (interpretive; the quote is the evidence): Disclosure sharply reduces audit failures.');
    expect(lines[q + 2]).toContain('— "Doc A" (safetyist, supports)');
  });

  it('a key point with no quote says so, keeps its [N], and does not print a Quote line for it', () => {
    const b = block();
    expect(b).toContain('[3] Summary (interpretive, no quote available): Compliance costs outweigh the benefit.');
    expect(b.match(/Quote: /g)).toHaveLength(1);
  });

  it('adds the header line once, and the point text no longer leads its item', () => {
    const b = block();
    const header = "Source document analysis items are a summariser's reading. Cite specifics (numbers, named actors, strength words) only if the quote contains them.";
    expect(b.split(header)).toHaveLength(2);
    expect(b).not.toMatch(/\[2\] Disclosure sharply/);
  });

  it('a facts-only block is unchanged: no key-point header line', () => {
    const factsOnly = { 'saf-beliefs-001': { facts: index['saf-beliefs-001'].facts, keyPoints: [] } } as unknown as SourceEvidenceIndex;
    const b = retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', factsOnly, 3, 2, TITLES as never).formattedBlock;
    expect(b).not.toContain("summariser's reading");
    expect(b).toContain('[1] "Audit deficiencies reached 40 percent in 2022."');
  });

  it('an array-valued verbatim (t/296) renders each span as its own quote joined by " ... " (t/1150)', () => {
    const arr = { 'saf-beliefs-001': { facts: [], keyPoints: [{ stance: 'supports', pov: 'safetyist', point: 'P.', verbatim: ['span one', 'span two'], doc_id: 'doc-a' }] } } as unknown as SourceEvidenceIndex;
    const b = retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', arr, 3, 2, TITLES as never).formattedBlock;
    expect(b).toContain('[1] Quote: "span one" ... "span two"');
    expect(b).not.toContain('span one,span two');
  });

  it('a single-span array and an empty array behave sensibly (an empty one is no quote)', () => {
    const one = { 'saf-beliefs-001': { facts: [], keyPoints: [{ stance: 'supports', pov: 'safetyist', point: 'P.', verbatim: ['only span'], doc_id: 'doc-a' }] } } as unknown as SourceEvidenceIndex;
    expect(retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', one, 3, 2, TITLES as never).formattedBlock).toContain('[1] Quote: "only span"');
    const none = { 'saf-beliefs-001': { facts: [], keyPoints: [{ stance: 'supports', pov: 'safetyist', point: 'P.', verbatim: [], doc_id: 'doc-a' }] } } as unknown as SourceEvidenceIndex;
    const nb = retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', none, 3, 2, TITLES as never).formattedBlock;
    expect(nb).toContain('[1] Summary (interpretive, no quote available): P.');
    expect(nb).not.toContain('Quote:');
    const blank = { 'saf-beliefs-001': { facts: [], keyPoints: [{ stance: 'supports', pov: 'safetyist', point: 'P.', verbatim: ['', ''], doc_id: 'doc-a' }] } } as unknown as SourceEvidenceIndex;
    expect(retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', blank, 3, 2, TITLES as never).formattedBlock).toContain('[1] Summary (interpretive, no quote available): P.');
  });
});

// t/1229 follow-up (Quality, #6009): the shared formatVerbatim trims each span and drops whitespace-only spans.
describe('formatEvidenceBrief verbatim spans use the shared formatter (t/1229)', () => {
  const blockFor = (verbatim: unknown) => {
    const idx = { 'saf-beliefs-001': { facts: [], keyPoints: [{ stance: 'supports', pov: 'safetyist', point: 'The point.', verbatim, doc_id: 'doc-a' }] } } as unknown as SourceEvidenceIndex;
    return retrieveSourceEvidence(['saf-beliefs-001'], 'safetyist', idx, 3, 2, TITLES as never).formattedBlock;
  };

  it('a span with surrounding whitespace prints trimmed inside the quote marks', () => {
    expect(blockFor('  padded text  ')).toContain('[1] Quote: "padded text"');
    expect(blockFor(['  a ', ' b'])).toContain('Quote: "a" ... "b"');
  });

  it('a whitespace-only span or quote falls to the no-quote layout', () => {
    expect(blockFor('   ')).toContain('[1] Summary (interpretive, no quote available): The point.');
    expect(blockFor(['  ', ''])).not.toContain('Quote: ');
    expect(blockFor(['  ', 'kept'])).toContain('Quote: "kept"');
  });
});
