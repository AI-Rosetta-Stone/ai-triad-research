// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2292 (t/2252): the desktop trigger of the round-titles pass. The real lib pass (runRoundTitles, roundTitlesInput) runs with a fake model call; the stored
// debate is an in-memory fake; the usage resolution is injected. Only the registration test touches the real module wiring.

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js')); // t/995: handler-logic test; the real guard is tested centrally
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ handlers: new Map<string, (...a: unknown[]) => unknown>() }));
vi.mock('electron', () => ({ ipcMain: { handle: (ch: string, fn: (...a: unknown[]) => unknown) => { h.handlers.set(ch, fn); } } }));
vi.mock('../debateIO.js', () => ({ loadDebateSession: async () => null, saveServerOwnedFields: async () => false }));
vi.mock('../roundTitlesUsage.js', () => ({
  resolveRoundTitlesUsage: () => ({ model: undefined, pricing: undefined, maxTokens: 0 }), generateViaRoundTitlesUsage: async () => ({ text: '' }),
}));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));

import { registerDebateRoundTitlesHandler, runDebateRoundTitles, type RoundTitlesDeps } from '../ipc/debateRoundTitlesHandler.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';   // t/2778: the topic the handlers are registered with
const ID = 'd-1';
const TRANSCRIPT = [
  { id: 'o1', type: 'opening', speaker: 'A', content: 'Opening.' },
  { id: 's1', type: 'statement', speaker: 'A', content: 'Licensing slows labs.' },
  { id: 's2', type: 'statement', speaker: 'B', content: 'A licence is the only early lever.' },
  { id: 's3', type: 'statement', speaker: 'A', content: 'Test models, not labs.' },
  { id: 'c1', type: 'concluding', speaker: 'mod', content: 'Done.' },
];
const REPLY = JSON.stringify({ titles: [{ round: 1, title: 'Early lever or lost lead' }, { round: 2, title: 'Testing models, not labs' }] });
const PRICE = { inputPer1M: 0.3, outputPer1M: 2.5 };

let stored: Record<string, unknown> | null;
let saves: unknown[];
let prompts: string[];
let warns: string[];
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const due = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: ID, topic: { final: 'Licensing frontier models' }, transcript: TRANSCRIPT, ...extra });
const deps = (over: Partial<RoundTitlesDeps> = {}): RoundTitlesDeps => ({
  load: async () => (stored === null ? Promise.reject(new Error(`Debate session not found: ${ID}`)) : clone(stored)),
  // mirrors debateIO.saveServerOwnedFields: only the given fields, only when none of them is stored yet
  writeFields: async (_id, fields) => {
    if (!stored || Object.keys(fields).some(f => stored![f] !== undefined)) return false;
    saves.push(fields); stored = { ...stored, ...clone(fields) }; return true;
  },
  usage: () => ({ model: 'gemini-3.5-flash-lite', pricing: PRICE, maxTokens: 2048 }),
  generate: async (prompt) => { prompts.push(prompt); return { text: REPLY, model: 'gemini-3.5-flash-lite' }; },
  warn: (op, err) => { warns.push(`${op}: ${String(err)}`); },
  now: () => new Date('2026-12-16T01:00:00Z'),
  ...over,
});
beforeEach(() => { stored = due(); saves = []; prompts = []; warns = []; });

describe('runDebateRoundTitles', () => {
  it('writes round_titles and round_titles_attempt into the stored debate and answers them', async () => {
    const answer = await runDebateRoundTitles(ID, deps());
    expect(prompts).toHaveLength(1);
    expect(saves).toHaveLength(1);
    expect(stored?.round_titles).toMatchObject({ model: 'gemini-3.5-flash-lite', items: [{ entry_id: 's1', round: 1, title: 'Early lever or lost lead' }, { entry_id: 's3', round: 2 }] });
    expect(stored?.round_titles_attempt).toMatchObject({ outcome: 'stored' });
    expect(answer).toEqual({ round_titles: stored?.round_titles, round_titles_attempt: stored?.round_titles_attempt });
    expect(stored?.transcript).toEqual(TRANSCRIPT); // the rest of the debate is untouched
  });

  it('does nothing without a concluding entry', async () => {
    stored = due({ transcript: TRANSCRIPT.filter(e => e.type !== 'concluding') });
    expect(await runDebateRoundTitles(ID, deps())).toBeNull();
    expect(prompts).toEqual([]); expect(saves).toEqual([]);
  });

  it.each([['round_titles', { items: [] }], ['round_titles_attempt', { at: 'x', outcome: 'failed' }]])('does nothing when %s is already recorded (once only)', async (k, v) => {
    stored = due({ [k]: v });
    expect(await runDebateRoundTitles(ID, deps())).toBeNull();
    expect(prompts).toEqual([]); expect(saves).toEqual([]);
  });

  it('a second call after the first run does not call the model again', async () => {
    await runDebateRoundTitles(ID, deps());
    expect(await runDebateRoundTitles(ID, deps())).toBeNull();
    expect(prompts).toHaveLength(1); expect(saves).toHaveLength(1);
  });

  it('two concurrent calls run one pass', async () => {
    const [a, b] = await Promise.all([runDebateRoundTitles(ID, deps()), runDebateRoundTitles(ID, deps())]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(prompts).toHaveLength(1); expect(saves).toHaveLength(1);
  });

  it('an unresolved usage records disabled, calls no model, and writes only the attempt', async () => {
    const answer = await runDebateRoundTitles(ID, deps({ usage: () => ({ model: undefined, pricing: undefined, maxTokens: 0 }) }));
    expect(prompts).toEqual([]);
    expect(answer?.round_titles).toBeUndefined();
    expect(stored?.round_titles).toBeUndefined();
    expect(stored?.round_titles_attempt).toMatchObject({ outcome: 'disabled' });
    expect(warns.length).toBeGreaterThan(0);
  });

  it('missing prices record skipped without a call', async () => {
    await runDebateRoundTitles(ID, deps({ usage: () => ({ model: 'gemini-3.5-flash-lite', pricing: undefined, maxTokens: 2048 }) }));
    expect(prompts).toEqual([]);
    expect(stored?.round_titles_attempt).toMatchObject({ outcome: 'skipped' });
  });

  it('a throwing model is a failed attempt, not a rejection, and the debate keeps everything else', async () => {
    const before = clone(stored);
    const answer = await runDebateRoundTitles(ID, deps({ generate: async () => { throw new Error('quota'); } }));
    expect(answer?.round_titles).toBeUndefined();
    expect(stored).toEqual({ ...before, round_titles_attempt: expect.objectContaining({ outcome: 'failed' }) });
  });

  it('writes ONLY its two fields (writeFields gets nothing else)', async () => {
    await runDebateRoundTitles(ID, deps());
    expect(Object.keys(saves[0] as object).sort()).toEqual(['round_titles', 'round_titles_attempt']);
  });

  it('answers null when a record of this pass appeared while the call ran (writeFields refuses)', async () => {
    expect(await runDebateRoundTitles(ID, deps({ writeFields: async () => false }))).toBeNull();
  });

  it('rejects a non-string id and an unknown debate, and releases the in-flight guard', async () => {
    await expect(runDebateRoundTitles(42, deps())).rejects.toThrow(TypeError);
    stored = null;
    await expect(runDebateRoundTitles(ID, deps())).rejects.toThrow(/not found/);
    stored = due();
    expect(await runDebateRoundTitles(ID, deps())).not.toBeNull();
  });
});

describe('registerDebateRoundTitlesHandler', () => {
  it('registers run-debate-round-titles, which rejects a non-string id', async () => {
    h.handlers.clear(); registerDebateRoundTitlesHandler(BUILTIN_AI_CONTEXT);
    expect([...h.handlers.keys()]).toEqual(['run-debate-round-titles']);
    await expect(h.handlers.get('run-debate-round-titles')!({}, 42)).rejects.toThrow(TypeError);
  });
});
