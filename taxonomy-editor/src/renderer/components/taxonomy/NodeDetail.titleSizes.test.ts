// t/1486: Taxonomy node page title and aphorism sizes (PI via Design). jsdom has no layout, so the rules are pinned in the CSS text.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, 'NodeDetail.css'), 'utf8');

describe('node page title and aphorism sizes (t/1486)', () => {
  it('the node page title is --text-lg, scoped away from the Situation page', () => {
    expect(css).toMatch(/\.node-detail-tabbed:not\(\.sit-detail\) \.nd-header-label\s*\{[^}]*font-size:\s*var\(--text-lg\)/);
  });
  it('the shared .nd-header-label keeps --text-xl for the other pages that reuse it', () => {
    expect(/\.nd-header-label\s*\{([^}]*)\}/.exec(css)?.[1]).toMatch(/font-size:\s*var\(--text-xl\)/);
  });
  it('the aphorism is --text-prose, italic and secondary', () => {
    const rule = /\.nd-aphorism\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/font-size:\s*var\(--text-prose\)/);
    expect(rule).toMatch(/font-style:\s*italic/);
    expect(rule).toMatch(/color:\s*var\(--text-secondary\)/);
  });
});
