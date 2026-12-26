// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3438: a new-topic key point's `point` repeats its quoted sentences, so the block prints the quote once with its section and no summary
// (camp readings are left out of version 1, t/3395#53). Entries without sentence ids print exactly as before.

import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence, rankAndDedupKeyPoints, type SourceKeyPoint, type SourceEvidenceIndex, type SourceFact } from './evidenceFromSummaries.js';

const QUOTE = 'The charge applies to cars entering the zone on weekdays, although residents of the zone pay a tenth of the full rate.';
const point = (tail: string) => `${QUOTE} (Section: London) ${tail}`;
const kp = (doc_id: string, extra: Partial<SourceKeyPoint> = {}): SourceKeyPoint =>
  ({ stance: 'aligned', pov: 'safetyist', point: point('First.'), verbatim: QUOTE, doc_id, ...extra });

const block = (keyPoints: SourceKeyPoint[], facts: SourceFact[] = []): string => {
  const index: SourceEvidenceIndex = { n1: { facts, keyPoints } };
  return retrieveSourceEvidence(['n1'], 'safetyist', index, 3, 2).formattedBlock;
};

describe('new-topic key points (t/3438)', () => {
  const copied = kp('doc-1', { sentence_ids: ['S41'], section: 'Effects > London' });

  it('prints the quoted sentence once, with its section and no summary', () => {
    const out = block([copied]);
    expect(out).not.toContain('Summary of the quote');
    expect(out.split(QUOTE)).toHaveLength(2);
    expect(out).toContain('"doc-1", section: Effects > London (safetyist, aligned)');
  });

  it('prints nothing from a camp reading if an entry carries one', () => {
    const out = block([{ ...copied, camp_reading: 'For the safetyist camp, this could be a reason to study who pays.' } as SourceKeyPoint]);
    expect(out).not.toContain('study who pays');
  });

  it('keys on the quoted sentences, so items that share only their first sentence stay two', () => {
    const two = [copied, kp('doc-1', { sentence_ids: ['S41', 'S42'], point: point('Second.') })];
    expect(rankAndDedupKeyPoints(two, 'safetyist')).toHaveLength(2);
    expect(rankAndDedupKeyPoints(two.map(({ sentence_ids: _ids, ...rest }) => rest), 'safetyist')).toHaveLength(1);
  });
});

describe('an entry with an empty point', () => {
  it('prints no empty summary line', () => {
    expect(block([kp('doc-1', { point: '' })])).not.toContain('Summary of the quote');
  });
});

describe('two camps quoting the same sentences (t/3447)', () => {
  const mine = kp('doc-1', { sentence_ids: ['S41'], stance: 'aligned', pov: 'safetyist' });
  const theirs = kp('doc-1', { sentence_ids: ['S41'], stance: 'opposed', pov: 'skeptic', point: point('Worded differently.') });
  const both = '"doc-1" (safetyist, aligned; skeptic, opposed)';

  it('are one item, quoted once, naming each camp with its own stance', () => {
    const out = block([theirs, mine]);
    expect(out.split(QUOTE)).toHaveLength(2);
    expect(out).toContain(both);
  });

  it("stay one item when the other camp's entry is filed under the opponent's node, and say its stance is about another claim", () => {
    const index: SourceEvidenceIndex = { n1: { facts: [], keyPoints: [mine] }, n2: { facts: [], keyPoints: [theirs] } };
    const out = retrieveSourceEvidence(['n1'], 'safetyist', index, 3, 2, undefined, { opponentNodeIds: ['n2'], maxContradicting: 1 }).formattedBlock;
    expect(out.split(QUOTE)).toHaveLength(2);
    expect(out).toContain('"doc-1" (safetyist, aligned; skeptic, opposed on another claim)');
  });

  it("name a camp once, with its stance on this item's node (t/3453)", () => {
    const elsewhere = { ...theirs, stance: 'aligned', point: point('On the other claim.') };
    const index: SourceEvidenceIndex = { n1: { facts: [], keyPoints: [mine, theirs] }, n2: { facts: [], keyPoints: [elsewhere, { ...mine, stance: 'opposed' }] } };
    const out = retrieveSourceEvidence(['n1'], 'safetyist', index, 3, 2, undefined, { opponentNodeIds: ['n2'], maxContradicting: 1 }).formattedBlock;
    expect(out).toContain(both);
  });

  it('the same sentence ids in another document are another quote', () => {
    expect(rankAndDedupKeyPoints([mine, { ...theirs, doc_id: 'doc-2' }], 'safetyist')).toHaveLength(2);
  });
});

describe('entries without sentence ids print byte for byte as before (t/3438)', () => {
  const fact: SourceFact = { claim: 'Traffic fell by 18% in the first year.', label: 'Congestion pricing', doc_id: 'doc-f', specificity: 'precise', temporal_bound: '2004', doc_position: 'supports' };
  const quoted: SourceKeyPoint = { stance: 'aligned', pov: 'safetyist', point: 'The charge cut traffic.', verbatim: 'Traffic in the zone fell.', doc_id: 'doc-1' };
  const unquoted: SourceKeyPoint = { stance: 'opposed', pov: 'skeptic', point: 'The charge is regressive.', doc_id: 'doc-2' };

  it('the whole block', () => {
    expect(block([quoted, unquoted], [fact])).toBe([
      '=== AVAILABLE SOURCE EVIDENCE ===',
      'Use these facts to ground your claims with specific numbers, named entities, and timelines. Reference the source by its title. Weave the strongest 1-2 into your argument — do not list-cite all.',
      "Source document analysis items are a summariser's reading. Cite specifics (numbers, named actors, strength words) only if the quote contains them.",
      '',
      'Factual claims from the research corpus:',
      '  [1] "Traffic fell by 18% in the first year."',
      '      — "doc-f" (2004) [supports] → Congestion pricing',
      '',
      'Source document analysis:',
      '  [2] Quote: "Traffic in the zone fell."',
      '      Summary of the quote (interpretive; the quote is the evidence): The charge cut traffic.',
      '      — "doc-1" (safetyist, aligned)',
      '  [3] Summary (interpretive, no quote available): The charge is regressive.',
      '      — "doc-2" (skeptic, opposed)',
    ].join('\n'));
  });
});
