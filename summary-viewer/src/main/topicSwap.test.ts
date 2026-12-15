// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972, the context-swap test of the phase 2 gate (t/1944#7): a context that differs from the built-in AI default (other camp
// keys, prefixes, file names and situations file; two camps instead of three) must change what the main process does, through
// the same path production uses (the context passed in). If the code still used the old literals this file fails.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../lib/topic/index.js';
import { assertUnderTempRoot, guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  clipboard: { writeText: vi.fn() },
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));
vi.mock('./embeddings.js', () => ({}));
vi.mock('./generateContent.js', () => ({}));
vi.mock('./apiKeyStore.js', () => ({}));
vi.mock('./modelDiscovery.js', () => ({}));
vi.mock('./diagnosePython.js', () => ({}));
vi.mock('../../../lib/electron-shared/promptLoader.js', () => ({}));
vi.mock('../../../lib/electron-shared/utils/validatedIpc.js', () => ({
  validatedHandle: vi.fn(),
  noArgs: null, oneString: null, stringArray: null, stringAndRecord: null,
  stringAndOptionalString: null, optionalString: null,
  twoStringsAndOptional: null, unknownArray: null,
}));

function swapped() {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest & { camps: Array<Record<string, unknown>> };
  const [a, b] = m.camps;
  m.camps = [
    { ...a, key: 'doers', prefix: 'dor', label: 'Doers', shortLabel: 'Dor', taxonomyFile: 'doers.json', persona: 'personas/doers.soul.json' },
    { ...b, key: 'watchers', prefix: 'wat', label: 'Watchers', shortLabel: 'Wat', taxonomyFile: 'watchers.json', persona: 'personas/watchers.soul.json' },
  ];
  (m.situations as { prefix: string; file: string; fallbackFile?: string }) = { prefix: 'ctx', file: 'contexts.json' };
  return createTopicContext(m, { packRoot: '<swapped>' });
}

let root: string;
let dir: string;
let io: typeof import('./fileIO.js');
let tfs: ReturnType<typeof guardedFs>;
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;
const write = (name: string, nodes: unknown[]): void => tfs.writeFileSync(path.join(dir, name), JSON.stringify({ nodes }), 'utf8');
const read = (name: string): Array<Record<string, unknown>> => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')).nodes;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-swap-'));
  dir = path.join(root, 'taxonomy', 'Origin');
  tfs = guardedFs(root);
  tfs.mkdirSync(dir, { recursive: true });
  process.env.AI_TRIAD_DATA_ROOT = root;
  vi.resetModules();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  io = await import('./fileIO.js');
  // t/2240: the app must resolve into this temp root before any test lets it write.
  assertUnderTempRoot(io.resolveDataPath('taxonomy/Origin'), root);
  expect(path.resolve(io.resolveDataPath('taxonomy/Origin'))).toBe(path.resolve(dir));
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
  if (savedEnv === undefined) delete process.env.AI_TRIAD_DATA_ROOT; else process.env.AI_TRIAD_DATA_ROOT = savedEnv;
  tfs.rmSync(root, { recursive: true, force: true });
});

const req = (pov: string, category = 'Beliefs') => ({ pov, category, label: 'L', description: 'D' });

describe('fileIO follows the context it is given', () => {
  it('addTaxonomyNode uses the context camps, prefixes and file names, and no longer knows the built-in camps', () => {
    const topic = swapped();
    write('doers.json', []);
    write('contexts.json', [{ id: 'ctx-007', label: 'x' }]);
    expect(io.addTaxonomyNode(topic, req('doers'))).toEqual({ success: true, nodeId: 'dor-beliefs-001' });
    expect(read('doers.json')[0]).toMatchObject({ id: 'dor-beliefs-001' });
    expect(io.addTaxonomyNode(topic, { ...req('situations'), label: 'S' })).toEqual({ success: true, nodeId: 'ctx-008' });
    expect(read('contexts.json')).toHaveLength(2);
    expect(read('contexts.json')[1].interpretations).toEqual({ doers: '', watchers: '' });
    expect(io.addTaxonomyNode(topic, req('accelerationist'))).toEqual({ success: false, nodeId: '', error: 'Unknown POV: accelerationist' });
    expect(io.addTaxonomyNode(topic, req('watchers'))).toEqual({ success: false, nodeId: '', error: 'Taxonomy file not found: watchers.json' });
  });

  it('the refusal message names the context prefixes and the context situations prefix', () => {
    const topic = swapped();
    write('doers.json', [{ id: 'dor-beliefs-999', label: 'last' }]);
    const r = io.addTaxonomyNode(topic, req('doers'));
    expect(r.success).toBe(false);
    expect(r.error).toContain('(expected {dor|wat}-{desires|beliefs|intentions}-NNN or ctx-NNN)');
    expect(r.error).not.toContain('acc|saf|skp');
  });

  it('updateNodeFields finds the file from the context prefixes, across camps and the situations file', () => {
    const topic = swapped();
    write('watchers.json', [{ id: 'wat-beliefs-001' }]);
    write('doers.json', [{ id: 'dor-beliefs-009', children: [] }]);
    write('contexts.json', [{ id: 'ctx-001' }]);
    expect(io.updateNodeFields(topic, 'wat-beliefs-001', { parent_id: 'dor-beliefs-009' })).toEqual({ success: true });
    expect(read('doers.json')[0].children).toEqual(['wat-beliefs-001']);
    expect(io.updateNodeFields(topic, 'ctx-001', { source_refs: ['d'] })).toEqual({ success: true });
    expect(read('contexts.json')[0].source_refs).toEqual(['d']);
    expect(io.updateNodeFields(topic, 'acc-beliefs-001', { source_refs: ['d'] })).toEqual({ success: false, error: 'Cannot determine POV file for acc-beliefs-001' });
    expect(io.updateNodeFields(topic, 'sit-001', { source_refs: ['d'] })).toEqual({ success: false, error: 'Cannot determine POV file for sit-001' });
  });

  it('getNodesByPovCategory reads the context file for a context pov and nothing for a built-in one', () => {
    const topic = swapped();
    write('doers.json', [{ id: 'dor-beliefs-001', category: 'Beliefs' }]);
    write('accelerationist.json', [{ id: 'acc-beliefs-001', category: 'Beliefs' }]);
    expect(io.getNodesByPovCategory(topic, 'doers')).toEqual([{ id: 'dor-beliefs-001', category: 'Beliefs' }]);
    expect(io.getNodesByPovCategory(topic, 'accelerationist')).toEqual([]);
  });

  it('the id helpers follow the context', () => {
    const topic = swapped();
    expect(io.idPrefixForPov(topic, 'watchers')).toBe('wat');
    expect(io.idPrefixForPov(topic, 'situations')).toBe('ctx');
    expect(io.idPrefixForPov(topic, 'skeptic')).toBeUndefined();
    expect(io.taxonomyFileForPov(topic, 'doers')).toBe('doers.json');
    expect(io.taxonomyFileForNodeId(topic, 'ctx-004')).toBe('contexts.json');
    expect(topic.isNodeId('dor-beliefs-001')).toBe(true);
    expect(topic.isNodeId('acc-beliefs-001')).toBe(false);
  });
});

describe('the add-taxonomy-node schema follows the context', () => {
  it('requires one string per context camp and no longer asks for the built-in camps', async () => {
    const topic = swapped();
    const { createAddNodeSchema } = await import('./ipcHandlers.js');
    const schema = createAddNodeSchema(topic);
    const base = { pov: 'situations', category: 'x', label: 'L', description: 'D' };
    expect(schema.safeParse([{ ...base, interpretations: { doers: 'a', watchers: 'b' } }]).success).toBe(true);
    const old = schema.safeParse([{ ...base, interpretations: { accelerationist: 'a', safetyist: 's', skeptic: 'k' } }]);
    expect(old.success).toBe(false);
    if (!old.success) expect(old.error.issues.map((i) => i.path.join('.'))).toEqual(['0.interpretations.doers', '0.interpretations.watchers']);
  });
});
