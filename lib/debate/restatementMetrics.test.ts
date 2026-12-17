// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2345: the restatement measure (a port of Comp-Linguist's dup.py): crude and stipulated, pinned rule by rule.
import { describe, it, expect } from 'vitest';
import { restatementMetrics, restatementSentences, RESTATEMENT_COSINE } from './restatementMetrics.js';

const S1 = 'An independent body with the power to stop the clock protects every camp from rushed deployment.';
const entry = (speaker: string, content: string, type = 'statement') => ({ speaker, type, content });

describe('restatementSentences', () => {
  it('keeps sentences of 6 or more words and reduces markdown links to their text', () => {
    expect(restatementSentences('Too short. This sentence has more than six words in it. See [the report on audits](http://x.example/a) for how audits help.'))
      .toEqual(['This sentence has more than six words in it.', 'See the report on audits for how audits help.']);
  });
});

describe('restatementMetrics', () => {
  it('the cut is 0.6', () => { expect(RESTATEMENT_COSINE).toBe(0.6); });
  it('counts a later other-camp sentence that restates an earlier one, per 100 sentences, unattributed when it names nobody', () => {
    const m = restatementMetrics([entry('safetyist', S1), entry('skeptic', 'Every camp is protected from rushed deployment by an independent body that can stop the clock.')]);
    expect(m).toMatchObject({ sentences: 2, pairs: 1, unattributedPairs: 1 });
    expect(m.cross_camp_restatement_rate).toBe(50);
    expect(m.unattributed_restatement_rate).toBe(50);
  });
  it('a marker (a camp name, already, as X said, agree) in the later sentence or the one before it makes the pair attributed', () => {
    const later = 'Every camp is protected from rushed deployment by an independent body that can stop the clock.';
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', `As the Safetyist said, ${later.toLowerCase()}`)]).unattributedPairs).toBe(0);
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', `We agree with that point entirely today. ${later}`)]).unattributedPairs).toBe(0);
  });
  it('not a pair: the same camp, an earlier turn after a later one, unrelated words, or a sentence under 6 words', () => {
    const later = 'Every camp is protected from rushed deployment by an independent body that can stop the clock.';
    expect(restatementMetrics([entry('safetyist', S1), entry('safetyist', later)]).pairs).toBe(0);
    expect(restatementMetrics([entry('skeptic', later), entry('safetyist', S1)]).pairs).toBe(1);   // the order is by turn: skeptic first, so safetyist is the later one
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', 'Compute thresholds ought to track measured capability growth over several quarters.')]).pairs).toBe(0);
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', 'Stop the clock now.')]).pairs).toBe(0);
  });
  it('reads statements and openings of camps only', () => {
    const later = 'Every camp is protected from rushed deployment by an independent body that can stop the clock.';
    expect(restatementMetrics([entry('safetyist', S1, 'opening'), entry('skeptic', later, 'statement')]).pairs).toBe(1);
    expect(restatementMetrics([entry('moderator', S1), entry('skeptic', later)]).pairs).toBe(0);
    expect(restatementMetrics([entry('safetyist', S1, 'fact-check'), entry('skeptic', later)]).pairs).toBe(0);
  });
  it('skips the answers to the difference check (metadata.difference_check), which restate by design (t/2346)', () => {
    const later = 'Every camp is protected from rushed deployment by an independent body that can stop the clock.';
    const tagged = { ...entry('skeptic', later), metadata: { difference_check: true } };
    expect(restatementMetrics([entry('safetyist', S1), tagged]).sentences).toBe(1);
    expect(restatementMetrics([entry('safetyist', S1), tagged]).pairs).toBe(0);
    // the same entry untagged still counts
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', later)]).pairs).toBe(1);
  });
  it('an empty transcript is zero', () => {
    expect(restatementMetrics([])).toEqual({ sentences: 0, pairs: 0, unattributedPairs: 0, cross_camp_restatement_rate: 0, unattributed_restatement_rate: 0 });
  });
});
