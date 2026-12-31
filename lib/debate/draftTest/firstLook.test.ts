// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { POVER_INFO } from '../poverInfo.js';
import { draftFirstLook, firstLookMaxTokens, type FirstLookDeps } from './firstLook.js';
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
    taxonomy: true,
    grounding: async camp => `nodes of ${camp}`,
    signal,
  };
  return { deps, prompts };
}

describe('draftFirstLook', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  it('without taxonomy ideas selects no node, and records that none was given (t/3834)', async () => {
    const { deps, prompts } = setup(() => reply('none', 'none', 'none'));
    const grounding = vi.fn(deps.grounding);
    Object.assign(deps, { taxonomy: false, grounding });
    const result = await draftFirstLook(test_(), deps);
    expect(grounding).not.toHaveBeenCalled();
    expect(prompts[0]).not.toContain('=== TAXONOMY CONTEXT ===');
    expect(result.test.first_look_ideas).toBe(false);
  });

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

  it('asks again when a part is missing, keeps the answers given, and never counts a missing one as none', async () => {
    const { deps, prompts } = setup(camp => (camp === 'skeptic' ? reply('none') : reply('none', 'none', 'none')));
    const result = await draftFirstLook(test_(), deps);
    expect(prompts).toHaveLength(4);
    expect(result.missing).toEqual({ skeptic: ['P2', 'P3'] });
    expect(result.unanswered).toEqual([]);
    expect(result.test.parts[0].sort).toEqual({ accelerationist: 'none', safetyist: 'none', skeptic: 'none' });
    expect(result.test.parts[1].sort).toEqual({ accelerationist: 'none', safetyist: 'none' });
  });

  it('counts an objection with no need as no answer, and asks again', async () => {
    const bare = JSON.stringify({ parts: [{ part: 1, answer: 'objection', need: '' }, { part: 2, answer: 'none' }, { part: 3, answer: 'none' }], taxonomy_ids: [] });
    const { deps, prompts } = setup(camp => (camp === 'skeptic' ? bare : reply('none', 'none', 'none')));
    const result = await draftFirstLook(test_(), deps);
    expect(prompts).toHaveLength(4);
    expect(result.missing).toEqual({ skeptic: ['P1'] });
    expect(result.test.parts[0].sort).toEqual({ accelerationist: 'none', safetyist: 'none' });
  });

  it('leaves a viewpoint with no usable reply out of every part', async () => {
    const { deps } = setup(camp => (camp === 'skeptic' ? 'no' : reply('none', 'none', 'none')));
    const result = await draftFirstLook(test_(), deps);
    expect(result.unanswered).toEqual(['skeptic']);
    expect(result.test.parts[0].sort).toEqual({ accelerationist: 'none', safetyist: 'none' });
  });

  it('numbers every part of a long draft, and reports the ones left without an answer', async () => {
    const long = splitDraft(Array.from({ length: 60 }, (_, i) => `Rule ${i + 1} applies to everyone.`).join('\n\n'));
    expect(long).toHaveLength(60);
    const { deps, prompts } = setup(() => reply(...Array.from({ length: 59 }, () => 'none')));
    const result = await draftFirstLook({ parts: long, agenda: long.map(p => p.id) }, deps);
    for (const n of [1, 9, 33, 60]) expect(prompts[0]).toContain(`PART ${n}\nRule ${n} applies`);
    expect(result.missing.safetyist).toEqual(['P60']);
    expect(result.test.parts[59].sort).toBeUndefined();
  });

  it('asks for a reply long enough for the number of parts', async () => {
    expect(firstLookMaxTokens(60)).toBe(16_384);
    expect(firstLookMaxTokens(150)).toBe(23_500);
    const long = splitDraft(Array.from({ length: 150 }, (_, i) => `Rule ${i + 1} applies to everyone.`).join('\n\n'));
    const asked: (number | undefined)[] = [];
    const { deps } = setup(() => reply(...Array.from({ length: 150 }, () => 'none')));
    const ask = deps.ask;
    deps.ask = (prompt, camp, maxTokens) => { asked.push(maxTokens); return ask(prompt, camp); };
    await draftFirstLook({ parts: long, agenda: long.map(p => p.id) }, deps);
    expect(asked).toEqual([23_500, 23_500, 23_500]);
  });

  it("reads a part named as the prompt heads it, or with a full stop", async () => {
    const named = JSON.stringify({ parts: ['PART 1', '2.', 'p3'].map(part => ({ part, answer: 'none' })), taxonomy_ids: [] });
    const { deps, prompts } = setup(() => named);
    const result = await draftFirstLook(test_(), deps);
    expect(prompts).toHaveLength(3);
    expect(result.missing).toEqual({});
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
