// t/846 (spec §13.8): camp names coloured, whole words only; find marks unchanged.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { CampText, campRanges } from './campText';

const words = (t: string) => campRanges(t).map(r => `${t.slice(r.start, r.end)}:${r.cls}`);

describe('campRanges', () => {
  it('matches plurals, possessives and any case, keeping the casing', () => {
    expect(words("The Skeptic's case")).toEqual(["Skeptic's:pov-skp"]);
    expect(words('skeptics and Accelerationists')).toEqual(['skeptics:pov-skp', 'Accelerationists:pov-acc']);
    expect(words('the safetyists’ view')).toEqual(['safetyists’:pov-saf']);
    expect(words('SAFETYIST')).toEqual(['SAFETYIST:pov-saf']);
  });

  it('leaves a camp name inside a longer word plain', () => {
    expect(words('Skeptical readers and skepticism')).toEqual([]);
    expect(words('Accelerationistic')).toEqual([]);
    expect(words('preSkeptic')).toEqual([]);
  });

  it('finds two names in one sentence', () => {
    expect(words('Skeptic must accept what the Accelerationist must move on.')).toEqual(['Skeptic:pov-skp', 'Accelerationist:pov-acc']);
  });
});

describe('CampText', () => {
  it('wraps each camp name in its colour span and leaves the text unchanged', () => {
    const { container } = render(<p><CampText text="Skeptic must accept; Skeptical of the Safetyist." /></p>);
    expect(container.textContent).toBe('Skeptic must accept; Skeptical of the Safetyist.');
    const spans = [...container.querySelectorAll('.pov-name')].map(s => `${s.textContent}|${s.className}`);
    expect(spans).toEqual(['Skeptic|pov-name pov-skp', 'Safetyist|pov-name pov-saf']);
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
    expect(marks.map(m => m.querySelector('.pov-name.pov-skp')?.textContent)).toEqual(['skeptic', 'Skeptic']);
    // The possessive's tail is outside the match but still coloured.
    expect([...container.querySelectorAll('.pov-name')].map(s => s.textContent)).toEqual(['skeptic', 'Skeptic', "'s"]);
    expect(container.textContent).toBe("The skeptic and the Skeptic's reply");
  });

  it('keeps one mark when a match spans a camp name and plain text', () => {
    const { container } = render(<p><CampText text="the Safetyist view" find={{ query: 'tyist vi', offset: 0, current: -1 }} /></p>);
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('tyist vi');
    expect(marks[0].querySelector('.pov-saf')?.textContent).toBe('tyist');
  });
});
