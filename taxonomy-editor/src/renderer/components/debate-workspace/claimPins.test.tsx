// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2628 (Quality on #7930, items 4 and 5): the details of the claim markers and the list, and the inline, multi-paragraph and multi-sentence cases of the claim tint.
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { buildClaimModel, remarkClaimSentences } from './claimHighlight';
import { ClaimMark, ClaimsProvider, ClaimsSection, fuzzyNote } from './ClaimsInStatement';

function mount(source: string, claims: string[]) {
  const model = buildClaimModel(source, claims, true);
  const r = render(
    <ClaimsSection entryId="e1" model={model}>
      <div className="body"><Markdown remarkPlugins={[[remarkClaimSentences, { spans: model.spans }], remarkGfm]} components={{ 'claim-mark': ClaimMark } as never}>{source}</Markdown></div>
    </ClaimsSection>,
  );
  return { ...r, model };
}

const LONG_CLAIM = 'Open models speed up research a great deal in every field of science and engineering today.';
const SRC = `${LONG_CLAIM} Nothing else follows this one.`;

describe('the claim markers (Quality 4)', () => {
  it('a claim number 0 renders nothing, and "0,1" renders only marker 1 with no comma', () => {
    const items = [{ n: 1, text: 'First claim text here', kind: 'exact' as const }];
    const { container, rerender } = render(<ClaimsProvider entryId="e" items={items}><ClaimMark data-claims="0" /></ClaimsProvider>);
    expect(container.querySelector('.claim-marks')).toBeNull();
    rerender(<ClaimsProvider entryId="e" items={items}><ClaimMark data-claims="0,1" /></ClaimsProvider>);
    expect([...container.querySelectorAll('button')].map(b => b.textContent)).toEqual(['1']);
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });
  it('the M in "Claim N of M" counts the located claims only, not the ones not located', () => {
    mount(SRC, ['A claim that is nowhere in the text at all', LONG_CLAIM]);
    expect(screen.getByRole('button', { name: /^Claim 1 of 1: / })).toBeTruthy();
  });
  it('the label carries the first 60 characters of the claim and an ellipsis; a claim of exactly 60 is not trimmed and one of 61 is', () => {
    mount(SRC, [LONG_CLAIM]);
    expect(screen.getByRole('button', { name: `Claim 1 of 1: ${LONG_CLAIM.slice(0, 60)}…` })).toBeTruthy();
    document.body.innerHTML = '';
    const c60 = 'Sixty characters of claim text sit in this one sentence here ok'.slice(0, 60); // exactly 60
    expect(c60).toHaveLength(60);
    mount(`${c60} Another sentence follows it here.`, [c60]);
    expect(screen.getByRole('button', { name: `Claim 1 of 1: ${c60}` })).toBeTruthy(); // 60 is not trimmed
    document.body.innerHTML = '';
    const c61 = `${c60}x`;
    mount(`${c61} Another sentence follows it here.`, [c61]);
    expect(screen.getByRole('button', { name: `Claim 1 of 1: ${c60}…` })).toBeTruthy(); // 61 is
  });
  it('two markers on one sentence are separated by a hidden comma', () => {
    const { container } = mount(SRC, [LONG_CLAIM, LONG_CLAIM.replace('today.', 'now.')]);
    const marks = container.querySelector('.claim-marks') as HTMLElement;
    expect([...marks.querySelectorAll('button')].map(b => b.textContent)).toEqual(['1', '2']);
    const comma = marks.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(comma.textContent).toBe(',');
    expect(marks.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  });
  it('a marker moves real keyboard focus to its claim in the list', () => {
    mount(SRC, ['A claim that is nowhere in the text at all', LONG_CLAIM]);
    fireEvent.click(screen.getByRole('button', { name: /^Claim 1 of 1: / }));
    const active = document.activeElement as HTMLElement;
    expect(active.tagName).toBe('LI');
    expect(active.textContent).toContain(LONG_CLAIM);
    expect(active.getAttribute('tabindex')).toBe('-1');
  });
  it('the numbered list items carry their number as the value, so the numbers hold when claims that are not located come first', () => {
    mount(SRC, ['A claim that is nowhere in the text at all', LONG_CLAIM]);
    fireEvent.click(screen.getByRole('button', { name: /Claims in this statement \(2\)/ }));
    const items = [...document.querySelectorAll('ol.claims-list > li')];
    expect(items.map(li => li.getAttribute('value'))).toEqual(['1']);
    expect(document.querySelectorAll('ul.claims-list-plain > li')).toHaveLength(1);
  });
  it('a fuzzy claim in the list says its wording is approximate; an exact one does not', () => {
    mount(SRC, [LONG_CLAIM, 'speed up of research a great deal in every field of open models science and engineering today']);
    fireEvent.click(screen.getByRole('button', { name: /Claims in this statement \(2\)/ }));
    const items = [...document.querySelectorAll('ol.claims-list > li')];
    expect(items).toHaveLength(2);
    expect(items[0].textContent).not.toContain(fuzzyNote);
    expect(items[1].textContent).toContain(fuzzyNote);
  });
});

describe('the claim tint: inline, multi-paragraph and multi-sentence statements (Quality 5)', () => {
  it('each of several sentences in one paragraph is wrapped on its own, with its own marker, and no text is lost', () => {
    const s1 = 'The first claim sentence stands alone in this paragraph.';
    const s3 = 'The third claim sentence also stands alone here at the end.';
    const src = `${s1} A middle sentence carries no claim at all. ${s3}`;
    const { container } = mount(src, [s1, s3]);
    const tints = [...container.querySelectorAll('.claim-sent')];
    expect(tints.map(t => t.textContent)).toEqual([s1, s3]);
    expect([...container.querySelectorAll('.claim-mark')].map(b => b.textContent)).toEqual(['1', '2']);
    expect((container.querySelector('.body p') as HTMLElement).textContent).toBe(`${s1}1 A middle sentence carries no claim at all. ${s3}2`);
  });
  it('a sentence with emphasis and a link inside is one tint, link and emphasis intact, and the marker follows it', () => {
    const src = 'The *key* claim links to a [source page](https://example.com/page) for its evidence base. A closing sentence follows.';
    const { container } = mount(src, ['The key claim links to a source page for its evidence base.']);
    const tint = container.querySelector('.claim-sent') as HTMLElement;
    expect(tint.querySelector('em')?.textContent).toBe('key');
    expect(tint.querySelector('a')?.getAttribute('href')).toBe('https://example.com/page');
    expect(tint.textContent).toBe('The key claim links to a source page for its evidence base.');
    expect(tint.nextElementSibling?.classList.contains('claim-marks')).toBe(true);
  });
  it('a sentence that runs across two paragraphs is tinted in both pieces, with the marker only after the paragraph where it ends', () => {
    const src = 'The claim sentence starts in the first paragraph and\n\ncarries on into the second paragraph where it ends. Another one follows.';
    const { container } = mount(src, ['The claim sentence starts in the first paragraph and carries on into the second paragraph where it ends.']);
    const paras = [...container.querySelectorAll('.body p')];
    expect(paras).toHaveLength(2);
    expect(paras[0].querySelector('.claim-sent')).not.toBeNull();
    expect(paras[1].querySelector('.claim-sent')).not.toBeNull();
    expect(paras[0].querySelector('.claim-marks')).toBeNull();
    expect(paras[1].querySelectorAll('.claim-marks')).toHaveLength(1);
  });
  it('a text node whose value is not its source (an escaped character) is tinted whole, not cut at a wrong offset', () => {
    const src = 'Costs rise \\* sharply when markets fail badly at scale. Another sentence ends here.';
    const { container } = mount(src, ['Costs rise * sharply when markets fail badly at scale.']);
    const para = container.querySelector('.body p') as HTMLElement;
    expect(para.textContent).toBe('Costs rise * sharply when markets fail badly at scale. Another sentence ends here.1');
    const tint = container.querySelector('.claim-sent') as HTMLElement;
    expect(tint.textContent).toBe('Costs rise * sharply when markets fail badly at scale. Another sentence ends here.');
  });
});

describe('claim sentences in two paragraphs (Quality on #7942)', () => {
  it('each paragraph tints its own claim sentence and ends it with its own marker; nothing leaks across the paragraph break', () => {
    const src = 'The first paragraph makes one clear claim here. Another plain sentence follows it.\n\nThe second paragraph makes a different claim there. A closing plain sentence ends it.';
    const { container } = mount(src, ['The first paragraph makes one clear claim here.', 'The second paragraph makes a different claim there.']);
    const paras = [...container.querySelectorAll('p')];
    expect(paras).toHaveLength(2);
    const tint = (p: Element) => [...p.querySelectorAll('.claim-sent')].map(t => t.textContent);
    expect(tint(paras[0])).toEqual(['The first paragraph makes one clear claim here.']);
    expect(tint(paras[1])).toEqual(['The second paragraph makes a different claim there.']);
    expect([...paras[0].querySelectorAll('.claim-mark')].map(b => b.textContent)).toEqual(['1']);
    expect([...paras[1].querySelectorAll('.claim-mark')].map(b => b.textContent)).toEqual(['2']);
    expect(paras[1].textContent).toContain('A closing plain sentence ends it.');
    expect(tint(paras[1]).join('')).not.toContain('closing');
  });
});
