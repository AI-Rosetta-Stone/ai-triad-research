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
import { quotedTopicPhrases, emptyRetryHint } from './glossaryTopicRetry.js';
import { glossaryPrompt } from './prompts/glossary.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';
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

const base = { debateId: 'eb257784', topic: TOPIC, otherTopic: false, transcript: TRANSCRIPT, model: 'm-1', now: () => '2026-12-09T12:00:00.000Z' };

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
    await runGlossaryPass({ ...base, topic: 'Is it good?', generate: async () => JSON.stringify({ terms: [] }), warn: vi.fn(), info }); // no quoted phrase: one ask, no retry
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

  it('the v3 prompt has no easy empty exit: an empty list only after reading the topic and the turns', () => {
    const prompt = glossaryPrompt(TOPIC, '[turn 0] safetyist (statement): x', 0);
    expect(prompt).not.toContain('If the debate coined none');
    expect(prompt).toContain('return an empty list only if neither the topic nor the debaters coined any name');
  });
});

describe('one more ask when the reply is empty but the topic quotes phrases the debate uses (t/1720)', () => {
  /** The model that gave an empty list once and 5 terms the next time on the same prompt: empty here until the prompt names the phrases. */
  const flaky = () => vi.fn(async (prompt: string) => JSON.stringify(prompt.includes('Check again before you answer') ? PROPOSED : { terms: [] }));

  it('asks a second time with the quoted phrases named, returns the terms of the second reply, with a WARN and the count line', async () => {
    const generate = flaky();
    const warn = vi.fn();
    const info = vi.fn();
    const g = await runGlossaryPass({ ...base, generate, warn, info });
    expect(g?.entries.map(e => e.term)).toEqual(['weight escrow', 'capability passport']);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].startsWith(generate.mock.calls[0][0])).toBe(true); // the same prompt, with the hint appended
    expect(generate.mock.calls[1][0]).toContain('"weight escrow", "capability passport"');
    expect(warn).toHaveBeenCalledWith('Glossary pass', expect.stringContaining('empty list'), expect.stringContaining('weight escrow, capability passport'));
    expect(info).toHaveBeenCalledWith('glossary pass: 2 proposed, 2 kept (asked again with the quoted topic phrases)');
  });

  it('never asks more than twice, even when the second reply is empty too', async () => {
    const generate = vi.fn(async () => JSON.stringify({ terms: [] }));
    const info = vi.fn();
    expect(await runGlossaryPass({ ...base, generate, warn: vi.fn(), info })).toBeUndefined();
    expect(generate).toHaveBeenCalledTimes(2);
    expect(info).toHaveBeenCalledWith('glossary pass: 0 proposed, 0 kept (asked again with the quoted topic phrases)');
  });

  it('makes no second ask when the first reply has terms, when the topic quotes nothing, or when no quoted phrase is used in a turn', async () => {
    const ok = vi.fn(async () => JSON.stringify(PROPOSED));
    await runGlossaryPass({ ...base, generate: ok, warn: vi.fn() });
    expect(ok).toHaveBeenCalledTimes(1);
    const none = vi.fn(async () => JSON.stringify({ terms: [] }));
    await runGlossaryPass({ ...base, topic: 'Is it good?', generate: none, warn: vi.fn() });
    await runGlossaryPass({ ...base, topic: 'About a "compute commons" and a "nuclear winter"', generate: none, warn: vi.fn() });
    expect(none).toHaveBeenCalledTimes(2); // one per run
  });

  it('records the model that served the retry; when the retry names none, the first reply\'s model', async () => {
    const replies = (second: { text: string; model?: string }) => vi.fn()
      .mockResolvedValueOnce({ text: JSON.stringify({ terms: [] }), model: 'm-first' })
      .mockResolvedValueOnce(second);
    const withModel = await runGlossaryPass({ ...base, generate: replies({ text: JSON.stringify(PROPOSED), model: 'm-second' }), warn: vi.fn() });
    expect(withModel?.entries.map(e => e.model)).toEqual(['m-second', 'm-second']);
    const withoutModel = await runGlossaryPass({ ...base, generate: replies({ text: JSON.stringify(PROPOSED) }), warn: vi.fn() });
    expect(withoutModel?.entries.map(e => e.model)).toEqual(['m-first', 'm-first']);
    const neither = await runGlossaryPass({ ...base, generate: vi.fn().mockResolvedValueOnce(JSON.stringify({ terms: [] })).mockResolvedValueOnce(JSON.stringify(PROPOSED)), warn: vi.fn() });
    expect(neither?.entries.map(e => e.model)).toEqual(['m-1', 'm-1']); // the configured model
  });

  it('puts retried in the recorder data: true after a retry, false without one', async () => {
    const events: Array<Record<string, unknown>> = [];
    setGlobalRecorder({ record: (e: Record<string, unknown>) => { if (e.level === 'info') events.push(e); } } as never);
    try {
      await runGlossaryPass({ ...base, generate: flaky(), warn: vi.fn() });
      await runGlossaryPass({ ...base, generate: async () => JSON.stringify(PROPOSED), warn: vi.fn() });
    } finally { clearGlobalRecorder(); }
    expect(events.map(e => e.data)).toEqual([{ proposed: 2, kept: 2, retried: true }, { proposed: 2, kept: 2, retried: false }]);
  });

  it('a failure of the second call is the pass failing, as for the first: a WARN and no glossary', async () => {
    const generate = vi.fn().mockResolvedValueOnce(JSON.stringify({ terms: [] })).mockRejectedValueOnce(new Error('429'));
    const warn = vi.fn();
    expect(await runGlossaryPass({ ...base, generate, warn })).toBeUndefined();
    expect(warn).toHaveBeenLastCalledWith('Glossary pass', expect.any(Error), expect.stringContaining('Non-critical'));
  });
});

describe('quotedTopicPhrases and emptyRetryHint', () => {
  const turns = ['The Weight  Escrow is a risk.', 'A capability passport helps.'];
  it('finds straight and curly quoted phrases that a turn uses (case and spacing ignored), in topic order, once each', () => {
    const topic = 'A "weight escrow" and a “capability passport” and "Weight Escrow" again and "unused phrase"';
    expect(quotedTopicPhrases(topic, turns)).toEqual(['weight escrow', 'capability passport']);
  });
  it('accepts the length edges (3 and 80 characters), trims the quoted text, and refuses 2 and 81', () => {
    const p80 = 'y'.repeat(80);
    expect(quotedTopicPhrases('"AIs" and "' + p80 + '"', ['the AIs said ' + p80])).toEqual(['AIs', p80]);
    expect(quotedTopicPhrases('" Foo "', ['foo'])).toEqual(['Foo']);
    expect(quotedTopicPhrases('"ab"', ['ab'])).toEqual([]);
    expect(quotedTopicPhrases('"' + 'y'.repeat(81) + '"', ['y'.repeat(81)])).toEqual([]);
  });
  it('skips phrases that are too short or too long, and returns at most 8', () => {
    expect(quotedTopicPhrases(`"ab" and "${'x'.repeat(81)}"`, [`ab ${'x'.repeat(81)}`])).toEqual([]);
    const many = Array.from({ length: 12 }, (_, i) => `"phrase ${i}"`).join(' ');
    expect(quotedTopicPhrases(many, Array.from({ length: 12 }, (_, i) => `phrase ${i}`))).toHaveLength(8);
  });
  it('a topic without quotes gives none', () => {
    expect(quotedTopicPhrases('Is it good?', turns)).toEqual([]);
  });
  it('the hint names each phrase, in singular or plural wording, and keeps the empty exit conditional', () => {
    expect(emptyRetryHint(['a b'])).toContain('this phrase');
    expect(emptyRetryHint(['a b'])).toContain('"a b"');
    expect(emptyRetryHint(['a b', 'c d'])).toContain('these phrases');
    expect(emptyRetryHint(['a b'])).toContain('Return an empty list only if none of them does');
  });
});
