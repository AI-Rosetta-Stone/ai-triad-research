// t/1605: the vocabulary annotator's renderMark hook, and a glossary mark winning over a vocabulary mark on the same words.
import { describe, it, expect } from 'vitest';
import React from 'react';
import { render } from '@testing-library/react';
import { getDebateMarkdownComponents, type VocabMark } from './vocabularyAnnotations';

const RES = [{ colloquial: 'alignment', canonical: 'goal alignment', confidence: 'high' }];
const para = (comps: ReturnType<typeof getDebateMarkdownComponents>, children: React.ReactNode) => {
  const P = comps.p;
  return render(<P>{children}</P>);
};

describe('getDebateMarkdownComponents vocabulary marks', () => {
  it('default: a pale <a class="vocab-term"> carrying the canonical form', () => {
    const { container } = para(getDebateMarkdownComponents(RES), 'We discuss alignment today');
    const a = container.querySelector('a.vocab-term');
    expect(a).toHaveTextContent('alignment');
    expect(a).toHaveAttribute('data-vocab-canonical', 'goal alignment');
    expect(a).toHaveClass('vocab-confidence-high');
  });

  it('renderMark replaces the anchor and receives the mark with a unique key per match', () => {
    const seen: VocabMark[] = [];
    const renderMark = (m: VocabMark) => { seen.push(m); return <mark key={m.key} data-k={m.key}>{m.text}</mark>; };
    const { container } = para(getDebateMarkdownComponents(RES, undefined, undefined, renderMark), 'alignment and Alignment');
    expect(container.querySelector('a.vocab-term')).toBeNull();
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(2);
    expect(marks[1]).toHaveTextContent('Alignment');
    expect(seen[0]).toMatchObject({ text: 'alignment', colloquial: 'alignment', canonical: 'goal alignment', confidence: 'high' });
    expect(new Set(seen.map(m => m.key)).size).toBe(2);
  });

  it('renderMark also reaches words nested in other elements (a term inside <strong> is not left as the pale anchor), and gets the resolution colloquial form', () => {
    const seen: VocabMark[] = [];
    const renderMark = (m: VocabMark) => { seen.push(m); return <mark key={m.key}>{m.text}</mark>; };
    const { container } = para(getDebateMarkdownComponents(RES, undefined, undefined, renderMark), <>x <strong>Alignment matters</strong></>);
    expect(container.querySelector('a.vocab-term')).toBeNull();
    expect(container.querySelector('strong mark')).toHaveTextContent('Alignment');
    expect(seen[0].text).toBe('Alignment'); // the text as written
    expect(seen[0].colloquial).toBe('alignment'); // the resolution's form, not the written case
  });

  it('an element with a glossary-match class is skipped: its words get no vocabulary mark', () => {
    const { container } = para(
      getDebateMarkdownComponents(RES),
      <>x alignment <span className="glossary-match glossary-term">alignment</span> y <span className="other">alignment</span></>,
    );
    expect(container.querySelectorAll('a.vocab-term')).toHaveLength(2); // the bare one and the one in .other, not the glossary span
    expect(container.querySelector('.glossary-match a')).toBeNull();
  });

  it('without resolutions the static components are unchanged (no marks, renderMark unused)', () => {
    const { container } = para(getDebateMarkdownComponents(null, undefined, undefined, () => <mark>x</mark>), 'alignment');
    expect(container.querySelector('mark')).toBeNull();
  });
});
