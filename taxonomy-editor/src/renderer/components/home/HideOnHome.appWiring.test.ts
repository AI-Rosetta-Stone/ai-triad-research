// t/1491 (Quality's survivor): rendering App is too heavy for a unit test, so the wiring is pinned in App.tsx's source: the three
// notices Home replaces are wrapped in <HideOnHome>, and UpdatePrompt is NOT (it renders as the chip in Home's strip).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');

describe('App wraps the Home-suppressed notices in HideOnHome (t/1491)', () => {
  it.each(['AnonymousBanner', 'FreeTierDisclosure', 'WhatsNewToast'])('%s is inside HideOnHome', (name) => {
    expect(app).toMatch(new RegExp(`<HideOnHome><${name}[ />]`));
  });

  it('exactly those three are wrapped', () => {
    expect(app.match(/<HideOnHome>/g)).toHaveLength(3);
  });

  it('UpdatePrompt is not wrapped, so its chip still renders on Home', () => {
    expect(app).toMatch(/<UpdatePrompt \/>/);
    expect(app).not.toMatch(/<HideOnHome>[^\n]*UpdatePrompt/);
  });
});
