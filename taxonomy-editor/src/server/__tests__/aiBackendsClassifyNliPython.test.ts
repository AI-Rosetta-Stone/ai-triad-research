// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1124 (pilot, packet b32e69d3a36c): characterization of classifyNliViaPython, the local-Python primary path of classifyNli.
// aiBackendsClassifyNli.test.ts pins the fallback behaviour; this file pins what that path itself does: how it spawns the
// subprocess, what it writes to stdin, and the exact flight-recorder events for a subprocess error and for unparsable output.
// Written on the ORIGINAL code, before the refactor, with the subprocess and the provider call mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';

type Rec = { type?: string; level?: string; component?: string; message?: string; data?: Record<string, unknown>; error?: { name?: string; message?: string; stack?: string } };
type PyErr = Error & { killed?: boolean };

const h = vi.hoisted(() => ({
  records: [] as Array<Record<string, unknown>>,
  pyImpl: { fn: (cb: (err: unknown, out: string, errOut: string | undefined) => void) => cb(null, '[]', '') },
  execArgs: [] as Array<{ cmd: string; args: string[]; opts: Record<string, unknown> }>,
  stdinWrites: [] as string[],
  stdinEnds: 0,
  provider: vi.fn(),
}));

vi.mock('child_process', async (orig) => {
  const real = await orig<typeof import('child_process')>();
  return {
    ...real,
    execFile: (cmd: string, args: string[], opts: Record<string, unknown>, cb: (err: unknown, out: string, errOut: string | undefined) => void) => {
      h.execArgs.push({ cmd, args, opts });
      h.pyImpl.fn(cb);
      return { on: vi.fn(), kill: vi.fn(), stdin: { write: (s: string) => { h.stdinWrites.push(s); }, end: () => { h.stdinEnds++; } } };
    },
  };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: (r: unknown) => { h.records.push(r as Record<string, unknown>); } }),
  setGlobalRecorder: vi.fn(),
}));
vi.mock('../../../../lib/ai-client/index.js', async (orig) => {
  const real = await orig<typeof import('../../../../lib/ai-client/index.js')>();
  return { ...real, callProvider: h.provider };
});

import { classifyNli } from '../ai/aiBackends.js';

const PAIRS = [{ text_a: 'a1', text_b: 'b1' }, { text_a: 'a2', text_b: 'b2' }];
const KEY = 'test-key-not-a-secret';
const recs = (): Rec[] => h.records as Rec[];
const failure = (): Rec => recs().find(r => String(r.message).startsWith('NLI classify (local Python) failed'))!;
const parseFailure = (): Rec => recs().find(r => String(r.message).startsWith('Failed to parse NLI classify output'))!;
const apiAnswers = (): void => {
  h.provider.mockResolvedValue({ text: JSON.stringify([{ index: 0, label: 'entailment', confidence: 0.9 }, { index: 1, label: 'neutral', confidence: 0.5 }]) });
};
const pyFails = (err: unknown, stderr: string | undefined = 'stderr text'): void => { h.pyImpl.fn = (cb) => cb(err, '', stderr); };

beforeEach(() => {
  h.records.length = 0;
  h.execArgs.length = 0;
  h.stdinWrites.length = 0;
  h.stdinEnds = 0;
  h.pyImpl.fn = (cb) => cb(null, '[]', '');
  h.provider.mockReset();
  apiAnswers();
});

describe('classifyNliViaPython: spawning and stdin (t/1124)', () => {
  it('runs the nli-classify subcommand with the 30 s timeout, 50 MB buffer and a hidden window', async () => {
    await classifyNli(PAIRS, KEY);
    expect(h.execArgs).toHaveLength(1);
    expect(h.execArgs[0].args[1]).toBe('nli-classify');
    expect(h.execArgs[0].args).toHaveLength(2);
    expect(h.execArgs[0].opts).toEqual({ timeout: 30_000, maxBuffer: 50 * 1024 * 1024, windowsHide: true });
  });

  it('writes the pairs as JSON to stdin and closes it', async () => {
    await classifyNli(PAIRS, KEY);
    expect(h.stdinWrites).toEqual([JSON.stringify(PAIRS)]);
    expect(h.stdinEnds).toBe(1);
  });

  it('a clean run returns the parsed stdout and records nothing', async () => {
    h.pyImpl.fn = (cb) => cb(null, '[{"nli_label":"neutral"}]', '');
    expect(await classifyNli(PAIRS, KEY)).toEqual([{ nli_label: 'neutral' }]);
    expect(h.records).toEqual([]);
  });
});

describe('classifyNliViaPython: a subprocess error (t/1124)', () => {
  it('records one warn with the exact shape, then the caller falls back to the provider', async () => {
    pyFails(Object.assign(new Error('spawn boom'), { name: 'SpawnError' }));
    await classifyNli(PAIRS, KEY);
    const rec = failure();
    expect(rec).toMatchObject({
      type: 'system.error', component: 'ai-backends', level: 'warn',
      message: 'NLI classify (local Python) failed: subprocess error — trying API fallback',
      error: { name: 'SpawnError', message: 'spawn boom' },
      data: { pairCount: 2, isTimeout: false, stderr: 'stderr text', backend: 'local-python' },
    });
    expect(typeof rec.error!.stack).toBe('string');
    expect(h.provider).toHaveBeenCalledTimes(1);
  });

  it('a killed process is a timeout', async () => {
    pyFails(Object.assign(new Error('terminated'), { killed: true }));
    await classifyNli(PAIRS, KEY);
    expect(failure().message).toBe('NLI classify (local Python) failed: timeout — trying API fallback');
    expect(failure().data!.isTimeout).toBe(true);
  });

  it.each(['connect ETIMEDOUT', 'Command timed out', 'it timeout happened', 'It Timed  Out'])('a "%s" message is a timeout even when not killed', async (message) => {
    pyFails(new Error(message));
    await classifyNli(PAIRS, KEY);
    expect(failure().data!.isTimeout).toBe(true);
    expect(failure().message).toContain('failed: timeout —');
  });

  it('an ordinary message is not a timeout', async () => {
    pyFails(new Error('python exploded'));
    await classifyNli(PAIRS, KEY);
    expect(failure().data!.isTimeout).toBe(false);
  });

  it('stderr is cut to 500 characters, and a missing stderr stays undefined', async () => {
    pyFails(new Error('x'), 'e'.repeat(600));
    await classifyNli(PAIRS, KEY);
    expect(String(failure().data!.stderr)).toHaveLength(500);
    h.records.length = 0;
    pyFails(new Error('x'), null as unknown as undefined); // null, not undefined: undefined would pick the default
    await classifyNli(PAIRS, KEY);
    expect(failure().data!.stderr).toBeUndefined();
  });

  it('an error with no name is recorded as "Error"', async () => {
    const e = new Error('nameless');
    Object.defineProperty(e, 'name', { value: undefined });
    pyFails(e);
    await classifyNli(PAIRS, KEY);
    expect(failure().error!.name).toBe('Error');
  });
});

describe('classifyNliViaPython: unparsable output (t/1124)', () => {
  it('records one warn with the exact shape, then the caller falls back to the provider', async () => {
    h.pyImpl.fn = (cb) => cb(null, 'not json', '');
    await classifyNli(PAIRS, KEY);
    const rec = parseFailure();
    expect(rec).toMatchObject({
      type: 'system.error', component: 'ai-backends', level: 'warn',
      message: 'Failed to parse NLI classify output (local Python) — trying API fallback',
      error: { name: 'SyntaxError' },
      data: { pairCount: 2, stdoutLength: 8 },
    });
    expect(String(rec.error!.message)).toContain('SyntaxError');
    expect(typeof rec.error!.stack).toBe('string');
    expect(h.provider).toHaveBeenCalledTimes(1);
  });

  it('a subprocess error is never also recorded as a parse failure, and vice versa', async () => {
    pyFails(new Error('boom'));
    await classifyNli(PAIRS, KEY);
    expect(parseFailure()).toBeUndefined();
    h.records.length = 0;
    h.pyImpl.fn = (cb) => cb(null, '{oops', '');
    await classifyNli(PAIRS, KEY);
    expect(failure()).toBeUndefined();
  });
});
