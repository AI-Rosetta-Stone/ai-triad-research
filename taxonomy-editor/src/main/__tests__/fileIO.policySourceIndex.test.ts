// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1971 (RefactorerComplex gate on #6876): buildPolicySourceIndexFor(ctx) scans the camp files the TOPIC CONTEXT names for
// policy references (situations excluded), and the deprecated buildPolicySourceIndex() is exactly the For(BUILTIN_AI_CONTEXT)
// call. Runs against a throwaway data root, like fileIO.canonicalDocId.test.ts.

import fs from 'fs';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const H = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  const root = `${base}/policysrcidx-${process.pid}-${Date.now()}`;
  process.env.AI_TRIAD_DATA_ROOT = root;
  return { root };
});
const tfs = guardedFs(H.root); // t/2240: every fixture write and delete is refused outside this test's temp root

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../../lib/topic/index.js';
import { buildPolicySourceIndexFor, getActiveTaxonomyDirPath } from '../fileIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

let taxDir: string;
const writeJson = (dir: string, name: string, body: unknown): void => { tfs.mkdirSync(dir, { recursive: true }); tfs.writeFileSync(path.join(dir, name), JSON.stringify(body)); };
const node = (id: string, policy: string) => ({ id, graph_attributes: { policy_actions: [{ policy_id: policy }] } });

beforeEach(() => {
  taxDir = getActiveTaxonomyDirPath();
  tfs.rmSync(H.root, { recursive: true, force: true });
  writeJson(taxDir, 'policy_actions.json', { policies: [{ id: 'pol-001' }, { id: 'pol-002' }] });
  writeJson(path.join(H.root, 'summaries'), 'doc-1.json', {
    pov_summaries: { safetyist: { key_points: [{ taxonomy_node_id: 'saf-beliefs-001', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' }] } },
  });
  writeJson(path.join(H.root, 'summaries'), 'doc-2.json', {
    pov_summaries: { safetyist: { key_points: [{ taxonomy_node_id: 'sit-001', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' }] } },
  });
});
afterEach(() => { tfs.rmSync(H.root, { recursive: true, force: true }); });

const swapped = createTopicContext({
  ...BUILTIN_AI_MANIFEST,
  camps: [BUILTIN_AI_MANIFEST.camps[0], { ...BUILTIN_AI_MANIFEST.camps[1], taxonomyFile: 'safety-v2.json' }, BUILTIN_AI_MANIFEST.camps[2]],
} as unknown as TopicManifest, { packRoot: '<test>' });

describe('buildPolicySourceIndexFor follows the context (t/1971)', () => {
  it("reads the renamed camp file the context names, and finds the source of a node that references a policy", () => {
    writeJson(taxDir, 'safety-v2.json', { nodes: [node('saf-beliefs-001', 'pol-001')] });
    const idx = buildPolicySourceIndexFor(swapped);
    expect(idx['pol-001']).toHaveLength(1);
    expect(idx['pol-001'][0]).toMatchObject({ docId: 'doc-1', nodeId: 'saf-beliefs-001', stance: 'supports' });
    expect(idx['pol-002']).toEqual([]);
  });

  it('a merged policy is not listed, and a node naming it counts under the kept one, once (t/3252)', () => {
    writeJson(taxDir, 'policy_actions.json', { policies: [
      { id: 'pol-001' }, { id: 'pol-002', status: 'merged', merged_into: 'pol-001' }, { id: 'pol-003', status: 'archived' },
    ] });
    const both = { id: 'saf-beliefs-001', graph_attributes: { policy_actions: [{ policy_id: 'pol-001' }, { policy_id: 'pol-002' }] } };
    writeJson(taxDir, 'safety-v2.json', { nodes: [both] });
    const idx = buildPolicySourceIndexFor(swapped);
    expect(Object.keys(idx)).toEqual(['pol-001']);
    expect(idx['pol-001']).toHaveLength(1);
  });

  it('the built-in context does not see that file: a context that names another file gives another answer', () => {
    writeJson(taxDir, 'safety-v2.json', { nodes: [node('saf-beliefs-001', 'pol-001')] });
    expect(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT)['pol-001']).toEqual([]);
  });

  it("scans the camps in the context's declared order, which shows in the order of a policy's sources", () => {
    writeJson(taxDir, 'accelerationist.json', { nodes: [node('acc-beliefs-001', 'pol-001')] });
    writeJson(taxDir, 'skeptic.json', { nodes: [node('skp-beliefs-001', 'pol-001')] });
    writeJson(path.join(H.root, 'summaries'), 'doc-3.json', {
      pov_summaries: { skeptic: { key_points: [
        { taxonomy_node_id: 'acc-beliefs-001', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' },
        { taxonomy_node_id: 'skp-beliefs-001', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' },
      ] } },
    });
    const reordered = createTopicContext({
      ...BUILTIN_AI_MANIFEST, camps: [BUILTIN_AI_MANIFEST.camps[2], BUILTIN_AI_MANIFEST.camps[1], BUILTIN_AI_MANIFEST.camps[0]],
    } as unknown as TopicManifest, { packRoot: '<test>' });
    const nodesOf = (idx: ReturnType<typeof buildPolicySourceIndexFor>) => idx['pol-001'].map((r) => r.nodeId);
    expect(nodesOf(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT))).toEqual(['acc-beliefs-001', 'skp-beliefs-001']);
    expect(nodesOf(buildPolicySourceIndexFor(reordered))).toEqual(['skp-beliefs-001', 'acc-beliefs-001']);
  });

  it('a node without policy_actions is skipped and the later nodes of that file still count', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [{ id: 'saf-desires-001' }, { id: 'saf-beliefs-009', graph_attributes: {} }, node('saf-beliefs-001', 'pol-001')] });
    const idx = buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT);
    expect(idx['pol-001']).toHaveLength(1);
    expect(idx['pol-001'][0].nodeId).toBe('saf-beliefs-001');
  });

  it('a node that has policies but no sources adds nothing and does not throw (other nodes still map)', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [node('saf-desires-777', 'pol-002'), node('saf-beliefs-001', 'pol-001')] });
    let idx: ReturnType<typeof buildPolicySourceIndexFor> = {};
    expect(() => { idx = buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT); }).not.toThrow();
    expect(idx['pol-002']).toEqual([]);
    expect(idx['pol-001']).toHaveLength(1);
  });

  it('a node that names a policy id the registry does not list is indexed under that id, as it always was', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [node('saf-beliefs-001', 'pol-404')] });
    const idx = buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT);
    expect(Object.keys(idx).sort()).toEqual(['pol-001', 'pol-002', 'pol-404']);
    expect(idx['pol-404']).toHaveLength(1);
    expect(idx['pol-404'][0]).toMatchObject({ docId: 'doc-1', nodeId: 'saf-beliefs-001' });
  });

  it('an action without a policy_id (missing or empty) maps nothing, under no key', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [{ id: 'saf-beliefs-001', graph_attributes: { policy_actions: [{}, { policy_id: '' }, { policy_id: 'pol-002' }] } }] });
    const idx = buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT);
    expect(Object.keys(idx).sort()).toEqual(['pol-001', 'pol-002']);
    expect(idx['pol-002']).toHaveLength(1);
    expect(Object.keys(idx)).not.toContain('undefined');
    expect(Object.keys(idx)).not.toContain('');
  });

  it('situations are not scanned: a situation node that references a policy adds nothing', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [] });
    writeJson(taxDir, 'situations.json', { nodes: [node('sit-001', 'pol-002')] });
    expect(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT)['pol-002']).toEqual([]);
  });

  it('without a policy registry the index is empty', () => {
    tfs.rmSync(path.join(taxDir, 'policy_actions.json'));
    expect(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT)).toEqual({});
  });
});
