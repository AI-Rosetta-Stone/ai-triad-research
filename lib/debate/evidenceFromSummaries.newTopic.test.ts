// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3438: a new-topic key point's `point` begins with its quoted sentences, so the block prints the camp's reading instead, and two camps quoting one sentence stay two.

import { describe, it, expect } from 'vitest';
import { retrieveSourceEvidence, rankAndDedupKeyPoints, type SourceKeyPoint, type SourceEvidenceIndex } from './evidenceFromSummaries.js';

const QUOTE = 'The charge applies to cars entering the zone on weekdays, although residents of the zone pay a tenth of the full rate.';
const point = (camp: string, reading: string) => `${QUOTE} (Section: London) For the ${camp} camp, this could be a reason to ${reading}.`;
const kp = (camp: string, reading: string, extra: Partial<SourceKeyPoint> = {}): SourceKeyPoint =>
  ({ stance: 'aligned', pov: camp, point: point(camp, reading), verbatim: QUOTE, doc_id: 'doc-1', ...extra });

const newStyle = [
  kp('safetyist', 'study who pays', { camp_reading: 'study who pays', sentence_ids: ['S41'] }),
  kp('skeptic', 'oppose exemptions', { camp_reading: 'oppose exemptions', sentence_ids: ['S41'] }),
];

const block = (keyPoints: SourceKeyPoint[]): string => {
  const index: SourceEvidenceIndex = { n1: { facts: [], keyPoints } };
  return retrieveSourceEvidence(['n1'], 'safetyist', index, 3, 2).formattedBlock;
};

describe('new-topic key points (t/3438)', () => {
  it('prints the camp reading as the summary and the quoted sentence once per item', () => {
    const out = block([newStyle[0]]);
    expect(out).toContain('Summary of the quote (interpretive; the quote is the evidence): study who pays\n');
    expect(out.split(QUOTE)).toHaveLength(2);
  });

  it('keeps two camps that quote one sentence', () => {
    expect(rankAndDedupKeyPoints(newStyle, 'safetyist').map(k => k.pov)).toEqual(['safetyist', 'skeptic']);
  });

  it('without the new fields, prints the point and keys on its first 80 characters', () => {
    const old = [kp('safetyist', 'study who pays'), kp('skeptic', 'oppose exemptions')];
    expect(rankAndDedupKeyPoints(old, 'safetyist')).toHaveLength(1);
    expect(block([old[0]])).toContain(`Summary of the quote (interpretive; the quote is the evidence): ${old[0].point}\n`);
  });
});
