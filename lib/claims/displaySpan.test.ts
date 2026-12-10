// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it } from 'vitest';
import { displayEndOf } from './displaySpan.js';

/** The display text of the span that covers `phrase` in `text`, from its start to the display end. */
function display(text: string, phrase: string, whole = phrase): string {
  const start = text.indexOf(phrase);
  expect(start, `"${phrase}" is in the text`).toBeGreaterThanOrEqual(0);
  const end = start + whole.length;
  return text.slice(start, displayEndOf(text, start, end));
}

describe('displayEndOf (t/1778, TL ruling t/1598#4)', () => {
  it('extends a span that ends mid-sentence to the next terminal', () => {
    expect(display('Models need oversight to be safe. Regulators agree.', 'Models need')).toBe('Models need oversight to be safe.');
  });

  it('leaves a span that already ends at a terminal unchanged: . ! ? … with closing quotes, brackets and a footnote number', () => {
    for (const t of ['It is safe.', 'Is it safe?', 'Stop!', 'Well…', 'He said "stop."', 'It is safe.)', 'See the rule.4', 'It is safe.”', 'It is safe.  ']) {
      const text = `${t} Next sentence here.`;
      expect(displayEndOf(text, 0, t.length), t).toBe(t.length);
    }
  });

  it("handles the glued join 'word.Word' (no whitespace after the period)", () => {
    const text = 'The agency issued the rule.Industry groups objected to the rule.';
    expect(display(text, 'The agency')).toBe('The agency issued the rule.');
    expect(display('x. a draft that broke off.Next one here. And more.', 'a draft')).toBe('a draft that broke off.');
  });

  it('an unpunctuated list line runs to the paragraph break and no further', () => {
    const text = 'Intro sentence.\n\n- compute thresholds\n- model evaluations\n- incident reporting\n\nAnother paragraph. With text.';
    const start = text.indexOf('- compute');
    const out = text.slice(start, displayEndOf(text, start, start + '- compute thresholds'.length));
    expect(out).toBe('- compute thresholds\n- model evaluations\n- incident reporting');
  });

  it('never reaches a terminal that is inside the next paragraph', () => {
    const text = 'A heading with no end\n\nThe next paragraph ends here.';
    const out = display(text, 'A heading');
    expect(out).toBe('A heading with no end');
    expect(out).not.toContain('next paragraph');
  });

  it('a blank line with spaces or tabs on it is still a paragraph break, and trailing spaces before the break are trimmed', () => {
    const text = 'Heading text   \n \t \nBody sentence.';
    expect(display(text, 'Heading')).toBe('Heading text');
    expect(display('Heading text \t \t\n\nBody sentence.', 'Heading')).toBe('Heading text'); // tabs before the break are trimmed too
  });

  it('a span that ends at or past a paragraph break is unchanged', () => {
    const text = 'First part without end\n\nSecond part. Third.';
    const a = text.indexOf('\n\n');
    expect(displayEndOf(text, 0, a)).toBe(a); // ends exactly at the break
    expect(displayEndOf(text, 0, a + 2)).toBe(a + 2 + 'Second part.'.length); // starts after it: extends within its own paragraph
  });

  it('stops at the text end when there is no terminal and no break', () => {
    const text = 'A trailing fragment with no end';
    expect(displayEndOf(text, 0, 10)).toBe(text.length);
    expect(displayEndOf(text, 0, text.length)).toBe(text.length);
  });

  it('is not fooled by decimals, initials, abbreviations or a lowercase word after the period', () => {
    expect(display('The rate was 3.5 percent in total. Then it fell.', 'The rate')).toBe('The rate was 3.5 percent in total.');
    expect(display('Dr. J. Smith argued that safety matters. Others differ.', 'Dr. J.', 'Dr. J. Smith')).toBe('Dr. J. Smith argued that safety matters.');
    expect(display('Rules such as e.g. the EU AI Act apply here. More follows.', 'Rules such')).toBe('Rules such as e.g. the EU AI Act apply here.');
    expect(display('The U.S. Congress voted on it. Later.', 'The U.S.', 'The U.S.')).toBe('The U.S. Congress voted on it.');
    expect(display('See vs. the earlier draft of the rule. Next.', 'See vs.')).toBe('See vs. the earlier draft of the rule.');
  });

  it('! and ? end a sentence found AFTER the stored end', () => {
    expect(display('Is the rule safe enough to adopt? Many say no. Others differ.', 'Is the rule')).toBe('Is the rule safe enough to adopt?');
    expect(display('We must act now! Delay costs lives. Done.', 'We must')).toBe('We must act now!');
    expect(display('Wait… what happened next? Nobody knew.', 'Wait')).toBe('Wait…');
  });

  it('keeps going past an initial, an abbreviation or a lowercase word after a period that is found AFTER the stored end', () => {
    expect(display('The paper argued by J. Smith that safety matters. Others differ.', 'The paper')).toBe('The paper argued by J. Smith that safety matters.');
    expect(display('The paper cited Dr. Jones and the U.S. Congress on safety. Others differ.', 'The paper')).toBe('The paper cited Dr. Jones and the U.S. Congress on safety.');
    expect(display('The paper cites rules, e.g. the EU act, and vs. the old one. Others differ.', 'The paper')).toBe('The paper cites rules, e.g. the EU act, and vs. the old one.');
    expect(display('Prices rose 3.5 percent and 2.0 later on. Others fell.', 'Prices')).toBe('Prices rose 3.5 percent and 2.0 later on.');
  });

  it('a glued capital ends the sentence after any letter or digit, and a 4-digit number after a period is not a footnote', () => {
    expect(display('The GPT.Next release shipped. Later.', 'The')).toBe('The GPT.');
    expect(display('It ended.2024 The year passed. Next.', 'It')).toBe('It ended.2024 The year passed.');
    expect(display('It ended.24 Then more. Next.', 'It')).toBe('It ended.24');
    expect(display('It ended.24 and then more. Next.', 'It')).toBe('It ended.24 and then more.'); // a lowercase word after the footnote: the sentence goes on
  });

  it('only a real boundary after ! or ? ends a sentence; a lone dot and an ellipsis never do', () => {
    expect(display('A query like what?x goes on here. End.', 'A query')).toBe('A query like what?x goes on here.');
    expect(display('The value is . Not known yet. End.', 'The value')).toBe('The value is . Not known yet.');
    expect(display('He said wait... Then he left. Done.', 'He said')).toBe('He said wait... Then he left.');
  });

  it('footnote numbers: one, two and three digits are footnotes; digits glued to the next word are not', () => {
    for (const n of ['2', '24', '123']) expect(display(`It was settled.${n} Then more.`, 'It was'), n).toBe(`It was settled.${n}`);
    expect(display('It ended.24Then more here. Next.', 'It')).toBe('It ended.24Then more here.');
  });

  it('a span that ends on a decimal or an initial is not taken for a finished sentence', () => {
    expect(display('The rate rose to 3.5 percent in total. Then.', 'The rate rose to 3.5')).toBe('The rate rose to 3.5 percent in total.');
    expect(display('The paper argued by J. Smith in 2020. Then.', 'The paper argued by J.')).toBe('The paper argued by J. Smith in 2020.');
    expect(display('The paper cited Dr. Jones in 2020. Then.', 'The paper cited Dr.')).toBe('The paper cited Dr. Jones in 2020.');
  });

  it('a hostile run of letters and dots is scanned in linear time and is not taken for an abbreviation (Security p/232#58)', () => {
    const hostile = `start ${'a.'.repeat(60000)}b done. Next sentence.`;
    const t0 = Date.now();
    const end = displayEndOf(hostile, 0, 5);
    expect(Date.now() - t0).toBeLessThan(2000); // it was quadratic before the look-back limit: tens of seconds
    expect(end).toBeGreaterThanOrEqual(5);
    expect(end).toBeLessThanOrEqual(hostile.length);
    const longWord = `Intro ${'x'.repeat(40)}e.g. Then it goes on to the end. Next.`;
    // a 40-letter run before "e.g." is one long word, not the abbreviation, so its period ends the sentence (as it did before the look-back limit)
    expect(longWord.slice(0, displayEndOf(longWord, 0, 5))).toBe(`Intro ${'x'.repeat(40)}e.g.`);
  });

  it('a terminal right at the stored end (the period is the next character) is included', () => {
    const text = 'The agency issued the rule. Then more.';
    const start = 0;
    const end = text.indexOf('.');
    expect(text.slice(start, displayEndOf(text, start, end))).toBe('The agency issued the rule.');
  });

  it('a terminal followed by closing quotes, brackets and a footnote number takes them with it', () => {
    expect(display('He called it "unsafe." The press agreed.', 'He called it')).toBe('He called it "unsafe."');
    expect(display('The risk is large (see below.) Then more.', 'The risk')).toBe('The risk is large (see below.)');
    expect(display('Competition among states matters.2 Other scholarship follows.', 'Competition among')).toBe('Competition among states matters.2');
    expect(display('A figure of 12.3 appears.4 More.', 'A figure')).toBe('A figure of 12.3 appears.4');
  });

  it('a number right after a period that starts a word is not a footnote', () => {
    expect(display('Version 2 was released. 2024 followed.', 'Version 2')).toBe('Version 2 was released.');
    expect(display('We reached 5.2x faster runs overall. Done.', 'We reached')).toBe('We reached 5.2x faster runs overall.');
  });

  it('offsets are UTF-16 code units, as the stored ones: an emoji before the span does not shift the result', () => {
    const text = '🚀🚀 Launch notes mid-sentence and then the end. Next.';
    const start = text.indexOf('Launch');
    const end = displayEndOf(text, start, start + 'Launch notes'.length);
    expect(text.slice(start, end)).toBe('Launch notes mid-sentence and then the end.');
    expect(end).toBe(text.indexOf('end.') + 'end.'.length);
  });

  it('returns the stored end for a malformed span: out of range, reversed, not an integer', () => {
    const text = 'Some text here. More.';
    expect(displayEndOf(text, 0, 999)).toBe(999);
    expect(displayEndOf(text, 5, 2)).toBe(2);
    expect(displayEndOf(text, -1, 4)).toBe(4);
    expect(displayEndOf(text, 0, 2.5)).toBe(2.5);
    expect(displayEndOf('', 0, 0)).toBe(0);
  });

  it('never returns less than the stored end and never more than the text length', () => {
    const text = 'a b. c d e. f g\n\nh i. j';
    for (let s = 0; s < text.length; s++) {
      for (let e = s; e <= text.length; e++) {
        const out = displayEndOf(text, s, e);
        expect(out, `[${s},${e})`).toBeGreaterThanOrEqual(e);
        expect(out, `[${s},${e})`).toBeLessThanOrEqual(text.length);
      }
    }
  });

  it('extends across a single newline (a wrapped line) but not across a blank line', () => {
    const text = 'The committee considered the proposal\nand voted to adopt it. Then it adjourned.';
    expect(display(text, 'The committee')).toBe('The committee considered the proposal\nand voted to adopt it.');
  });
});
