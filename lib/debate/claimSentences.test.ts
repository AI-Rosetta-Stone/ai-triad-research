// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2611: which sentences of a statement carry its claims (Comp-Linguist's prototype rules; the accuracy read repeats on this function).
import { describe, it, expect } from 'vitest';
import { claimSentences, splitSentences, normaliseForMatch, MIN_CLAIM_CHARS, FUZZY_MIN_OVERLAP, FUZZY_MIN_LEAD } from './claimSentences.js';

const texts = (s: string): string[] => splitSentences(s).map(x => x.text);

describe('splitSentences', () => {
  it('splits after . ! ? when a capital follows, with offsets that point at the text', () => {
    const s = 'First point. Second point! Is it third? Yes.';
    expect(texts(s)).toEqual(['First point.', 'Second point!', 'Is it third?', 'Yes.']);
    for (const x of splitSentences(s)) expect(s.slice(x.start, x.end)).toBe(x.text);
  });

  it('does not split inside a URL or a markdown link, and still splits after them', () => {
    expect(texts('See https://example.org/a.b/c.html for details. Then act.')).toEqual(['See https://example.org/a.b/c.html for details.', 'Then act.']);
    expect(texts('The [EU AI Act. Annex III](https://x.eu/a.b. Next) lists uses. It binds.')).toEqual(['The [EU AI Act. Annex III](https://x.eu/a.b. Next) lists uses.', 'It binds.']);
  });

  it.each([
    ['e.g. Congress', 'Rules apply, e.g. Congress may act. Next one.', ['Rules apply, e.g. Congress may act.', 'Next one.']],
    ['i.e. The', 'It is binding, i.e. The law applies. Done.', ['It is binding, i.e. The law applies.', 'Done.']],
    ['U.S. Congress', 'The U.S. Congress voted. It passed.', ['The U.S. Congress voted.', 'It passed.']],
    ['Sec. 230', 'Under Sec. 230 platforms are shielded. Critics object.', ['Under Sec. 230 platforms are shielded.', 'Critics object.']],
    ['Dr. Smith', 'Dr. Smith argued the point. Others agreed.', ['Dr. Smith argued the point.', 'Others agreed.']],
    ['an initial', 'J. Smith wrote it. It is long.', ['J. Smith wrote it.', 'It is long.']],
    ['et al.', 'Lee et al. Showed the effect. It held.', ['Lee et al. Showed the effect.', 'It held.']],
    ['a decimal', 'Costs rose 3.5 percent. That is a lot.', ['Costs rose 3.5 percent.', 'That is a lot.']],
  ])('does not split after %s', (_n, s, want) => {
    expect(texts(s)).toEqual(want);
  });

  it('does not split before a lower-case word or a digit; keeps a closing quote with its sentence', () => {
    expect(texts('It ended, etc. and then began. New start.')).toEqual(['It ended, etc. and then began.', 'New start.']);
    expect(texts('Section 5. 12 firms agreed. Done.')).toEqual(['Section 5. 12 firms agreed.', 'Done.']);
    expect(texts('He said "no." Then he left.')).toEqual(['He said "no."', 'Then he left.']);
  });

  it('an empty or blank text has no sentences; a text with no terminator is one sentence', () => {
    expect(splitSentences('')).toEqual([]);
    expect(splitSentences('   \n ')).toEqual([]);
    expect(texts('Just one clause with no end')).toEqual(['Just one clause with no end']);
  });
});

describe('normaliseForMatch', () => {
  it('straightens curly quotes, collapses white space and lower-cases', () => {
    expect(normaliseForMatch('  The \u201cBig\u201d  Plan\n\u2019s  end ')).toBe('the "big" plan \'s end');
  });
});

describe('claimSentences', () => {
  const statement = 'Compute governance works. Export controls cut data-centre build-outs by 40 percent in 2024. Industry lobbyists dispute the figure. See [the report](https://x.org/r.pdf) for the data.';

  it('an exact claim maps to the sentence it sits in, case, quotes and spacing aside', () => {
    const r = claimSentences(statement, ['export controls  cut data-centre build-outs by 40 percent in 2024']);
    expect(r.matches).toEqual([{ claimIndex: 0, sentenceIndex: 1, kind: 'exact', score: 1 }]);
    expect(r.sentenceIndex).toEqual([1]);
    expect(r.unmapped).toEqual([]);
  });

  it('accepts the saved { claim } objects and strings alike', () => {
    const r = claimSentences(statement, [{ claim: 'Industry lobbyists dispute the figure' }, 'Compute governance works']);
    expect(r.matches.map(m => [m.claimIndex, m.sentenceIndex, m.kind])).toEqual([[0, 2, 'exact'], [1, 0, 'exact']]);
    expect(r.sentenceIndex).toEqual([0, 2]);
  });

  it('a reworded claim maps by word overlap (fuzzy), with its score; the best sentence only', () => {
    const r = claimSentences(statement, ['Data-centre build-outs fell by 40 percent in 2024 after export controls']);
    expect(r.matches).toHaveLength(1);
    expect(r.matches[0]).toMatchObject({ claimIndex: 0, sentenceIndex: 1, kind: 'fuzzy' });
    expect(r.matches[0].score).toBeGreaterThanOrEqual(FUZZY_MIN_OVERLAP);
    expect(r.matches[0].score).toBeLessThan(1);
  });

  it('a claim below the overlap threshold is unmapped', () => {
    const r = claimSentences(statement, ['Regulators ought to subsidise open-source model weights for universities']);
    expect(r.matches).toEqual([]);
    expect(r.unmapped).toEqual([0]);
  });

  it('a claim shorter than the minimum is not matched, even when it is in the text', () => {
    const short = 'Compute works';
    expect(short.length).toBeLessThan(MIN_CLAIM_CHARS);
    const r = claimSentences('Compute works well. Other things happen.', [short]);
    expect(r.unmapped).toEqual([0]);
  });

  it('a fuzzy claim whose two best sentences are within the lead is unmapped (a tie leaves it unmapped)', () => {
    const tied = 'Audits catch fraud early in large labs. Audits catch fraud early in small labs. Unrelated closing remark here.';
    const r = claimSentences(tied, ['Audits catch fraud early across large and small labs']);
    expect(r.matches).toEqual([]);
    expect(r.unmapped).toEqual([0]);
    expect(FUZZY_MIN_LEAD).toBe(0.1);
  });

  it('a single-sentence statement needs only the overlap, not a lead', () => {
    const r = claimSentences('Export controls reduced data-centre build-outs across three regions in 2024.', ['Export controls reduced data-centre build-outs in three regions during 2024']);
    expect(r.matches[0]).toMatchObject({ sentenceIndex: 0, kind: 'fuzzy' });
  });

  it('two claims in the same sentence give one sentence index; unmapped claims keep their own index', () => {
    const r = claimSentences(statement, ['Export controls cut data-centre build-outs', 'build-outs by 40 percent in 2024', 'Nothing here matches anything at all in this text']);
    expect(r.matches.map(m => m.sentenceIndex)).toEqual([1, 1]);
    expect(r.sentenceIndex).toEqual([1]);
    expect(r.unmapped).toEqual([2]);
  });

  it('a link-heavy statement: a claim in the sentence with the markdown link and the URL maps to that whole sentence', () => {
    const s = 'The report [Audit costs, 2024](https://example.org/a.b/c.d?x=1.5) found costs of 2.5 million dollars for small labs. Larger labs paid more. See https://example.org/e.f. Nothing else.';
    const r = claimSentences(s, ['costs of 2.5 million dollars for small labs', 'Larger labs clearly paid more']);
    expect(r.matches.map(m => [m.sentenceIndex, m.kind])).toEqual([[0, 'exact'], [1, 'fuzzy']]);
    // As in the prototype, a bare URL runs to the next space, so its trailing full stop does not end a sentence.
    expect(splitSentences(s)).toHaveLength(3);
  });

  it('a claim that sits inside a quoted span with curly quotes still matches exactly', () => {
    const r = claimSentences('She called it \u201cthe decisive safeguard of the decade.\u201d Others disagreed.', ['called it "the decisive safeguard of the decade."']);
    expect(r.matches[0]).toMatchObject({ sentenceIndex: 0, kind: 'exact' });
  });

  it('no statement, no claims and non-string claims are handled without error', () => {
    expect(claimSentences('', ['Some claim that is long enough to try'])).toEqual({ sentenceIndex: [], matches: [], unmapped: [0] });
    expect(claimSentences('One sentence here.', [])).toEqual({ sentenceIndex: [], matches: [], unmapped: [] });
    expect(claimSentences('One sentence here.', [undefined as never, { claim: undefined as never }]).unmapped).toEqual([0, 1]);
  });
});

// Quality's pins on #7925 (p/132#483): the thresholds and the splitter's edges.
describe('claimSentences thresholds', () => {
  const quick = 'The quick brown fox jumps over the lazy dog today.';

  it('the claim floor is exactly 20 normalised characters: 19 is not matched, 20 is', () => {
    expect('quick brown fox jum'.length).toBe(19);
    expect('quick brown fox jump'.length).toBe(MIN_CLAIM_CHARS);
    expect(claimSentences(quick, ['quick brown fox jum']).unmapped).toEqual([0]);
    expect(claimSentences(quick, ['quick brown fox jump']).matches).toEqual([{ claimIndex: 0, sentenceIndex: 0, kind: 'exact', score: 1 }]);
  });

  const claim10 = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet';
  const unrelated = 'Unrelated words appear in the other sentence.';

  it('fuzzy needs a share of exactly 0.7 or more: 7 of 10 words match, 6 of 10 do not', () => {
    const seven = claimSentences(`Alpha bravo charlie delta echo foxtrot golf were noted. ${unrelated}`, [claim10]);
    expect(seven.matches).toEqual([{ claimIndex: 0, sentenceIndex: 0, kind: 'fuzzy', score: 0.7 }]);
    const six = claimSentences(`Alpha bravo charlie delta echo foxtrot were noted. ${unrelated}`, [claim10]);
    expect(six.matches).toEqual([]);
    expect(six.unmapped).toEqual([0]);
  });

  it('the lead over the second best sentence: 0.8 against 0.7 maps to the leader, 0.8 against 0.75 (a 20-word claim) does not', () => {
    const eight = 'Alpha bravo charlie delta echo foxtrot golf hotel were noted.';
    const sevenOther = 'Alpha bravo charlie delta echo foxtrot golf were also noted.';
    const lead = claimSentences(`${eight} ${sevenOther}`, [claim10]);
    expect(lead.matches).toEqual([{ claimIndex: 0, sentenceIndex: 0, kind: 'fuzzy', score: 0.8 }]);
    const words20 = Array.from({ length: 20 }, (_, i) => `w${i}x`);
    const a = `Start ${words20.slice(0, 16).join(' ')} end.`; // 16 of 20 = 0.8
    const b = `Start ${words20.slice(0, 15).join(' ')} end.`; // 15 of 20 = 0.75
    const close = claimSentences(`${a} ${b}`, [words20.join(' ')]);
    expect(close.matches).toEqual([]);
    expect(close.unmapped).toEqual([0]);
  });

  it('the fuzzy score is rounded to two places (7 of 9 words is 0.78, 5 of 7 is 0.71)', () => {
    const nine = 'one two three four five six seven eight nine';
    const r = claimSentences('One two three four five six seven were found. Other text sits here.', [nine]);
    expect(r.matches[0].score).toBe(0.78);
    const seven = 'one two three four five six seven';
    const r2 = claimSentences('One two three four five were found. Other text sits here.', [seven]);
    expect(r2.matches[0].score).toBe(0.71);
  });

  it('a claim found in two sentences maps to the first', () => {
    const r = claimSentences('The quick brown fox jumps over. The quick brown fox jumps over again.', ['quick brown fox jumps']);
    expect(r.matches).toEqual([{ claimIndex: 0, sentenceIndex: 0, kind: 'exact', score: 1 }]);
  });

  it('words are letters and digits in any script: a digit-heavy claim separates two sentences that only the numbers tell apart', () => {
    const s = 'Totals for 2024 2025 2026 2027 2028 rose. Totals for 2019 2020 2021 2022 2023 fell.';
    const r = claimSentences(s, ['totals 2024 2025 2026 2027 2028']);
    expect(r.matches).toEqual([{ claimIndex: 0, sentenceIndex: 0, kind: 'fuzzy', score: 1 }]);
  });
});

describe('splitSentences edges', () => {
  it.each([
    ['vs.', 'Compare A vs. The other plan works. Next.', 2],
    ['Inc.', 'Acme Inc. Then expanded abroad. Next.', 2],
    ['Mr.', 'Mr. Jones objected strongly. Next.', 2],
    ['Ms.', 'Ms. Lee agreed with them. Next.', 2],
    ['i.e.', 'The rule binds, i.e. The firm complies. Next.', 2],
    ['e.g.', 'Rules apply, e.g. Congress may act. Next.', 2],
    ['Sec.', 'Under Sec. The statute says so. Next.', 2],
    ['No.', 'Resolution No. The vote failed. Next.', 2],
  ])('does not split after %s, and does split after the sentence that follows it', (_a, s, count) => {
    expect(splitSentences(s)).toHaveLength(count);
  });

  it('a bare web address carries its final full stop, so no split falls inside it', () => {
    expect(texts('See https://example.org/page. Then act. End.')).toEqual(['See https://example.org/page. Then act.', 'End.']);
  });

  it('offsets point at the trimmed sentence even after leading blank space', () => {
    const s = '  \n First one.\n\n   Second one.   Third one.';
    const parts = splitSentences(s);
    expect(parts.map(x => x.text)).toEqual(['First one.', 'Second one.', 'Third one.']);
    for (const x of parts) expect(s.slice(x.start, x.end)).toBe(x.text);
  });
});
