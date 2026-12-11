// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1889 (docs/ux/debate-statement-readability.md §4.2, §5.2): the render-time paragraph fallback for old one-block statements.

import { describe, it, expect } from 'vitest';
import { paragraphsForDisplay, splitSentences } from './statementParagraphs';

const words = (s: string) => s.trim().split(/\s+/).length;

/** About 330 words in 24 sentences: a rebuttal, a proposal, a trigger design, a fund and the exceptions; it quotes a title, cites SB 53. and 3.5 and uses e.g. */
const LONG = [
  'The objection assumes the screen would be applied to every model.',
  'It would not, because the screen only covers systems trained above a stated compute floor.',
  'That floor is high enough that small developers never meet it.',
  'We cut the broader duty for exactly this reason.',
  'The earlier draft reached every hosted model, and that draft is gone.',
  'What remains is narrow and testable by an outside auditor.',
  'The Safetyist proposal in the last round was different in kind.',
  'It asked for a pause, and it asked for one without a stated end date.',
  'I accept part of that and I now think a fixed review date is right.',
  'That is a change in my position, and I want it on the record.',
  'The trigger should rest on measured capability, not on a count of operations.',
  'Counts are easy to game, because a lab can spend its compute on many small runs.',
  'A capability test, e.g. a red-team result on a named benchmark, is harder to evade.',
  'The cost is that tests need upkeep, about 3.5 staff-years per cycle by the agency estimate.',
  'We should pay that cost, because the alternative is a rule that nobody can enforce.',
  'The "Blueprint for Federal AI Governance. A Practical Path." sets out the same design.',
  'It also follows the approach already taken in SB 53. The statute leaves the details to regulators.',
  'A no-fault fund covers the harms a licensed system still causes.',
  'Developers pay in according to the risk class of what they ship.',
  'Claims are paid without proof of fault, which keeps litigation short.',
  'The fund is capped, and the cap is reviewed with the trigger.',
  'There are limits, and I want to name them plainly.',
  'Research use under a lab licence is exempt from the screen.',
  'Emergency patches to a deployed system are exempt for thirty days.',
].join(' ');

describe('paragraphsForDisplay (t/1889)', () => {
  it('splits a long one-block statement into 4 to 6 paragraphs, each of at least 2 sentences, losing no text', () => {
    const out = paragraphsForDisplay(LONG);
    const paras = out.split('\n\n');
    expect(paras.length).toBeGreaterThanOrEqual(4);
    expect(paras.length).toBeLessThanOrEqual(6);
    expect(paras.join(' ')).toBe(LONG);
    for (const p of paras) expect(splitSentences(p)!.length).toBeGreaterThanOrEqual(2);
  });

  it('never breaks inside the quoted title or after the SB 53. token, e.g. or 3.5', () => {
    const paras = paragraphsForDisplay(LONG).split('\n\n');
    expect(paras.some(p => p.includes('"Blueprint for Federal AI Governance. A Practical Path."'))).toBe(true);
    expect(paras.some(p => p.endsWith('SB 53.'))).toBe(false);
    expect(paras.some(p => p.endsWith('e.g.') || p.endsWith('about 3.5'))).toBe(false);
    expect(paras.every(p => !p.startsWith('A Practical Path'))).toBe(true);
  });

  it('never starts a paragraph with a back-referring word', () => {
    for (const p of paragraphsForDisplay(LONG).split('\n\n').slice(1)) {
      expect(/^(That|This|These|Those|It|Its|They|Such|So|Then|But|And|Because|Which|Yes|No|Fine)\b/.test(p)).toBe(false);
    }
  });

  it('keeps each paragraph near 60-110 words', () => {
    for (const p of paragraphsForDisplay(LONG).split('\n\n').slice(0, -1)) {
      expect(words(p)).toBeGreaterThanOrEqual(60);
      expect(words(p)).toBeLessThanOrEqual(130);
    }
  });

  it('leaves a 60-word statement as one paragraph', () => {
    const short = Array(12).fill('This is a short sentence of five.').join(' ');
    expect(words(short)).toBeLessThan(90);
    expect(paragraphsForDisplay(short)).toBe(short);
  });

  it('leaves a statement that already has a blank line untouched', () => {
    const t = `${LONG.slice(0, 200)}\n\n${LONG.slice(200)}`;
    expect(paragraphsForDisplay(t)).toBe(t);
  });

  it('leaves text with a list or heading untouched (unsure: do not split)', () => {
    const t = `${LONG}\n- a bullet\n- another`;
    expect(paragraphsForDisplay(t)).toBe(t);
  });

  it('does not split on e.g., i.e., a decimal, a lowercase continuation or an initialism', () => {
    expect(splitSentences('Use a test, e.g. a benchmark. Then check 3.5 percent. The U.S. agency agrees. it continues. Done.')).toEqual([
      'Use a test, e.g. a benchmark.', 'Then check 3.5 percent.', 'The U.S. agency agrees. it continues.', 'Done.',
    ]);
  });

  it('does not end a sentence inside a quoted span, curly or straight', () => {
    expect(splitSentences('He said “Stop now. Right away.” Then he left. She read "A. B. C." and agreed.')).toEqual([
      'He said “Stop now. Right away.”', 'Then he left.', 'She read "A. B. C." and agreed.',
    ]);
  });

  it('returns a long text with too few sentences unchanged', () => {
    const one = `${'word '.repeat(100).trim()}.`;
    expect(paragraphsForDisplay(one)).toBe(one);
  });
});
