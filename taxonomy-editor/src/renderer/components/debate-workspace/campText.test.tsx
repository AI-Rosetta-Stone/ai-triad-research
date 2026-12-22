// t/846 (spec §13.8): camp names coloured, whole words only; find marks unchanged.

import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic as render } from '../../topic/testing';
import { CampText, campRanges } from './campText';

const AI_CAMPS = BUILTIN_AI_CONTEXT.camps;
const words = (t: string) => campRanges(t, AI_CAMPS).map(r => `${t.slice(r.start, r.end)}:${r.prefix}`);
const colour = (el: Element | null) => (el as HTMLElement | null)?.style.getPropertyValue('--camp-name');

describe('campRanges', () => {
  it('matches plurals, possessives and any case, keeping the casing', () => {
    expect(words("The Skeptic's case")).toEqual(["Skeptic's:skp"]);
    expect(words('skeptics and Accelerationists')).toEqual(['skeptics:skp', 'Accelerationists:acc']);
    expect(words('the safetyists’ view')).toEqual(['safetyists’:saf']);
    expect(words('SAFETYIST')).toEqual(['SAFETYIST:saf']);
  });

  it('leaves a camp name inside a longer word plain', () => {
    expect(words('Skeptical readers and skepticism')).toEqual([]);
    expect(words('Accelerationistic')).toEqual([]);
    expect(words('preSkeptic')).toEqual([]);
  });

  it('finds two names in one sentence', () => {
    expect(words('Skeptic must accept what the Accelerationist must move on.')).toEqual(['Skeptic:skp', 'Accelerationist:acc']);
  });
});

describe('CampText', () => {
  it('wraps each camp name in its colour span and leaves the text unchanged', () => {
    const { container } = render(<p><CampText text="Skeptic must accept; Skeptical of the Safetyist." /></p>);
    expect(container.textContent).toBe('Skeptic must accept; Skeptical of the Safetyist.');
    const spans = [...container.querySelectorAll('.pov-name')].map(s => `${s.textContent}|${colour(s)}`);
    expect(spans).toEqual(['Skeptic|var(--color-skp)', 'Safetyist|var(--color-saf)']);
  });

  it('renders text without camp names as a bare string', () => {
    const { container } = render(<p><CampText text="No camps here." /></p>);
    expect(container.querySelector('p')!.innerHTML).toBe('No camps here.');
  });

  it('marks find matches with the same indexes as before, the camp colour inside the mark', () => {
    const { container } = render(<p><CampText text="The skeptic and the Skeptic's reply" find={{ query: 'skeptic', offset: 4, current: 5 }} /></p>);
    const marks = [...container.querySelectorAll('mark')];
    expect(marks.map(m => m.getAttribute('data-find-index'))).toEqual(['4', '5']);
    expect(marks[1].className).toBe('debate-find-match debate-find-match-current');
    expect(marks.map(m => m.querySelector('.pov-name')?.textContent)).toEqual(['skeptic', 'Skeptic']);
    // The possessive's tail is outside the match but still coloured.
    expect([...container.querySelectorAll('.pov-name')].map(s => s.textContent)).toEqual(['skeptic', 'Skeptic', "'s"]);
    expect(container.textContent).toBe("The skeptic and the Skeptic's reply");
  });

  it('keeps one mark when a match spans a camp name and plain text', () => {
    const { container } = render(<p><CampText text="the Safetyist view" find={{ query: 'tyist vi', offset: 0, current: -1 }} /></p>);
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('tyist vi');
    expect(marks[0].querySelector('.pov-name')?.textContent).toBe('tyist');
  });
});

describe('a topic with other camps (t/2838)', () => {
  it('colours the camp names of that topic with its tokens and leaves the AI names plain', () => {
    const form = toPublicTopic(BUILTIN_AI_CONTEXT);
    const camps = form.camps.slice(0, 2).map((c, i) => ({ ...c, key: i === 0 ? 'utilities' : 'regulators', prefix: i === 0 ? 'utl' : 'reg', label: i === 0 ? 'Utilities' : 'Regulators' }));
    const topic = createPageTopicContext('energy-policy', { ...form, camps });
    const { container } = render(<p><CampText text="Utilities and the Regulators' view; a Skeptic." /></p>, topic);
    const spans = [...container.querySelectorAll('.pov-name')];
    expect(spans.map(s => s.textContent)).toEqual(['Utilities', 'Regulators']);
    expect(spans.map(colour)).toEqual(['var(--color-utl)', 'var(--color-reg)']);
  });
});
