// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { wordsIn } from './quote.js';
import { parseDraftReply, renderStatement, type ReplyContext } from './reply.js';

// A made-up bill: wrapped, indented, with the marks and dashes a printed bill uses.
const BILL = [
  "SEC. 2. HARBOR BELLS.",
  "    (a) In General.--Each harbor master shall ring the ``morning bell'' before",
  "the first vessel leaves, and shall keep a written",
  "        log of each ringing--including the hour.",
  "    (b) Penalty.—A harbor master who fails to ring the bell’s second peal",
  "shall pay a fine of not more than $50 – per day.",
].join('\r\n');

describe('a quote found in wrapped, indented text (t/3985)', () => {
  it.each([
    ['over a line end', 'before the first vessel leaves', 'before\r\nthe first vessel leaves'],
    ['over an indent', 'a written log of each ringing', 'a written\r\n        log of each ringing'],
    ['straight marks for doubled ones', 'the "morning bell" before', "the ``morning bell'' before"],
    ['curly marks', 'the “morning bell” before', "the ``morning bell'' before"],
    ['single marks', "the 'morning bell' before", "the ``morning bell'' before"],
    ['a straight apostrophe', "the bell's second peal", 'the bell’s second peal'],
    ['an em dash for two hyphens', 'In General.—Each harbor master', 'In General.--Each harbor master'],
    ['two hyphens for an em dash', 'Penalty.--A harbor master', 'Penalty.—A harbor master'],
    ['spaces beside a dash', 'ringing — including the hour.', 'ringing--including the hour.'],
    ['an en dash, spaces dropped', '$50—per day', '$50 – per day'],
  ])('%s', (_, quote, exact) => {
    expect(wordsIn(BILL, quote)).toBe(exact);
  });

  it.each(['before the last vessel leaves', 'vessel first the leaves', 'shallkeep a written', 'Each harbor-master', '', '   '])('refuses %j', quote => {
    expect(wordsIn(BILL, quote)).toBeUndefined();
  });
});

describe('a word split by a hyphen at a line end (t/3985)', () => {
  const TEXT = 'a decision-\r\n        making system under the regula-\n  tion, with pre- and post-sale\nduties for each harbor-master, and pre-\nand post-trial review';

  it.each([
    ['a real hyphen at the break', 'a decision-making system', 'a decision-\r\n        making system'],
    ['a word split in two', 'the regulation', 'the regula-\n  tion'],
    ['a hyphen followed by a space', 'pre- and post-sale duties', 'pre- and post-sale\nduties'],
    ['a hanging hyphen at a break', 'pre- and post-trial', 'pre-\nand post-trial'],
  ])('%s', (_, quote, exact) => {
    expect(wordsIn(TEXT, quote)).toBe(exact);
  });

  it.each(['harbor master', 'preand post-sale'])('refuses %j', quote => {
    expect(wordsIn(TEXT, quote)).toBeUndefined();
  });
});

describe("a page foot from a printed bill's PDF (t/4011)", () => {
  // Made up, in the shape a PDF of a printed bill gives.
  const FOOT = '\n\n•S 99 IS\nVerDate Sep 11 2014\n\n09:00 Jan 02, 2026\n\nJkt 000000\n\nPO 00000\n\nFrm 00002\n\nFmt 6652\n\nSfmt 6201\n\nE:\\BILLS\\S99.IS\n\nS99\n\n\fpress on HOST with BILLS\n\n';
  const TEXT = `the same harb-${FOOT}or bell, rung at each${FOOT}high tide`;

  it.each([
    ['a word it splits', 'the same harbor bell', `the same harb-${FOOT}or bell`],
    ['words on either side of it', 'at each high tide', `at each${FOOT}high tide`],
  ])('passes over it in %s', (_, quote, exact) => {
    expect(wordsIn(TEXT, quote)).toBe(exact);
  });

  it('passes over no other text between the halves of a word', () => {
    expect(wordsIn('the same harb-\n\nVerDate Sep 11 2014\n\nor bell', 'the same harbor bell')).toBeUndefined();
  });
});

describe('a reply that quotes wrapped text (t/3985)', () => {
  const ctx: ReplyContext = { kind: 'first', part: BILL, toJudge: [], problemIds: [], ownIds: [], knownTaxonomyId: () => true };
  const raw = (quote: string, what = 'No hour is set') => JSON.stringify({ position: 'objection', problems: [{ quote, what_goes_wrong: what }], notes: [{ quote: 'a written log', note: 'Which log', kind: 'unclear' }] });

  it("keeps the part's own words, which the author's change can replace, and states them on one line", () => {
    const out = parseDraftReply(raw('before the first vessel leaves'), ctx);
    if ('fault' in out) throw new Error(out.fault);
    const [problem] = out.reply.problems;
    expect(BILL.replace(problem.quote, 'by six')).toContain("bell'' by six, and shall keep");
    expect(out.reply.notes[0].quote).toBe('a written\r\n        log');
    expect(renderStatement(out.reply, () => '')).toContain('On "before the first vessel leaves": No hour is set');
    expect(renderStatement(out.reply, () => '')).toContain('Drafting note on "a written log": Which log');
  });

  it('tells a quote that is not there from a problem that says nothing', () => {
    expect(parseDraftReply(raw('before the tide turns'), ctx)).toEqual({ fault: "a problem's quote is not in the part" });
    expect(parseDraftReply(raw('before the first vessel', ''), ctx)).toEqual({ fault: 'a problem with no quote, or that says nothing' });
  });
});
