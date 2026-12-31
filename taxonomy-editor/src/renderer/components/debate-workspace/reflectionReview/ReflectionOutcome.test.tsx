// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// @vitest-environment jsdom

// t/3634: a debater with no edits says why, and the panel names the model.

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../hooks/useTaxonomyStore/slices/settingsSlice', async original => ({
  ...(await original<Record<string, unknown>>()), MODELS_BY_BACKEND: { gemini: [{ value: 'g-lite', label: 'Gemini Flash-Lite' }], claude: [{ value: 'sonnet', label: 'Claude Sonnet' }] },
}));

const draft = vi.hoisted(() => ({ use: undefined as string | undefined, refused: [] as string[] }));
vi.mock('../../../bridge/draftConfinement', async original => ({
  ...(await original<Record<string, unknown>>()),
  isDraftDebate: (d: { use?: string } | null) => d?.use === 'test_draft',
  draftMayCall: (m: string) => !draft.refused.includes(m),
  isDraftConfined: () => false,
}));
vi.mock('../../../hooks/useDebateStore', () => ({
  useDebateStore: (pick: (s: unknown) => unknown) => pick({ activeDebate: { use: draft.use }, debateGenerating: null }),
}));

import type { ReflectionResult } from '../../../hooks/useDebateStore';
import { NoEditsNote, ReflectionModelNote } from './ReflectionOutcome';

const result = (over: Partial<ReflectionResult> = {}): ReflectionResult => ({ pover: 'acc', label: 'Acc', reflection_summary: '', edits: [], ...over });
const note = (over: Partial<ReflectionResult>) => { cleanup(); return render(<NoEditsNote result={result(over)} />).container.textContent; };

afterEach(cleanup);

describe('NoEditsNote', () => {
  it('says which of the two happened', () => {
    expect(note({ suggested_count: 0, matched_current_count: 0 })).toBe('The model suggested no edits.');
    expect(note({ suggested_count: 1, matched_current_count: 1 })).toBe('1 suggested edit was left out because it matched the current text.');
    expect(note({ suggested_count: 3, matched_current_count: 3 })).toBe('3 suggested edits were left out because they matched the current text.');
  });

  it('beside new-item cards, speaks only of existing ideas', () => {
    const cards = { new_item_proposals: [{} as NonNullable<ReflectionResult['new_item_proposals']>[number]] };
    expect(note({ ...cards, suggested_count: 1, matched_current_count: 0 })).toBe('The model suggested no changes to existing ideas.');
    expect(note(cards)).toBe('');
  });

  it('claims neither when nothing was counted', () => {
    expect(note({})).toBe('No taxonomy edits proposed.');
    expect(note({ suggested_count: 1, matched_current_count: 0 })).toBe('No taxonomy edits proposed.');
    expect(note({ edits: [{} as ReflectionResult['edits'][number]] })).toBe('');
  });
});

describe('ReflectionModelNote', () => {
  it('names the model once, and shows nothing for older results', () => {
    render(<ReflectionModelNote reflections={[result({ model: 'g-lite' }), result({ model: 'g-lite' })]} />);
    expect(screen.getByText('Reflections written by Gemini Flash-Lite.')).toBeInTheDocument();
    cleanup();
    render(<ReflectionModelNote reflections={[result()]} />);
    expect(screen.queryByText(/Reflections written by/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Write with another model…' })).toBeInTheDocument();
  });
});

describe('the fallback line (t/3634 part 2)', () => {
  const fell = result({ model: 'g-lite', unavailable_model: 'sonnet' });
  const line = (reflections: ReflectionResult[]) => { cleanup(); render(<ReflectionModelNote reflections={reflections} />); return screen.queryByRole('status')?.textContent; };

  it('says which model couldn\'t run, naming debaters only when some got it', () => {
    expect(line([fell, { ...fell, pover: 'saf', label: 'Saf' }])).toBe("Claude Sonnet couldn't run, so the debate's own model was used.");
    expect(line([result({ model: 'sonnet' }), { ...fell, pover: 'saf', label: 'Saf' }])).toBe("Claude Sonnet couldn't run for Saf, so the debate's own model was used.");
    expect(line([result({ model: 'sonnet' })])).toBeUndefined();
  });

  it('on a draft, gives the draft rule as the reason only when that model is another company\'s (t/3938)', () => {
    draft.use = 'test_draft'; draft.refused = ['sonnet'];
    expect(line([fell])).toBe("Claude Sonnet wasn't used: a debate on your own draft stays with the AI company you chose. The debate's own model was used.");
    draft.refused = [];
    expect(line([fell])).toBe("Claude Sonnet couldn't run, so the debate's own model was used.");
    draft.use = undefined;
  });
});

describe('a cut-off answer (t/3659)', () => {
  it('says so, with or without edits read from it', () => {
    expect(note({ cut_off: true })).toBe("The model's answer was cut off before it finished, so no suggested edits could be read.");
    const some = "The model's answer was cut off before it finished, so some suggestions may be missing.";
    expect(note({ cut_off: true, edits: [{} as ReflectionResult['edits'][number]] })).toBe(some);
    expect(note({ cut_off: true, new_item_proposals: [{} as NonNullable<ReflectionResult['new_item_proposals']>[number]] })).toBe(some);
  });
});
