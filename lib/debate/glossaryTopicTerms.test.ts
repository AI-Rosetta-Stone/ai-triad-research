// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1720: an interactive debate whose topic coins its terms ("weight escrow", "capability passport", written by
 * the user) got zero glossary terms on prod: the prompt asked only for names the debaters coined. The fixture is a
 * short synthetic transcript on that topic (no real session data). The stubbed model answers like the prod model
 * did: it returns nothing unless the prompt tells it that names coined in the topic count.
 */
import { describe, it, expect, vi } from 'vitest';
import { runGlossaryPass } from './glossaryPass.js';
import { glossaryPrompt } from './prompts/glossary.js';
import type { TranscriptEntry } from './types.js';

const TOPIC = 'Should frontier labs be required to hold their model weights in a public-interest "weight escrow" and issue each deployed model a "capability passport" that regulators can revoke?';
const turn = (i: number, speaker: string, content: string): TranscriptEntry => ({
  id: `e${i}`, timestamp: '2026-12-09T00:00:00.000Z', type: 'statement', speaker: speaker as TranscriptEntry['speaker'], content, taxonomy_refs: [],
});
const TRANSCRIPT = [
  turn(0, 'safetyist', 'A weight escrow gives regulators a copy of the weights they can inspect without trusting the lab.'),
  turn(1, 'accelerationist', 'The weight escrow is a theft risk, and a capability passport that regulators can revoke chills releases.'),
  turn(2, 'skeptic', 'Nobody has shown that a capability passport, revocable or not, changes what a lab ships.'),
];

const PROPOSED = {
  terms: [
    { term: 'weight escrow', aliases: [], definition: 'A public-interest store where a lab deposits its model weights so regulators can inspect them.', source_turns: [0, 1], first_turn: 0 },
    { term: 'capability passport', aliases: [], definition: 'A per-model credential a lab issues for a deployed model, which regulators can revoke.', source_turns: [1, 2], first_turn: 1 },
  ],
};

/** The model that failed on prod: empty unless the prompt says that a name coined in the topic counts. */
const strictModel = () => vi.fn(async (prompt: string) => {
  const counts = prompt.includes('the user wrote it into the topic or question') && prompt.includes('It does not matter who coined it');
  return JSON.stringify(counts ? PROPOSED : { terms: [] });
});

const base = { debateId: 'eb257784', topic: TOPIC, transcript: TRANSCRIPT, model: 'm-1', now: () => '2026-12-09T12:00:00.000Z' };

describe('glossary pass on a debate whose topic coins its terms (t/1720)', () => {
  it('the prompt carries the topic phrases and says a name coined in the topic counts, whoever coined it', () => {
    const prompt = glossaryPrompt(TOPIC, '[turn 0] safetyist (statement): x', 0);
    expect(prompt).toContain('"weight escrow"');
    expect(prompt).toContain('"capability passport"');
    expect(prompt).toContain('the user wrote it into the topic or question');
    expect(prompt).toContain('It does not matter who coined it');
    expect(prompt).toContain('Only include names that appear in the transcript turns');
    expect(prompt).toContain('exist outside this debate'); // established terms stay excluded
  });

  it('yields at least one term for the weight escrow / capability passport fixture', async () => {
    const generate = strictModel();
    const info = vi.fn();
    const g = await runGlossaryPass({ ...base, generate, warn: vi.fn(), info });
    expect(g?.entries.map(e => e.term)).toEqual(['weight escrow', 'capability passport']);
    expect(generate.mock.calls[0][0]).toContain(TOPIC);
    expect(info).toHaveBeenCalledWith('glossary pass: 2 proposed, 2 kept');
  });

  it('reports the count line to info on a run that proposes nothing, and not when the pass fails or is skipped', async () => {
    const info = vi.fn();
    await runGlossaryPass({ ...base, generate: async () => JSON.stringify({ terms: [] }), warn: vi.fn(), info });
    expect(info.mock.calls.map(c => c[0])).toEqual(['glossary pass: 0 proposed, 0 kept']);
    info.mockClear();
    await runGlossaryPass({ ...base, generate: async () => 'not json', warn: vi.fn(), info });
    await runGlossaryPass({ ...base, transcript: [], generate: async () => '{}', warn: vi.fn(), info });
    expect(info).not.toHaveBeenCalled();
  });

  it('a topic-coined name the debaters never use is still dropped as ungrounded (the pass does not invent from the topic alone)', async () => {
    const warn = vi.fn();
    const stray = { terms: [{ term: 'compute commons', aliases: [], definition: 'A shared pool.', source_turns: [0], first_turn: 0 }] };
    const g = await runGlossaryPass({ ...base, topic: `${TOPIC} Also a "compute commons".`, generate: async () => JSON.stringify(stray), warn });
    expect(g).toBeUndefined();
    expect(String(warn.mock.calls[0][1])).toContain('compute commons');
  });
});
