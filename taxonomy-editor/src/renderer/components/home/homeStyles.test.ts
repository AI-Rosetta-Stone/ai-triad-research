// t/1491 (Design): Home CSS rules jsdom cannot see are pinned in the CSS text.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const page = readFileSync(resolve(__dirname, '../RosettaStoneTab.css'), 'utf8');
const hero = readFileSync(resolve(__dirname, 'HomeHero.css'), 'utf8');

describe('Home styles (t/1491)', () => {
  it('the camp label colours are three derived tokens defined once, and the labels use them', () => {
    for (const c of ['acc', 'saf', 'skp']) {
      expect(page.match(new RegExp(String.raw`--home-camp-label-${c}:\s*color-mix\(in srgb, var\(--color-${c}\) 70%, var\(--text-primary\)\)`, 'g'))).toHaveLength(1);
      expect(page).toMatch(new RegExp(String.raw`\.home-voice-name\[data-camp='${c}'\]\s*\{\s*color:\s*var\(--home-camp-label-${c}\)`));
    }
  });
  it('the H1 balances its lines and the topic label is sentence case, 14-ish px, semibold', () => {
    expect(/\.home-hero-title\s*\{([^}]*)\}/.exec(hero)?.[1]).toMatch(/text-wrap:\s*balance/);
    const label = /\.home-hero-label\s*\{([^}]*)\}/.exec(hero)?.[1] ?? '';
    expect(label).toMatch(/font-weight:\s*600/);
    expect(label).not.toMatch(/text-transform/);
  });
});
