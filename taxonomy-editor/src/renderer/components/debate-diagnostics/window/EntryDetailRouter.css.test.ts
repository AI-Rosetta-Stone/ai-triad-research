// t/1849: the entry tab strip wraps below 640px (Design, p/86#33); jsdom has no layout, so pin the stylesheet contract.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(join(__dirname, 'EntryDetailRouter.css'), 'utf-8');

describe('EntryDetailRouter.css tab strip', () => {
  it('wraps only below 640px and never scrolls horizontally', () => {
    const phone = css.match(/@media \(max-width: 639px\) \{\s*\.edr-tab-bar \{([^}]*)\}/);
    expect(phone?.[1]).toMatch(/flex-wrap:\s*wrap/);
    const base = css.match(/\.edr-tab-bar \{([^}]*)\}/)![1];
    expect(base).not.toMatch(/flex-wrap|overflow/);
    expect(css).not.toMatch(/\.edr-tab-bar[^{]*\{[^}]*overflow-x/);
  });
  it('gives coarse-pointer tabs a 44px target on phones', () => {
    expect(css).toMatch(/\(pointer: coarse\)\s*\{\s*\.edr-tab-bar > button \{\s*min-height:\s*44px/);
  });
});
