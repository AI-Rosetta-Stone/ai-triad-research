// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1923 (Quality pin 3, #6706): when the read-time cleaner throws, the view is still built, from the stored text, and the failure is recorded.
import { describe, it, expect, vi } from 'vitest';

vi.mock('./synthesisReaderText.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./synthesisReaderText.js')>()),
  sanitizeSynthesisReaderText: vi.fn(() => { throw new Error('hostile synthesis'); }),
}));
import { buildSynthesisView } from './synthesisView.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the synthesis view takes the topic's camps (condition 1)
describe('buildSynthesisView when the reader-text cleaner throws', () => {
  it('returns a view built from the stored text and records the WARN with the error', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    try {
      const stored = { areas_of_disagreement: [{ point: 'Compute or capability? C9 attacks C3.' }], preferences: [] };
      const v = buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: stored, debaters: ['safetyist', 'skeptic'] });
      expect(JSON.stringify(v.disputes)).toContain('C9 attacks C3.'); // the stored text, unchanged
      const warns = record.mock.calls.map(c => c[0]).filter(e => e.level === 'warn');
      expect(warns).toHaveLength(1);
      expect(warns[0].message).toMatch(/cleaner failed, the stored text is shown/);
      expect(warns[0].error.message).toContain('hostile synthesis');
    } finally { clearGlobalRecorder(); }
  });
  it('shows the stored text with no recorder installed too, and does not throw', () => {
    clearGlobalRecorder();
    expect(() => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, synthesis: { areas_of_disagreement: [{ point: 'Q?' }], preferences: [] }, debaters: ['safetyist'] })).not.toThrow();
  });
});
