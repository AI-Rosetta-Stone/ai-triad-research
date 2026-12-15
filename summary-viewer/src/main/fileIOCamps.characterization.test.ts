// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1972 (phase 2 slice gate, t/1944#7): characterization of what the main process produces FROM its camp list, prefixes and
// taxonomy file names, written before the production change so the change can be shown behaviour-preserving. It pins outputs
// (ids, file names, written JSON, error text), not the literals. Real fileIO, real files in a temp data root; only electron
// is stubbed. The phase 0 baselines do not reach these functions (they cover lib/debate prompts and the server).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT as topic } from '../../../lib/topic/index.js';
import { assertUnderTempRoot, guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => os.tmpdir(), getAppPath: () => process.cwd() },
}));

type FileIO = typeof import('./fileIO.js');

let root: string;
let dir: string;
let io: FileIO;
let tfs: ReturnType<typeof guardedFs>;
const savedEnv = process.env.AI_TRIAD_DATA_ROOT;

function write(name: string, nodes: unknown[], extra: Record<string, unknown> = {}): void {
  tfs.writeFileSync(path.join(dir, name), JSON.stringify({ nodes, ...extra }, null, 2), 'utf8');
}
const read = (name: string): { nodes: Array<Record<string, unknown>>; last_modified?: string } =>
  JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const today = (): string => new Date().toISOString().split('T')[0];

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-camps-'));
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

const req = (pov: string, category: string, label = 'New label') => ({ pov, category, label, description: `${label} description` });

describe('addTaxonomyNode: which file, which id', () => {
  it('names an unknown pov and does not touch any file', () => {
    expect(io.addTaxonomyNode(topic, req('zzz', 'Beliefs'))).toEqual({ success: false, nodeId: '', error: 'Unknown POV: zzz' });
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it.each([
    ['accelerationist', 'accelerationist.json', 'acc'],
    ['safetyist', 'safetyist.json', 'saf'],
    ['skeptic', 'skeptic.json', 'skp'],
  ])('%s writes %s with ids that start with %s-', (pov, file, prefix) => {
    write(file, []);
    expect(io.addTaxonomyNode(topic, req(pov, 'Beliefs'))).toEqual({ success: true, nodeId: `${prefix}-beliefs-001` });
    expect(read(file).nodes).toEqual([
      { id: `${prefix}-beliefs-001`, category: 'Beliefs', label: 'New label', description: 'New label description', parent_id: null, children: [], situation_refs: [] },
    ]);
    expect(read(file).last_modified).toBe(today());
  });

  it('reports a missing taxonomy file by its file name', () => {
    expect(io.addTaxonomyNode(topic, req('skeptic', 'Beliefs'))).toEqual({ success: false, nodeId: '', error: 'Taxonomy file not found: skeptic.json' });
    expect(io.addTaxonomyNode(topic, req('situations', 'Beliefs'))).toEqual({ success: false, nodeId: '', error: 'Taxonomy file not found: situations.json' });
  });

  it.each([
    ['Desires', 'desires'],
    ['Beliefs', 'beliefs'],
    ['Intentions', 'intentions'],
  ])('category %s becomes %s in the id', (category, stem) => {
    write('safetyist.json', []);
    expect(io.addTaxonomyNode(topic, req('safetyist', category)).nodeId).toBe(`saf-${stem}-001`);
  });

  it('names an unknown category, case-sensitively', () => {
    write('safetyist.json', []);
    expect(io.addTaxonomyNode(topic, req('safetyist', 'beliefs'))).toEqual({ success: false, nodeId: '', error: 'Unknown category: beliefs' });
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Zzz'))).toEqual({ success: false, nodeId: '', error: 'Unknown category: Zzz' });
  });

  it('numbers after the highest id in the same camp and category only', () => {
    write('accelerationist.json', [
      { id: 'acc-beliefs-007', label: 'a' }, { id: 'acc-beliefs-003', label: 'b' }, { id: 'acc-desires-040', label: 'c' },
      { id: 'saf-beliefs-099', label: 'd' }, { id: 'zzz-beliefs-500', label: 'e' }, { label: 'no id' },
    ]);
    expect(io.addTaxonomyNode(topic, req('accelerationist', 'Beliefs')).nodeId).toBe('acc-beliefs-008');
    expect(io.addTaxonomyNode(topic, req('accelerationist', 'Desires', 'Another')).nodeId).toBe('acc-desires-041');
    expect(io.addTaxonomyNode(topic, req('accelerationist', 'Intentions', 'Third')).nodeId).toBe('acc-intentions-001');
  });

  it('returns the existing node for a label that matches ignoring case and spaces, writing nothing', () => {
    write('skeptic.json', [{ id: 'skp-beliefs-002', label: 'Existing One' }]);
    const before = fs.readFileSync(path.join(dir, 'skeptic.json'), 'utf8');
    expect(io.addTaxonomyNode(topic, req('skeptic', 'Beliefs', '  existing one '))).toEqual({ success: true, nodeId: 'skp-beliefs-002' });
    expect(fs.readFileSync(path.join(dir, 'skeptic.json'), 'utf8')).toBe(before);
  });

  it('a file without a nodes array is refused', () => {
    tfs.writeFileSync(path.join(dir, 'skeptic.json'), '{"nodes": 3}', 'utf8');
    expect(io.addTaxonomyNode(topic, req('skeptic', 'Beliefs'))).toEqual({ success: false, nodeId: '', error: 'Taxonomy file has no nodes array' });
  });
});

describe('addTaxonomyNode: situations (the cross-cutting file)', () => {
  it('uses sit-NNN, ignores the category, and writes the situation node shape with empty interpretations', () => {
    write('situations.json', [{ id: 'sit-004', label: 'old' }, { id: 'cc-009', label: 'legacy' }]);
    expect(io.addTaxonomyNode(topic, req('situations', 'whatever'))).toEqual({ success: true, nodeId: 'sit-005' });
    expect(read('situations.json').nodes[2]).toEqual({
      id: 'sit-005', label: 'New label', description: 'New label description',
      interpretations: { accelerationist: '', safetyist: '', skeptic: '' }, linked_nodes: [], conflict_ids: [],
    });
  });

  it('keeps the interpretations it is given', () => {
    write('situations.json', []);
    const interpretations = { accelerationist: 'a', safetyist: 's', skeptic: 'k' };
    expect(io.addTaxonomyNode(topic, { ...req('situations', 'x'), interpretations }).nodeId).toBe('sit-001');
    expect(read('situations.json').nodes[0].interpretations).toEqual(interpretations);
  });
});

describe('addTaxonomyNode: an id that does not fit the schema is refused with the exact message', () => {
  const stem = 'Generated node ID';
  const rule = 'does not conform to the taxonomy schema (expected {acc|saf|skp}-{desires|beliefs|intentions}-NNN or sit-NNN). Legacy cc- IDs were migrated to sit- (see taxonomy/Origin/cc-to-sit-mapping.json). Refusing to write.';

  it('for a camp node (number past 999)', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-999', label: 'last' }]);
    expect(io.addTaxonomyNode(topic, req('safetyist', 'Beliefs'))).toEqual({
      success: false, nodeId: '',
      error: `${stem} "saf-beliefs-1000" ${rule} Check pov="safetyist" and category="Beliefs".`,
    });
    expect(read('safetyist.json').nodes).toHaveLength(1);
  });

  it('for a situation (number past 999)', () => {
    write('situations.json', [{ id: 'sit-999', label: 'last' }]);
    expect(io.addTaxonomyNode(topic, req('situations', 'x'))).toEqual({
      success: false, nodeId: '',
      error: `${stem} "sit-1000" ${rule} Check pov="situations" (category is ignored for situation nodes — check the topic context's camp prefixes).`,
    });
  });
});

describe('updateNodeFields: the file is found from the id prefix', () => {
  it('names an id whose prefix is no camp', () => {
    expect(io.updateNodeFields(topic, 'zzz-beliefs-001', { source_refs: ['d'] })).toEqual({ success: false, error: 'Cannot determine POV file for zzz-beliefs-001' });
    expect(io.updateNodeFields(topic, 'acc_beliefs_001', { source_refs: ['d'] })).toEqual({ success: false, error: 'Cannot determine POV file for acc_beliefs_001' });
    expect(io.updateNodeFields(topic, 'cc-001', { source_refs: ['d'] })).toEqual({ success: false, error: 'Cannot determine POV file for cc-001' });
  });

  it.each([
    ['acc-beliefs-001', 'accelerationist.json'],
    ['saf-desires-004', 'safetyist.json'],
    ['skp-intentions-002', 'skeptic.json'],
    ['sit-003', 'situations.json'],
  ])('%s is looked up in %s, source_refs appended without duplicates', (id, file) => {
    write(file, [{ id, source_refs: ['one'] }]);
    expect(io.updateNodeFields(topic, id, { source_refs: ['two', 'one'] })).toEqual({ success: true });
    expect(read(file).nodes[0].source_refs).toEqual(['one', 'two']);
    expect(read(file).last_modified).toBe(today());
  });

  it('names a missing file and a missing node', () => {
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { source_refs: ['d'] })).toEqual({ success: false, error: 'File not found: safetyist.json' });
    write('safetyist.json', [{ id: 'saf-beliefs-002' }]);
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { source_refs: ['d'] })).toEqual({ success: false, error: 'Node saf-beliefs-001 not found in safetyist.json' });
  });

  it('adds the child to a parent in the same file once', () => {
    write('skeptic.json', [{ id: 'skp-beliefs-001' }, { id: 'skp-beliefs-002' }]);
    io.updateNodeFields(topic, 'skp-beliefs-002', { parent_id: 'skp-beliefs-001', parent_relationship: 'is_a' });
    io.updateNodeFields(topic, 'skp-beliefs-002', { parent_id: 'skp-beliefs-001' });
    const nodes = read('skeptic.json').nodes;
    expect(nodes[0].children).toEqual(['skp-beliefs-002']);
    expect(nodes[1]).toMatchObject({ parent_id: 'skp-beliefs-001', parent_relationship: 'is_a' });
  });

  it('adds the child to a parent in another camp file, and stamps that file', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    write('accelerationist.json', [{ id: 'acc-beliefs-009', children: ['acc-beliefs-001'] }], { last_modified: '2000-01-01' });
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'acc-beliefs-009' })).toEqual({ success: true });
    expect(read('accelerationist.json').nodes[0].children).toEqual(['acc-beliefs-001', 'saf-beliefs-001']);
    expect(read('accelerationist.json').last_modified).toBe(today());
  });

  it('a situation can be the parent of a camp node, and a camp node of a situation', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    write('situations.json', [{ id: 'sit-001' }]);
    io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'sit-001' });
    expect(read('situations.json').nodes[0].children).toEqual(['saf-beliefs-001']);
    io.updateNodeFields(topic, 'sit-001', { parent_id: 'saf-beliefs-001' });
    expect(read('safetyist.json').nodes[0].children).toEqual(['sit-001']);
  });

  it('a parent whose prefix is no camp is set on the child and changes no other file', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'zzz-beliefs-001' })).toEqual({ success: true });
    expect(read('safetyist.json').nodes[0].parent_id).toBe('zzz-beliefs-001');
    expect(fs.readdirSync(dir)).toEqual(['safetyist.json']);
  });
});

describe('updateNodeFields: refusals, field handling and parent bookkeeping (gate survivors)', () => {
  it('refuses a field outside the allowed set with the exact message, and writes nothing', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }], { last_modified: '2000-01-01' });
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { label: 'x' })).toEqual({ success: false, error: 'Field "label" is not in the allowed update set' });
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { source_refs: ['a'], children: [] })).toEqual({ success: false, error: 'Field "children" is not in the allowed update set' });
    expect(read('safetyist.json')).toEqual({ nodes: [{ id: 'saf-beliefs-001' }], last_modified: '2000-01-01' });
  });

  it('accepts exactly the five allowed fields', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    const fields = { source_refs: ['a'], parent_relationship: 'is_a', parent_rationale: 'why', graph_attributes: { k: 1 } };
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', fields)).toEqual({ success: true });
    expect(read('safetyist.json').nodes[0]).toEqual({ id: 'saf-beliefs-001', ...fields });
  });

  it('refuses a file whose nodes is not an array, naming the guard', () => {
    tfs.writeFileSync(path.join(dir, 'skeptic.json'), '{"nodes": 3}', 'utf8');
    expect(io.updateNodeFields(topic, 'skp-beliefs-001', { source_refs: ['a'] })).toEqual({ success: false, error: 'No nodes array in taxonomy file' });
    tfs.writeFileSync(path.join(dir, 'skeptic.json'), '{}', 'utf8');
    expect(io.updateNodeFields(topic, 'skp-beliefs-001', { source_refs: ['a'] })).toEqual({ success: false, error: 'No nodes array in taxonomy file' });
  });

  it('replaces source_refs that is not an array, and starts from empty when the stored one is not an array', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001', source_refs: 'old' }]);
    io.updateNodeFields(topic, 'saf-beliefs-001', { source_refs: ['a', 'a'] });
    expect(read('safetyist.json').nodes[0].source_refs).toEqual(['a']);
    io.updateNodeFields(topic, 'saf-beliefs-001', { source_refs: 'plain' });
    expect(read('safetyist.json').nodes[0].source_refs).toBe('plain');
  });

  it('a falsy parent_id is set on the node and touches no parent', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001', parent_id: 'saf-beliefs-002' }, { id: 'saf-beliefs-002' }]);
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: '' })).toEqual({ success: true });
    expect(read('safetyist.json').nodes).toEqual([{ id: 'saf-beliefs-001', parent_id: '' }, { id: 'saf-beliefs-002' }]);
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: null })).toEqual({ success: true });
    expect(read('safetyist.json').nodes[1]).toEqual({ id: 'saf-beliefs-002' });
  });

  it('a same-file parent that is not there leaves the file as it is apart from the node', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'saf-beliefs-099' })).toEqual({ success: true });
    expect(read('safetyist.json').nodes).toEqual([{ id: 'saf-beliefs-001', parent_id: 'saf-beliefs-099' }]);
  });

  it('a same-file parent with children that is not an array gets a fresh array', () => {
    write('skeptic.json', [{ id: 'skp-beliefs-001', children: 'x' }, { id: 'skp-beliefs-002' }]);
    io.updateNodeFields(topic, 'skp-beliefs-002', { parent_id: 'skp-beliefs-001' });
    expect(read('skeptic.json').nodes[0].children).toEqual(['skp-beliefs-002']);
  });

  it('a cross-file parent without a children array gets one; one that already lists the child is not doubled', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    write('accelerationist.json', [{ id: 'acc-beliefs-009' }], { last_modified: '2000-01-01' });
    io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'acc-beliefs-009' });
    io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'acc-beliefs-009' });
    expect(read('accelerationist.json').nodes[0].children).toEqual(['saf-beliefs-001']);
    expect(read('accelerationist.json').last_modified).toBe(today());
  });

  it('a cross-file parent that is missing, or whose file is missing or has no nodes, leaves that file alone', () => {
    write('safetyist.json', [{ id: 'saf-beliefs-001' }]);
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'acc-beliefs-009' })).toEqual({ success: true });
    expect(fs.existsSync(path.join(dir, 'accelerationist.json'))).toBe(false);
    write('accelerationist.json', [{ id: 'acc-beliefs-001' }], { last_modified: '2000-01-01' });
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'acc-beliefs-009' })).toEqual({ success: true });
    expect(read('accelerationist.json')).toEqual({ nodes: [{ id: 'acc-beliefs-001' }], last_modified: '2000-01-01' });
    tfs.writeFileSync(path.join(dir, 'accelerationist.json'), '{"last_modified":"2000-01-01"}', 'utf8');
    expect(io.updateNodeFields(topic, 'saf-beliefs-001', { parent_id: 'acc-beliefs-009' })).toEqual({ success: true });
  });

  it('a pov that is an Object.prototype key is an unknown pov (it used to crash in path.join)', () => {
    expect(io.addTaxonomyNode(topic, req('constructor', 'Beliefs'))).toMatchObject({ success: false, error: 'Unknown POV: constructor' });
    expect(io.addTaxonomyNode(topic, req('toString', 'Beliefs'))).toMatchObject({ success: false, error: 'Unknown POV: toString' });
    expect(io.getNodesByPovCategory(topic, 'constructor')).toEqual([]);
    expect(io.getNodesByPovCategory(topic, '__proto__')).toEqual([]);
  });
});

describe('getNodesByPovCategory', () => {
  it.each([
    ['accelerationist', 'accelerationist.json'],
    ['safetyist', 'safetyist.json'],
    ['skeptic', 'skeptic.json'],
    ['situations', 'situations.json'],
  ])('%s reads %s and filters by category', (pov, file) => {
    write(file, [{ id: 'a', category: 'Beliefs' }, { id: 'b', category: 'Desires' }]);
    expect(io.getNodesByPovCategory(topic, pov)).toEqual([{ id: 'a', category: 'Beliefs' }, { id: 'b', category: 'Desires' }]);
    expect(io.getNodesByPovCategory(topic, pov, 'Desires')).toEqual([{ id: 'b', category: 'Desires' }]);
  });

  it('an unknown pov, a missing file and a file without nodes give an empty list', () => {
    expect(io.getNodesByPovCategory(topic, 'zzz')).toEqual([]);
    expect(io.getNodesByPovCategory(topic, 'skeptic')).toEqual([]);
    tfs.writeFileSync(path.join(dir, 'skeptic.json'), '{"nodes": 3}', 'utf8');
    expect(io.getNodesByPovCategory(topic, 'skeptic')).toEqual([]);
  });
});
