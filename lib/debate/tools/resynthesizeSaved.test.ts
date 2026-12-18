// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2430: the re-synthesis tool's guards. It must not spend without a numeric cap, write nothing inside the data root, and build the engine's Phase 1 input.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { argValues, readPlan, refuseDataRoot, inputOf, requireGeminiBackend, live } from './resynthesizeSaved.js';
import { callProvider } from '../../ai-client/client.js';

vi.mock('../../ai-client/client.js', () => ({ callProvider: vi.fn() }));

describe('argValues', () => {
  it('collects every value of a repeated flag and skips a flag followed by another flag', () => {
    expect(argValues(['--debate', 'a.json', '--debate', 'b.json', '--model', '--x'], 'debate')).toEqual(['a.json', 'b.json']);
    expect(argValues(['--model', '--x'], 'model')).toEqual([]);
  });
});

describe('readPlan', () => {
  it('a dry run needs only a debate and a model', () => {
    expect(readPlan(['--debate', 'a.json', '--model', 'm', '--dry-run'])).toMatchObject({ files: ['a.json'], model: 'm', dryRun: true });
  });
  it.each([
    ['no debate', ['--model', 'm', '--dry-run']],
    ['no model', ['--debate', 'a.json', '--dry-run']],
    ['a live run without a cap', ['--debate', 'a.json', '--model', 'm', '--out', 'o']],
    ['a cap that is not a number', ['--debate', 'a.json', '--model', 'm', '--out', 'o', '--cap-usd', 'lots']],
    ['a zero cap', ['--debate', 'a.json', '--model', 'm', '--out', 'o', '--cap-usd', '0']],
    ['a cap over the ceiling', ['--debate', 'a.json', '--model', 'm', '--out', 'o', '--cap-usd', '50']],
    ['a live run without an output folder', ['--debate', 'a.json', '--model', 'm', '--cap-usd', '1']],
  ])('refuses %s', (_n, argv) => {
    expect(() => readPlan(argv)).toThrow();
  });
  it('accepts a live run with a folder and a cap', () => {
    expect(readPlan(['--debate', 'a.json', '--model', 'm', '--out', 'o', '--cap-usd', '1.5'])).toMatchObject({ dryRun: false, capUsd: 1.5, outDir: 'o' });
  });
});

describe('refuseDataRoot', () => {
  const root = path.resolve('some', 'data-root');
  it('refuses the data root and anything inside it', () => {
    expect(() => refuseDataRoot(root, root)).toThrow();
    expect(() => refuseDataRoot(path.join(root, 'sub'), root)).toThrow();
  });
  it('allows a sibling and a parent', () => {
    expect(() => refuseDataRoot(path.resolve('some', 'elsewhere'), root)).not.toThrow();
    expect(() => refuseDataRoot(path.resolve('some'), root)).not.toThrow();
  });
});

describe('requireGeminiBackend', () => {
  it('refuses any backend but gemini, naming the model and the backend, so the Gemini key is never sent elsewhere', () => {
    expect(() => requireGeminiBackend('claude', 'claude-x')).toThrow(/claude-x.*claude backend/s);
    expect(() => requireGeminiBackend('ollama', 'local-y')).toThrow();
  });
  it('allows gemini', () => {
    expect(() => requireGeminiBackend('gemini', 'gemini-3.5-flash-lite')).not.toThrow();
  });
});

describe('inputOf', () => {
  it('builds the engine input from a saved debate', () => {
    const debate = { id: 'd1', topic: { final: 'Final topic?', original: 'Original?' }, source_type: 'url', crux_tracker: [], transcript: [{ id: 'e1', speaker: 'a', type: 'statement', content: 'Hello', taxonomy_refs: [] }], origin: { config_summary: { audience: 'policymakers' } } };
    const on = inputOf(debate, 'm');
    expect(on).toMatchObject({ topic: 'Final topic?', debateId: 'd1', hasSourceDoc: true, model: 'm', audience: 'policymakers' });
    expect(on.transcriptEntries).toHaveLength(1);
    expect(inputOf({ ...debate, topic: { original: 'Original?' } }, 'm').topic).toBe('Original?');
  });
});

// t/2532: the cap call site in live() (wouldPassCap before every provider call) was unpinned. A fake provider shows the run stops BEFORE a call that could pass the cap, and does call when the cap allows it.
describe('live: the cap stops the run before the call that would pass it', () => {
  let dir: string;
  let prevKey: string | undefined;
  beforeEach(() => {
    prevKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'test-key-not-real';
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'resynth-cap-'));
    fs.writeFileSync(path.join(dir, 'd.json'), JSON.stringify({ id: 'd1', topic: { final: 'Final topic?' }, source_type: 'topic', crux_tracker: [], transcript: [{ id: 'e1', speaker: 'a', type: 'statement', content: 'Hello', taxonomy_refs: [] }] }));
    vi.mocked(callProvider).mockReset();
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = prevKey;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const plan = (capUsd: number) => ({ files: [path.join(dir, 'd.json')], model: 'gemini-3.5-flash-lite', outDir: path.join(dir, 'out'), dryRun: false, capUsd });

  it('a cap below the first call worst case: refused with the cap in the message, and no provider call is made', async () => {
    await expect(live(plan(1e-9))).rejects.toThrow(/cap would be passed by the next call/);
    expect(callProvider).not.toHaveBeenCalled();
  });

  it('a cap that allows the first call: the provider is called (so the guard is not simply always on)', async () => {
    vi.mocked(callProvider).mockRejectedValue(new Error('provider reached'));
    await expect(live(plan(5))).rejects.toThrow(/provider reached/);
    expect(callProvider).toHaveBeenCalledTimes(1);
  });
});