// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972 (gate t/1944#7, Platform Architect p/495#3): pins what the add-taxonomy-node schema accepts and rejects for the
// camp-keyed `interpretations` object, and with which messages, before the schema is built from the topic context.
// Same stubs as ipcHandlers.test.ts: only the pure zod schema is used.

import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  clipboard: { writeText: vi.fn() },
  app: { isPackaged: false, getPath: () => '/tmp', getAppPath: () => process.cwd() },
}));
vi.mock('./fileIO.js', () => ({}));
vi.mock('./embeddings.js', () => ({}));
vi.mock('./generateContent.js', () => ({}));
vi.mock('./apiKeyStore.js', () => ({}));
vi.mock('./modelDiscovery.js', () => ({}));
vi.mock('./diagnosePython.js', () => ({}));
vi.mock('../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../../lib/electron-shared/promptLoader.js', () => ({}));
vi.mock('../../../lib/electron-shared/utils/validatedIpc.js', () => ({
  validatedHandle: vi.fn(),
  noArgs: null, oneString: null, stringArray: null, stringAndRecord: null,
  stringAndOptionalString: null, optionalString: null,
  twoStringsAndOptional: null, unknownArray: null,
}));

import { BUILTIN_AI_CONTEXT } from '../../../lib/topic/index.js';
import { createAddNodeSchema } from './ipcHandlers.js';

const addNodeSchema = createAddNodeSchema(BUILTIN_AI_CONTEXT);

const base = { pov: 'situations', category: 'x', label: 'L', description: 'D' };
const full = { accelerationist: 'a', safetyist: 's', skeptic: 'k' };
const parse = (interpretations: unknown) => addNodeSchema.safeParse([{ ...base, interpretations }]);
const issues = (r: ReturnType<typeof parse>) => (r.success ? [] : r.error.issues.map(i => ({ path: i.path.join('.'), code: i.code, message: i.message })));

describe('add-taxonomy-node: the interpretations object', () => {
  it('is optional', () => {
    expect(addNodeSchema.safeParse([base]).success).toBe(true);
  });

  it('accepts one string per camp, in any key order, and keeps the values', () => {
    const r = parse({ skeptic: 'k', accelerationist: 'a', safetyist: 's' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0].interpretations).toEqual(full);
  });

  it('accepts empty strings', () => {
    expect(parse({ accelerationist: '', safetyist: '', skeptic: '' }).success).toBe(true);
  });

  it.each(['accelerationist', 'safetyist', 'skeptic'])('rejects a missing %s key, naming the key', (key) => {
    const partial: Record<string, string> = { ...full };
    delete partial[key];
    const r = parse(partial);
    expect(r.success).toBe(false);
    expect(issues(r)).toEqual([{ path: `0.interpretations.${key}`, code: 'invalid_type', message: expect.stringMatching(/expected string|Required|Invalid input/i) }]);
  });

  it.each(['accelerationist', 'safetyist', 'skeptic'])('rejects a non-string %s value, naming the key', (key) => {
    const r = parse({ ...full, [key]: 5 });
    expect(r.success).toBe(false);
    expect(issues(r)).toEqual([{ path: `0.interpretations.${key}`, code: 'invalid_type', message: expect.stringMatching(/expected string/i) }]);
  });

  it('rejects an object, null and a string in place of the interpretations', () => {
    for (const bad of [null, 'text', 7, []]) expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(issues(parse(null))[0]).toMatchObject({ path: '0.interpretations' });
  });

  it('reports every missing key at once', () => {
    expect(issues(parse({})).map(i => i.path)).toEqual(['0.interpretations.accelerationist', '0.interpretations.safetyist', '0.interpretations.skeptic']);
  });

  it('drops a key that is no camp rather than refusing it (the schema is not strict)', () => {
    const r = parse({ ...full, extra: 'x' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data[0].interpretations).toEqual(full);
  });
});
