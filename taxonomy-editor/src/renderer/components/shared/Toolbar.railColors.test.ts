// t/1483: left rail colours (PI via Design). jsdom has no cascade for stylesheets we do not load, so the rules are pinned in the CSS text.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve(__dirname, 'Toolbar.css'), 'utf8');
const rule = (sel: string) => new RegExp(String.raw`${sel.replace(/[.:()]/g, String.raw`\$&`)}\s*\{([^}]*)\}`).exec(css)?.[1] ?? '';

describe('left rail item colours (t/1483)', () => {
  it('inactive items use --text-secondary, not --text-muted', () => {
    expect(rule('.toolbar-nav')).toMatch(/color:\s*var\(--text-secondary\)/);
    expect(rule('.toolbar-nav')).not.toMatch(/color:s*var(--text-muted)/);
  });
  it('hover goes to --text-primary', () => {
    expect(rule('.toolbar-nav:hover')).toMatch(/color:\s*var\(--text-primary\)/);
  });
  it('the active item and keyboard focus take the theme accent', () => {
    expect(rule('.toolbar-nav-active')).toMatch(/color:\s*var\(--accent-text\)/);
    expect(rule('.toolbar-nav:focus-visible')).toMatch(/color:\s*var\(--accent-text\)/);
  });
  it('the bottom group (.toolbar-icon) is not restyled here', () => {
    expect(css).not.toMatch(/\.toolbar-icon\s*[{:,]/);
  });
});
