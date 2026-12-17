// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2430: the re-synthesis tool's guards. It must not spend without a numeric cap, write nothing inside the data root, and build the engine's Phase 1 input.
import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { argValues, readPlan, refuseDataRoot, inputOf, requireGeminiBackend } from './resynthesizeSaved.js';

describe('argValues', () => {
  it('collects every value of a repeated flag and skips a flag followed by another flag', () => {
    expect(argValues(['--debate', 'a.json', '--debate', 'b.json', '--model', '--x'], 'debate')).toEqual(['a.json', 'b.json']);
    expect(argValues(['--model', '--x'], 'model')).toEqual([]);
  });
});

describe('readPlan', () => {
  it('a dry run needs only a debate and a model', () => {
    expect(readPlan(['--debate', 'a.json', '--model', 'm', '--dry-run'])).toMatchObject({ files: ['a.json'], model: 'm', dryRun: true, agreementSupport: false });
    expect(readPlan(['--debate', 'a.json', '--model', 'm', '--dry-run', '--agreement-support']).agreementSupport).toBe(true);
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
    expect(inputOf(debate, 'm', true).agreementSupport).toBe(true);
    expect(inputOf(debate, 'm').agreementSupport).toBe(false);
    expect(inputOf({ ...debate, topic: { original: 'Original?' } }, 'm').topic).toBe('Original?');
  });
});
