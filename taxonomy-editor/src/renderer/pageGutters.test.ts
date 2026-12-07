// t/1448: phone-width page gutters. jsdom has no layout, so the rules are pinned in the CSS text.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (f: string) => readFileSync(resolve(__dirname, f), 'utf8');

describe('page gutters at phone width (t/1448)', () => {
  it('App.css sets both gutters to 8px at 480px and below, and only there', () => {
    const css = read('App.css');
    const m = /@media \(max-width: 480px\)\s*\{\s*:root\s*\{([^}]*)\}/.exec(css);
    expect(m?.[1]).toMatch(/--detail-gutter:\s*8px/);
    expect(m?.[1]).toMatch(/--scroll-gutter:\s*8px/);
    expect(css.match(/--detail-gutter:/g)).toHaveLength(1);
  });

  it('.detail-panel keeps 24px as the fallback, so nothing changes above 480px', () => {
    const rule = /\.detail-panel\s*\{([^}]*)\}/.exec(read('styles.css'))?.[1] ?? '';
    expect(rule).toMatch(/padding:\s*0 var\(--detail-gutter, 24px\) 24px/);
  });
});
