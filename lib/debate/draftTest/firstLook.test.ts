// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POVER_INFO } from '../poverInfo.js';
import { draftFirstLook, type FirstLookDeps } from './firstLook.js';
import { splitDraft } from './parts.js';
import type { DraftTest } from './types.js';

const parts = splitDraft('A refusal can be appealed.\n\nThe appeal is free.\n\nThe agency publishes a report.');
const test_ = (): DraftTest => ({ parts: parts.map(p => ({ ...p })), agenda: ['P1', 'P2', 'P3'] });

const reply = (...answers: string[]): string =>
  JSON.stringify({ parts: answers.map((answer, i) => ({ part: i + 1, answer, need: answer === 'none' ? '' : `Need ${i + 1}.` })), taxonomy_ids: [] });

function setup(answer: (camp: string) => string, signal?: AbortSignal): { deps: FirstLookDeps; prompts: string[] } {
  const prompts: string[] = [];
  const deps: FirstLookDeps = {
    camps: (['accelerationist', 'safetyist', 'skeptic'] as const).map(id => ({ id, viewpoint: `You argue as ${id}.`, soul: POVER_INFO[id] })),
    ask: async (prompt, camp) => { prompts.push(prompt); return answer(camp); },
    grounding: async camp => `nodes of ${camp}`,
    signal,
  };
  return { deps, prompts };
}

describe('draftFirstLook', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('asks each viewpoint once about every part, and saves the answers and needs', async () => {
    const { deps, prompts } = setup(camp => (camp === 'safetyist' ? reply('none', 'condition', 'objection') : reply('none', 'none', 'objection')));
    const result = await draftFirstLook(test_(), deps);
    expect(prompts).toHaveLength(3);
    expect(prompts[0]).toContain('PART 3\nThe agency publishes a report.');
    expect(result.unanswered).toEqual([]);
    expect(result.test.parts[1].sort).toEqual({ accelerationist: 'none', safetyist: 'condition', skeptic: 'none' });
    expect(result.test.parts[1].sort_needs).toEqual({ safetyist: 'Need 2.' });
    expect(result.test.agenda).toEqual(['P3', 'P2', 'P1']);
  });

  it('asks again when a part is missing, and never counts a failed viewpoint as none', async () => {
    const { deps, prompts } = setup(camp => (camp === 'skeptic' ? reply('none') : reply('none', 'none', 'none')));
    const result = await draftFirstLook(test_(), deps);
    expect(prompts).toHaveLength(4);
    expect(result.unanswered).toEqual(['skeptic']);
    expect(result.test.parts[0].sort).toEqual({ accelerationist: 'none', safetyist: 'none' });
  });

  it('keeps a part the author took off the agenda off it', async () => {
    const { deps } = setup(() => reply('none', 'objection', 'none'));
    expect((await draftFirstLook({ ...test_(), agenda: ['P1', 'P2'] }, deps)).test.agenda).toEqual(['P2', 'P1']);
  });

  it('changes nothing when no viewpoint answers or the run is stopped', async () => {
    const before = test_();
    const down = setup(() => { throw new Error('ZZ quotes the draft'); });
    expect((await draftFirstLook(before, down.deps)).test).toBe(before);
    expect(vi.mocked(console.warn).mock.calls.join(' ')).not.toContain('ZZ');

    const control = new AbortController();
    const stopped = setup(() => { control.abort(); return reply('none', 'none', 'none'); }, control.signal);
    expect((await draftFirstLook(before, stopped.deps)).test).toBe(before);
    expect(stopped.prompts).toHaveLength(1);
  });
});
