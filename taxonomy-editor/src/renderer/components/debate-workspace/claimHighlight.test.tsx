// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2614 (t/2611, Design spec t/2611#2): the claim model, the tint and the numbered markers in rendered Markdown, the disclosure, and the toggle.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { buildClaimModel, claimTextsOf, remarkClaimSentences } from './claimHighlight';
import { ClaimMark, ClaimsSection, ShowClaimsButton } from './ClaimsInStatement';
import { setShowClaims } from './claimsToggle';
import * as scrolling from '../../utils/scrollWithin';

const SRC = 'Open models speed up research a great deal. Some of it is [linked](https://example.com/a.b) and *italic* text here. Nothing else follows this one.';
const CLAIMS = ['Open models speed up research a great deal.', 'Linked and italic text here is some of it', 'A claim that is nowhere in the text at all'];

function mount(source: string, claims: string[], located = true) {
  const model = buildClaimModel(source, claims, located);
  return render(
    <ClaimsSection entryId="e1" model={model}>
      <div className="body"><Markdown remarkPlugins={[[remarkClaimSentences, { spans: model.spans }], remarkGfm]} components={{ 'claim-mark': ClaimMark } as never}>{source}</Markdown></div>
    </ClaimsSection>,
  );
}

describe('buildClaimModel', () => {
  it('numbers mapped claims first in claim order, then lists the ones not located without a number', () => {
    const m = buildClaimModel(SRC, [CLAIMS[2], CLAIMS[0]], true);
    expect(m.items.map(i => [i.n, i.text === CLAIMS[0]])).toEqual([[1, true], [null, false]]);
    expect(m.spans).toHaveLength(1);
    expect(m.spans[0].numbers).toEqual([1]);
  });
  it('text that is not the statement (the Brief) tints nothing and numbers nothing', () => {
    const m = buildClaimModel(SRC, CLAIMS, false);
    expect(m.spans).toEqual([]);
    expect(m.items.every(i => i.n === null && i.kind === null)).toBe(true);
    expect(m.located).toBe(false);
  });
  it('claimTextsOf reads the saved my_claims (objects or strings), none when absent', () => {
    expect(claimTextsOf({ my_claims: [{ claim: 'a b c', targets: [] }, 'plain', { claim: '  ' }, 7] })).toEqual(['a b c', 'plain']);
    expect(claimTextsOf(undefined)).toEqual([]);
  });
});

describe('the tint and the markers in the rendered text', () => {
  it('wraps the claim sentence in a tinted span and ends it with a numbered marker button named by the claim; other sentences are plain', () => {
    const { container } = mount(SRC, CLAIMS);
    const tinted = [...container.querySelectorAll('.claim-sent')];
    expect(tinted.length).toBeGreaterThan(0);
    expect(tinted[0].textContent).toContain('Open models speed up research a great deal.');
    expect(container.querySelector('.body')?.textContent).toContain('Nothing else follows this one.');
    expect(tinted.some(t => t.textContent?.includes('Nothing else'))).toBe(false);
    const mark = screen.getAllByRole('button', { name: /^Claim 1 of \d: Open models speed up research a great deal\.$/ })[0];
    expect(mark.textContent).toBe('1');
  });
  it('a sentence with a link and emphasis inside stays whole inside one tint, link and italics intact', () => {
    const { container } = mount(SRC, [CLAIMS[1]]);
    const t = container.querySelector('.claim-sent') as HTMLElement;
    expect(t.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a.b');
    expect(t.querySelector('em')?.textContent).toBe('italic');
  });
  it('a sentence carrying two claims shows 1,2 as two buttons', () => {
    const { container } = mount(SRC, [CLAIMS[0], 'Open models speed up research a great deal']);
    const marks = container.querySelector('.claim-marks') as HTMLElement;
    expect([...marks.querySelectorAll('button')].map(b => b.textContent)).toEqual(['1', '2']);
  });
  it('the fuzzy marker says so in its tooltip; an exact one has none', () => {
    const { container } = mount(SRC, [CLAIMS[0], 'speed up of research a great deal open models']);
    const buttons = [...container.querySelectorAll('.claim-mark')] as HTMLElement[];
    expect(buttons.map(b => b.getAttribute('title'))).toContain('Matched by wording, approximate.');
    expect(buttons.map(b => b.getAttribute('title'))).toContain(null);
  });
});

describe('the Claims in this statement disclosure', () => {
  it('is closed with its count; opening lists the numbered claims, then Not located in the text (N) with plain text', () => {
    mount(SRC, CLAIMS);
    const toggle = screen.getByRole('button', { name: /^▸ Claims in this statement \(3\)$|Claims in this statement \(3\)/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Not located in the text (1)' })).toBeTruthy();
    expect(screen.getByText('A claim that is nowhere in the text at all')).toBeTruthy();
    expect(document.querySelectorAll('ol.claims-list li')).toHaveLength(2);
  });
  it('a marker opens the list and moves focus to its claim', () => {
    mount(SRC, CLAIMS);
    const claim = document.querySelector<HTMLElement>('ol.claims-list li')!;
    const focus = vi.spyOn(claim, 'focus');
    const scroll = vi.spyOn(scrolling, 'scrollWithin');
    fireEvent.click(screen.getAllByRole('button', { name: /^Claim 1 of/ })[0]);
    expect(screen.getByRole('button', { name: /Claims in this statement/ }).getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement?.textContent).toContain('Open models speed up research a great deal.');
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(scroll).toHaveBeenCalledWith(claim, { block: 'nearest' });
    focus.mockRestore();
    scroll.mockRestore();
  });
  it('with no mapped sentence everything is under Not located; with no claims there is no disclosure; the Brief lists plainly with no subheading', () => {
    const { unmount } = mount('Short unrelated words only here.', [CLAIMS[2]]);
    fireEvent.click(screen.getByRole('button', { name: /Claims in this statement \(1\)/ }));
    expect(screen.getByRole('heading', { name: 'Not located in the text (1)' })).toBeTruthy();
    expect(document.querySelector('.claim-sent')).toBeNull();
    unmount();
    mount(SRC, []);
    expect(screen.queryByRole('button', { name: /Claims in this statement/ })).toBeNull();
    document.body.innerHTML = '';
    mount(SRC, CLAIMS, false);
    fireEvent.click(screen.getByRole('button', { name: /Claims in this statement \(3\)/ }));
    expect(screen.queryByRole('heading', { name: /Not located/ })).toBeNull();
    expect(document.querySelector('.claim-sent')).toBeNull();
  });
});

describe('the Show claims toggle', () => {
  beforeEach(() => { setShowClaims('brief', false); setShowClaims('transcript', false); });
  it('is off by default, pressed when on, per view; hidden when no statement has claims', () => {
    const t = [{ metadata: { my_claims: [{ claim: 'x y z' }] } }];
    const { rerender } = render(<ShowClaimsButton view="transcript" transcript={t} />);
    const btn = screen.getByRole('button', { name: 'Show claims' });
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(btn);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    rerender(<ShowClaimsButton view="brief" transcript={t} />);
    expect(screen.getByRole('button', { name: 'Show claims' }).getAttribute('aria-pressed')).toBe('false'); // the other view is independent
    rerender(<ShowClaimsButton view="brief" transcript={[{ metadata: {} }]} />);
    expect(screen.queryByRole('button', { name: 'Show claims' })).toBeNull();
  });
});
