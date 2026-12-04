// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1100 (from t/1067): characterization of classifyNli's failure paths. The pilot's local-model refactor of classifyNli
// (packet 2) was clean by Quality's read, but five injected faults in its error path ALL passed the packet's test command:
// the timeout wording, timeout detection, the inner-error chain, the fallback message and the location string had no test.
// This file pins them on the ORIGINAL code, with the Python subprocess and the provider call mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
  records: [] as Array<{ type?: string; level?: string; component?: string; message?: string; data?: Record<string, unknown>; error?: { message?: string } }>,
  pyImpl: { fn: (cb: (err: (Error & { killed?: boolean }) | null, out: string, errOut: string) => void) => cb(null, '[]', '') },
  pyCalls: 0,
  provider: vi.fn(),
}));

vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>();
  return {
    ...real,
    execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (err: Error | null, out: string, errOut: string) => void) => {
      h.pyCalls++;
      h.pyImpl.fn(cb);
      return { on: vi.fn(), kill: vi.fn(), stdin: { write: vi.fn(), end: vi.fn() } };
    },
  };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as { message?: string }); } }),
  setGlobalRecorder: vi.fn(),
}));
vi.mock('../../../../lib/ai-client/index.js', async (orig) => {
  const real = await orig<typeof import('../../../../lib/ai-client/index.js')>();
  return { ...real, callProvider: h.provider };
});

import { classifyNli } from '../ai/aiBackends.js';
import { ActionableError } from '../../../../lib/debate/errors.js';

const PAIRS = [{ text_a: 'a1', text_b: 'b1' }, { text_a: 'a2', text_b: 'b2' }];
const KEY = 'test-key-not-a-secret';

type PyErr = Error & { killed?: boolean };
const pyFails = (message: string, killed = false): void => {
  h.pyImpl.fn = (cb) => { const e: PyErr = new Error(message); if (killed) e.killed = true; cb(e, '', 'stderr text'); };
};
const apiReturns = (text: string): void => { h.provider.mockResolvedValue({ text }); };
const apiFails = (message: string): void => { h.provider.mockRejectedValue(new Error(message)); };
const msgs = (): string[] => h.records.map(r => String(r.message));
type Shaped = { goal?: string; problem?: string; location?: string; nextSteps?: string[]; innerError?: unknown };

beforeEach(() => {
  h.records.length = 0;
  h.pyCalls = 0;
  h.pyImpl.fn = (cb) => cb(null, '[]', '');
  h.provider.mockReset();
});

describe('classifyNli: the primary path and the fallback (t/1100)', () => {
  it('no pairs returns [] without spawning Python or calling the provider', async () => {
    expect(await classifyNli([], KEY)).toEqual([]);
    expect(h.pyCalls).toBe(0);
    expect(h.provider).not.toHaveBeenCalled();
  });

  it('Python succeeds: its parsed output is returned and the provider is never called', async () => {
    h.pyImpl.fn = (cb) => cb(null, '[{"label":"entailment"}]', '');
    expect(await classifyNli(PAIRS, KEY)).toEqual([{ label: 'entailment' }]);
    expect(h.provider).not.toHaveBeenCalled();
  });

  it('Python fails (subprocess error): the hosted fallback answers, keeps the input fields and records the info fallback line', async () => {
    pyFails('spawn boom');
    apiReturns(JSON.stringify([{ index: 0, label: 'entailment', confidence: 0.9 }, { index: 1, label: 'contradiction', confidence: 0.8 }]));
    const out = await classifyNli(PAIRS, KEY) as Array<Record<string, unknown>>;
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ text_a: 'a1', text_b: 'b1' });
    expect(out[1]).toMatchObject({ text_a: 'a2', text_b: 'b2' });
    const fb = h.records.find(r => r.message === 'NLI classify served by hosted LLM fallback (local Python unavailable)');
    expect(fb).toBeTruthy();
    expect(fb).toMatchObject({ type: 'ai.fallback', component: 'ai-backends', level: 'info' });
    expect(fb!.data).toEqual({ pairCount: 2, backend: 'llm-fallback' });
    const py = h.records.find(r => String(r.message).startsWith('NLI classify (local Python) failed'));
    expect(py?.message).toBe('NLI classify (local Python) failed: subprocess error — trying API fallback');
    expect(py?.level).toBe('warn');
  });

  it('a Python timeout is recorded as a timeout before the fallback', async () => {
    pyFails('whatever', true);
    apiReturns(JSON.stringify([{ index: 0 }, { index: 1 }]));
    await classifyNli(PAIRS, KEY);
    expect(msgs()).toContain('NLI classify (local Python) failed: timeout — trying API fallback');
  });
});

describe('classifyNli: both paths fail (t/1100)', () => {
  it('a non-timeout Python failure plus a provider error: the wrapped ActionableError carries goal, the fallback message, location, three next steps and the inner error', async () => {
    pyFails('python exploded');
    apiFails('400 bad request from provider');
    const err = await classifyNli(PAIRS, KEY).catch(e => e) as ActionableError & Shaped;
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Classify NLI pairs');
    expect(err.problem).toBe('Local Python NLI encoder failed and the API fallback also failed: 400 bad request from provider');
    expect(err.location).toBe('aiBackends.classifyNli');
    expect(err.nextSteps).toHaveLength(3);
    expect(err.nextSteps![0]).toContain('Verify the AI backend is reachable');
    expect(err.innerError).toBeInstanceOf(Error);
    expect(String((err.innerError as Error).message)).toContain('400 bad request from provider');
  });

  it('records the error-level line with both error texts (cut to 300 chars) and the pair count', async () => {
    pyFails('python exploded');
    apiFails('400 bad request from provider');
    await classifyNli(PAIRS, KEY).catch(() => undefined);
    const rec = h.records.find(r => r.message === 'NLI classify failed on both local Python and API fallback');
    expect(rec).toBeTruthy();
    expect(rec).toMatchObject({ type: 'system.error', component: 'ai-backends', level: 'error' });
    expect(rec!.data).toMatchObject({ pairCount: 2, pythonError: 'python exploded' });
    expect(String(rec!.data!.apiError)).toContain('400 bad request from provider');
    expect(String(rec!.data!.apiError).length).toBeLessThanOrEqual(300);
  });

  it('long error texts are cut to 300 characters in the record (both the Python and the provider text)', async () => {
    pyFails('P'.repeat(500));
    apiFails('400 ' + 'A'.repeat(500));
    await classifyNli(PAIRS, KEY).catch(() => undefined);
    const rec = h.records.find(r => r.message === 'NLI classify failed on both local Python and API fallback');
    expect(String(rec!.data!.pythonError)).toHaveLength(300);
    expect(String(rec!.data!.apiError)).toHaveLength(300);
  });

  it('a killed Python subprocess is a timeout: the timeout wording, with the 30 s budget and the pair count', async () => {
    pyFails('anything', true);
    apiFails('400 provider says no');
    const err = await classifyNli(PAIRS, KEY).catch(e => e) as ActionableError & Shaped;
    expect(err.problem).toBe('Local Python NLI subprocess timed out after 30s and the API fallback also failed (2 pairs)');
    expect(err.problem).not.toContain('400 provider says no');
  });

  it('an ETIMEDOUT or "timed out" message is also a timeout even when not killed', async () => {
    pyFails('spawn ETIMEDOUT');
    apiFails('400 nope');
    expect(((await classifyNli(PAIRS, KEY).catch(e => e)) as Shaped).problem).toContain('timed out after 30s');
    pyFails('the command timed out');
    expect(((await classifyNli([PAIRS[0]], KEY).catch(e => e)) as Shaped).problem).toContain('(1 pairs)');
  });

  it('an ActionableError from the fallback (no parseable results) is rethrown as is, not wrapped', async () => {
    pyFails('python exploded');
    apiReturns('[]'); // parses, but holds no rows
    const err = await classifyNli(PAIRS, KEY).catch(e => e) as ActionableError & Shaped;
    expect(err).toBeInstanceOf(ActionableError);
    expect(err.goal).toBe('Classify NLI pairs via hosted LLM fallback');
    expect(err.location).toBe('aiBackends.classifyNliViaApi');
    expect(err.innerError).toBeUndefined();
    expect(msgs()).toContain('NLI classify failed on both local Python and API fallback'); // still recorded
  });

  it('a non-Error provider rejection is stringified into the message', async () => {
    pyFails('python exploded');
    h.provider.mockRejectedValue('plain string rejection, bad request');
    const err = await classifyNli(PAIRS, KEY).catch(e => e) as Shaped;
    expect(err.problem).toContain('plain string rejection, bad request');
  });
});

describe('classifyNli: the fallback output is coerced into the four canonical fields (t/1100, Quality t/1100#3)', () => {
  type Out = { text_a: string; nli_label: string; nli_entailment: number; nli_neutral: number; nli_contradiction: number };
  const viaApi = async (rows: unknown, pairs = PAIRS): Promise<Out[]> => {
    pyFails('python unavailable');
    apiReturns(JSON.stringify(rows));
    return await classifyNli(pairs, KEY) as Out[];
  };

  it('clamps scores into [0,1] and turns non-numbers into 0; numeric strings are accepted', async () => {
    const [a, b] = await viaApi([
      { index: 0, nli_label: 'entailment', nli_entailment: 1.7, nli_neutral: -0.2, nli_contradiction: 'abc' },
      { index: 1, nli_label: 'neutral', nli_entailment: '0.4', nli_neutral: 0.25, nli_contradiction: null },
    ]);
    expect([a.nli_entailment, a.nli_neutral, a.nli_contradiction]).toEqual([1, 0, 0]);
    expect([b.nli_entailment, b.nli_neutral, b.nli_contradiction]).toEqual([0.4, 0.25, 0]);
  });

  it('accepts the short field names (entailment, neutral, contradiction, label) and prefers the nli_ ones', async () => {
    const [a, b] = await viaApi([
      { entailment: 0.1, neutral: 0.2, contradiction: 0.7, label: 'contradiction' },
      { nli_entailment: 0.9, entailment: 0.1, nli_neutral: 0.05, nli_contradiction: 0.05, nli_label: 'entailment', label: 'neutral' },
    ]);
    expect(a).toMatchObject({ nli_label: 'contradiction', nli_entailment: 0.1, nli_neutral: 0.2, nli_contradiction: 0.7 });
    expect(b).toMatchObject({ nli_label: 'entailment', nli_entailment: 0.9 });
  });

  it('lower-cases and trims a valid label, and keeps it even when the scores disagree', async () => {
    const [a] = await viaApi([{ label: '  ENTAILMENT ', nli_entailment: 0.1, nli_neutral: 0.1, nli_contradiction: 0.8 }], [PAIRS[0]]);
    expect(a.nli_label).toBe('entailment');
  });

  it('derives the label from the highest score when the label is missing or garbled; a tie goes to the first of entailment, neutral, contradiction', async () => {
    const out = await viaApi([
      { label: 'maybe', nli_entailment: 0.2, nli_neutral: 0.7, nli_contradiction: 0.1 },
      { nli_entailment: 0.1, nli_neutral: 0.2, nli_contradiction: 0.9 },
      { nli_entailment: 0.5, nli_neutral: 0.5, nli_contradiction: 0.1 },
      { nli_entailment: 0.1, nli_neutral: 0.4, nli_contradiction: 0.4 },
      {},
    ], [...PAIRS, { text_a: 'a3', text_b: 'b3' }, { text_a: 'a4', text_b: 'b4' }, { text_a: 'a5', text_b: 'b5' }]);
    expect(out.map(o => o.nli_label)).toEqual(['neutral', 'contradiction', 'entailment', 'neutral', 'entailment']);
    expect([out[4].nli_entailment, out[4].nli_neutral, out[4].nli_contradiction]).toEqual([0, 0, 0]);
  });

  it('maps rows back to pairs by their declared index (out of order), keeps the first of a duplicate, and falls back to position when there is no index', async () => {
    const reordered = await viaApi([
      { index: 1, nli_label: 'contradiction', nli_contradiction: 0.9 },
      { index: 0, nli_label: 'entailment', nli_entailment: 0.9 },
    ]);
    expect(reordered.map(o => [o.text_a, o.nli_label])).toEqual([['a1', 'entailment'], ['a2', 'contradiction']]);
    const dup = await viaApi([
      { index: 0, nli_label: 'neutral' }, { index: 0, nli_label: 'contradiction' }, { index: 1, nli_label: 'entailment' },
    ]);
    expect(dup.map(o => o.nli_label)).toEqual(['neutral', 'entailment']);
    // Declared indexes that match no pair (here 7): each pair takes the row at its own position.
    const strayIndex = await viaApi([{ index: 7, nli_label: 'neutral' }, { index: 7, nli_label: 'contradiction' }]);
    expect(strayIndex.map(o => o.nli_label)).toEqual(['neutral', 'contradiction']);
    const positional = await viaApi([{ nli_label: 'contradiction' }, { nli_label: 'neutral' }]);
    expect(positional.map(o => o.nli_label)).toEqual(['contradiction', 'neutral']);
  });

  it('accepts the {results:[...]} wrapper, and a pair with no row gets zeros (label by argmax of zeros)', async () => {
    const out = await viaApi({ results: [{ index: 0, nli_label: 'contradiction', nli_contradiction: 1 }] });
    expect(out[0]).toMatchObject({ nli_label: 'contradiction', nli_contradiction: 1 });
    expect(out[1]).toMatchObject({ text_a: 'a2', nli_label: 'entailment', nli_entailment: 0, nli_neutral: 0, nli_contradiction: 0 });
  });
});
