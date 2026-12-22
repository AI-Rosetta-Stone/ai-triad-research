// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: matcher, layer merge, transcript marks and synthesis marks.

import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithTopic as render } from '../../../topic/testing';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { findGlossaryMatches, mergeGlossaryLayers } from './matcher';
import { remarkGlossary } from './remarkGlossary';
import { GlossaryTermView } from './GlossaryTermView';
import { GlossaryProvider } from './GlossaryContext';
import { CampText } from '../campText';
import type { DebateGlossaryEntry } from './types';

const entry = (over: Partial<DebateGlossaryEntry>): DebateGlossaryEntry => ({
  id: 'g-merged-design', term: 'the merged design', aliases: [], kind: 'text', definition: 'A shared plan.',
  origin: 'ai', source_turns: [22], updated_at: '2026-12-07T00:00:00Z', ...over,
});
const E = entry({});

describe('findGlossaryMatches', () => {
  it('marks every occurrence, ignoring case, whole words only', () => {
    const m = findGlossaryMatches('The Merged Design works. I accept the merged design. the merged designs fail', [E]);
    expect(m.map(x => x.start)).toEqual([0, 34]);
  });
  it('prefers the longest match and never overlaps', () => {
    const long = entry({ id: 'g-long', term: 'the merged design in principle' });
    const m = findGlossaryMatches('it accepts the merged design in principle', [E, long]);
    expect(m).toHaveLength(1);
    expect(m[0].entryId).toBe('g-long');
  });
  it('lets an admin entry win a tie with a generated one', () => {
    const admin = entry({ id: 'g-admin', origin: 'admin' });
    expect(findGlossaryMatches('the merged design', [E, admin])[0].entryId).toBe('g-admin');
  });
  it('matches aliases and treats regex metacharacters as literals', () => {
    const e = entry({ id: 'g-x', term: 'a+b (c)', aliases: ['[x]*'] });
    expect(findGlossaryMatches('see a+b (c) and [x]* here', [e]).map(x => x.entryId)).toEqual(['g-x', 'g-x']);
    expect(findGlossaryMatches('aab', [e])).toEqual([]);
  });
  it('stays fast on a 52k transcript with 200 entries', () => {
    const entries = Array.from({ length: 200 }, (_, i) => entry({ id: `g-${i}`, term: `coined term ${i}` }));
    const text = 'lorem ipsum coined term 7 dolor sit amet. '.repeat(1250);
    const t0 = performance.now();
    const m = findGlossaryMatches(text, entries);
    expect(performance.now() - t0).toBeLessThan(2000);
    expect(m.length).toBe(1250);
  });
});

describe('mergeGlossaryLayers', () => {
  it('replaces a generated entry by normalised term; an admin alias only takes the surface form from it', () => {
    const admin = entry({ id: 'g-a', origin: 'admin', term: 'The  Merged Design', definition: 'Admin text.' });
    expect(mergeGlossaryLayers([E], [admin]).map(e => e.id)).toEqual(['g-a']);
    const withAlias = entry({ id: 'g-gen', term: 'merge plan', aliases: ['the merged design', 'plan b'] });
    const viaAlias = entry({ id: 'g-b', origin: 'admin', term: 'other', aliases: ['the merged design'] });
    const merged = mergeGlossaryLayers([withAlias], [viaAlias]);
    expect(merged.map(e => e.id)).toEqual(['g-gen', 'g-b']);
    expect(merged[0].aliases).toEqual(['plan b']);
  });
  it('hides a generated entry when the admin entry is suppressed', () => {
    const hide = entry({ id: 'g-h', origin: 'admin', suppressed: true });
    expect(mergeGlossaryLayers([E], [hide])).toEqual([]);
  });
});

function Wrap({ children }: { children: React.ReactNode }) {
  return <GlossaryProvider debateId="d1" generated={[E]} community={false}>{children}</GlossaryProvider>;
}

describe('marks in running text', () => {
  it('marks a term in transcript markdown but not inside a link', () => {
    const { container } = render(
      <Wrap>
        <Markdown
          remarkPlugins={[remarkGfm, [remarkGlossary, { entries: [E] }]]}
          components={{ span: ({ node: _n, className, children, ...p }) => (p as Record<string, string>)['data-glossary-id']
            ? <GlossaryTermView entryId={(p as Record<string, string>)['data-glossary-id']}>{children}</GlossaryTermView>
            : <span className={className}>{children}</span> }}
        >
          {'We use the merged design. See [the merged design](https://example.com) too.'}
        </Markdown>
      </Wrap>,
    );
    expect(container.querySelectorAll('button.glossary-term-trigger')).toHaveLength(1);
    expect(container.querySelector('a')?.textContent).toBe('the merged design');
    expect(container.querySelector('a button')).toBeNull();
  });
  it('marks a term in synthesis text only when asked, and inherits the camp colour inside', () => {
    const { container, rerender } = render(<Wrap><p><CampText text="the merged design" /></p></Wrap>);
    expect(container.querySelector('button')).toBeNull();
    rerender(<Wrap><p><CampText glossary text="the Skeptic merged design" /></p></Wrap>);
    expect(container.querySelector('button')).toBeNull(); // 'the Skeptic merged design' is not the term
    rerender(<Wrap><p><CampText glossary text="Skeptic: the merged design" /></p></Wrap>);
    expect(screen.getByRole('button').textContent).toBe('the merged design');
    expect(container.querySelector('.pov-name')?.textContent).toBe('Skeptic');
  });
  it('shows no mark without a provider, and renders a definition as text, not HTML', async () => {
    const { container } = render(<p><CampText glossary text="the merged design" /></p>);
    expect(container.querySelector('button')).toBeNull();
    const xss = entry({ definition: '<img src=x onerror=alert(1)> **bold**' });
    render(<GlossaryProvider debateId="d2" generated={[xss]} community={false}><p><CampText glossary text="the merged design" /></p></GlossaryProvider>);
    const btn = screen.getAllByRole('button').pop()!;
    btn.focus();
    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toContain('<img src=x onerror=alert(1)> **bold**');
    expect(tip.querySelector('img')).toBeNull();
  });
});

describe('GlossaryTermView edge spaces (t/1609)', () => {
  const view = (before: string, term: React.ReactNode, after: string) => render(
    <GlossaryProvider debateId="d1" generated={[E]} community={false}>
      <p>{before}<GlossaryTermView entryId="g-merged-design">{term}</GlossaryTermView>{after}</p>
    </GlossaryProvider>,
  );
  it('keeps the spaces at the edges of a clipped term outside the trigger', () => {
    const { container } = view('The', ' merged ', 'design');
    expect(container.querySelector('p')?.textContent).toBe('The merged design');
    expect(screen.getByRole('button', { name: 'merged' }).textContent).toBe('merged');
  });
  it('a space on one side only stays on that side', () => {
    const lead = view('The', ' merged', 'design');
    expect(lead.container.querySelector('p')?.textContent).toBe('The mergeddesign');
    lead.unmount();
    const trail = view('The', 'merged ', 'design');
    expect(trail.container.querySelector('p')?.textContent).toBe('Themerged design');
  });
  it('treats a tab or a newline at the edge as whitespace too', () => {
    const { container } = view('The', '\tmerged\n', 'design');
    expect(container.querySelector('p')?.textContent).toBe('The\tmerged\ndesign');
    expect(screen.getByRole('button', { name: 'merged' }).textContent).toBe('merged');
  });
  it('a non-string child is passed through unchanged', () => {
    const { container } = view('The ', <em>merged</em>, ' design');
    expect(container.querySelector('p button em')?.textContent).toBe('merged');
    expect(container.querySelector('p')?.textContent).toBe('The merged design');
  });
});
