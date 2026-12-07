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

// t/1509: inside the shell the Home column is 326 px at a 390 viewport, so the strip must wrap, not overflow (jsdom has no layout:
// the rules are asserted as text; the 326 px measurement was taken in Chrome, 114 px tall, scrollWidth 326).
describe('home status strip at narrow widths (t/1509)', () => {
  const strip = readFileSync(resolve(__dirname, 'HomeStatusStrip.css'), 'utf8');
  const narrow = strip.slice(strip.indexOf('@media (max-width: 480px)'));
  it('wraps the right group and lets the button label shrink to "Sign in"', () => {
    expect(narrow).toMatch(/\.home-strip-right\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(narrow).toMatch(/\.home-strip-signin-long\s*\{\s*display:\s*none/);
    expect(narrow).toMatch(/\.home-strip-signin-short\s*\{\s*display:\s*inline/);
  });
  it('the sign-in button keeps its full name when the long label is display:none (t/1509, Design p/25#763)', () => {
    // jsdom has no CSS, so assert the markup: the button names itself, whichever span is shown.
    const tsx = readFileSync(resolve(__dirname, 'HomeStatusStrip.tsx'), 'utf8');
    expect(tsx).toMatch(/home-strip-signin-btn"[^>]*aria-label="Sign in to keep your work"/);
  });
  it('keeps the strip and its right group shrinkable', () => {
    expect(strip).toMatch(/\.home-strip\s*\{\s*min-width:\s*0/);
    expect(narrow).toMatch(/\.home-strip-right\s*\{[^}]*min-width:\s*0/);
  });
});
