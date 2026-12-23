// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2345: the restatement measure (a port of Comp-Linguist's dup.py): crude and stipulated, pinned rule by rule.
import { describe, it, expect } from 'vitest';
import { restatementMetrics as metricsIn, restatementPairs as pairsIn, restatementSentences, RESTATEMENT_COSINE } from './restatementMetrics.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';

const restatementPairs = (t: Parameters<typeof pairsIn>[0], o?: Parameters<typeof pairsIn>[2]) => pairsIn(t, BUILTIN_AI_CONTEXT.campKeys, o);
const restatementMetrics = (t: Parameters<typeof metricsIn>[0], o?: Parameters<typeof metricsIn>[2]) => metricsIn(t, BUILTIN_AI_CONTEXT.campKeys, o);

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

// Comp-Linguist's cheap improvement (p/183#283): the refined measure, still an indicator only. The default measure must not move.
describe('the refined measure (t/2345, p/183#283)', () => {
  const later = 'Every camp is protected from rushed deployment by an independent body that can stop the clock.';

  it('the default is unchanged: the same pair counts with refined off', () => {
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', later)]).pairs).toBe(1);
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', later)], { refined: false }).pairs).toBe(1);
    expect(restatementMetrics([entry('safetyist', S1), entry('skeptic', later)], { refined: true }).pairs).toBe(1);
  });

  it('does not split a sentence after a citation abbreviation, in refined mode only', () => {
    const text = 'The court in Authors Guild v. Anthropic held that training on novels needs a licence from every holder. Second sentence here has enough words to count.';
    expect(restatementSentences(text)).toHaveLength(3);
    expect(restatementSentences(text, true)).toHaveLength(2);
    expect(restatementSentences(text, true)[0]).toContain('Authors Guild v. Anthropic held');
  });

  it('skips a close pair whose sentences share a number, a web address or a case citation (two camps citing the same source are not restating)', () => {
    const a = 'Independent audits found 47 of the 52 planted flaws in the 2024 trial of the review body.';
    const b = 'The review body audit in the 2024 trial found 47 of the 52 planted flaws that were hidden.';
    expect(restatementMetrics([entry('safetyist', a), entry('skeptic', b)]).pairs).toBe(1);
    expect(restatementMetrics([entry('safetyist', a), entry('skeptic', b)], { refined: true }).pairs).toBe(0);
    const c1 = 'Licensing every training set follows Authors Guild v. Anthropic and protects every working author fully.';
    const c2 = 'Under Authors Guild v. Anthropic every working author is protected when training sets are licensed fully.';
    expect(restatementMetrics([entry('safetyist', c1), entry('skeptic', c2)]).pairs).toBe(1);
    expect(restatementMetrics([entry('safetyist', c1), entry('skeptic', c2)], { refined: true }).pairs).toBe(0);
  });

  it('skips a close pair when exactly one side carries a negation (an opposite claim sharing words), keeps it when both or neither do', () => {
    const yes = 'This design is a stronger lock against rushed deployment than any current review period offers.';
    const no = 'This design is not a stronger lock against rushed deployment than any current review period offers.';
    expect(restatementMetrics([entry('safetyist', yes), entry('skeptic', no)]).pairs).toBe(1);
    expect(restatementMetrics([entry('safetyist', yes), entry('skeptic', no)], { refined: true }).pairs).toBe(0);
    expect(restatementMetrics([entry('safetyist', no), entry('skeptic', no)], { refined: true }).pairs).toBe(1);   // both sides negated: kept
    expect(restatementMetrics([entry('safetyist', yes), entry('skeptic', yes)], { refined: true }).pairs).toBe(1);
  });

  it('restatementPairs lists the pairs behind the rate, in the same refined or default mode', () => {
    const pairs = restatementPairs([entry('safetyist', S1), entry('skeptic', later)]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ earlier: S1, later, earlierCamp: 'safetyist', laterCamp: 'skeptic' });
    expect(pairs[0].cosine).toBeGreaterThanOrEqual(RESTATEMENT_COSINE);
    expect(restatementPairs([entry('safetyist', S1), entry('skeptic', later)], { refined: true })).toHaveLength(1);
  });
});

describe('the word index changes no number (t/2436)', () => {
  const WORDS = ['licensing', 'audit', 'model', 'frontier', 'release', 'safety', 'evidence', 'liability', 'insurance', 'compute', 'threshold', 'disclosure', 'enforcement', 'incident', 'reporting', 'standard'];
  const STOPPY = 'because therefore however this that with from have been will would should could might';
  // A deterministic pseudo-random transcript: 3 camps, 24 turns, 3 sentences of 8-10 words drawn from a small vocabulary so that many pairs are close.
  const transcript = (() => {
    let seed = 2436;
    const next = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const camps = ['accelerationist', 'safetyist', 'skeptic'];
    return Array.from({ length: 24 }, (_, t) => ({
      id: `e${t}`, speaker: camps[next(3)], type: 'statement',
      content: Array.from({ length: 3 }, () => `${Array.from({ length: 9 }, () => WORDS[next(WORDS.length)]).join(' ')} ${STOPPY.split(' ')[next(10)]}.`).join(' '),
    }));
  })();

  // The reference: every pair compared, no index (what the measure did before t/2436).
  const naive = (refined: boolean) => {
    const vec = (s: string) => { const v = new Map<string, number>(); for (const w of s.toLowerCase().match(/[a-z']+/g) ?? []) if (w.length > 2) v.set(w, (v.get(w) ?? 0) + 1); return v; };
    const all = transcript.flatMap((e, turn) => restatementSentences(e.content, refined).map(text => ({ turn, camp: e.speaker, text, v: vec(text) })));
    const stop = new Set(['because', 'therefore', 'however', 'this', 'that', 'with', 'from', 'have', 'been', 'will', 'would', 'should', 'could', 'might']);
    for (const s of all) for (const w of [...s.v.keys()]) if (stop.has(w)) s.v.delete(w);
    const cos = (a: Map<string, number>, b: Map<string, number>) => { let n = 0, x = 0, y = 0; for (const [k, v] of a) { n += v * (b.get(k) ?? 0); x += v * v; } for (const v of b.values()) y += v * v; return x === 0 || y === 0 ? 0 : n / (Math.sqrt(x) * Math.sqrt(y)); };
    const keys: string[] = [];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (all[i].camp !== all[j].camp && all[j].turn > all[i].turn && cos(all[i].v, all[j].v) >= RESTATEMENT_COSINE) keys.push(`${all[i].text}|${all[j].text}`);
    return { sentences: all.length, pairs: keys.length, keys };
  };

  it('finds exactly the pairs a comparison of every pair finds, on a transcript with many close pairs', () => {
    const m = restatementMetrics(transcript);
    const ref = naive(false);
    expect(ref.pairs).toBeGreaterThan(20); // the fixture really has close pairs
    expect({ sentences: m.sentences, pairs: m.pairs }).toEqual({ sentences: ref.sentences, pairs: ref.pairs });
  });

  it('returns the pairs in the order of the full scan (earlier sentence first, then later)', () => {
    expect(restatementPairs(transcript).map(p => `${p.earlier}|${p.later}`)).toEqual(naive(false).keys);
  });
});

describe('the attribution marker reads the camps passed in (t/2879)', () => {
  const s = 'Municipal water pricing should reflect the real scarcity of supply during long droughts.';
  const transcript = [
    { speaker: 'grower', type: 'statement', content: s },
    { speaker: 'broker', type: 'statement', content: 'Like the grower, I hold that ' + s.charAt(0).toLowerCase() + s.slice(1) },
  ];
  it('a camp name of the topic counts as attribution; the AI names do not', () => {
    expect(metricsIn(transcript, ['grower', 'broker']).unattributedPairs).toBeLessThan(metricsIn(transcript, BUILTIN_AI_CONTEXT.campKeys).unattributedPairs);
  });
});

describe('the attribution marker with no camp keys (t/2879, TL review of #8351)', () => {
  const s = 'Municipal water pricing should reflect the real scarcity of supply during long droughts.';
  const transcript = [
    { speaker: 'grower', type: 'statement', content: s },
    { speaker: 'broker', type: 'statement', content: s },
  ];
  it('matches no camp name, so an unmarked restatement stays unattributed', () => {
    expect(metricsIn(transcript, []).unattributedPairs).toBe(metricsIn(transcript, ['grower']).unattributedPairs);
    expect(metricsIn(transcript, []).unattributedPairs).toBeGreaterThan(0);
  });
});
