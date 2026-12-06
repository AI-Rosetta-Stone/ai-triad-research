import { describe, it, expect } from 'vitest';
import { VIEW_MODE_HINTS } from './viewModeHints';

describe('VIEW_MODE_HINTS', () => {
  it('has a plain sentence for each of the three view modes', () => {
    expect(Object.keys(VIEW_MODE_HINTS).sort()).toEqual(['analysis', 'text', 'why']);
    for (const hint of Object.values(VIEW_MODE_HINTS)) expect(hint.length).toBeGreaterThan(20);
  });
});
