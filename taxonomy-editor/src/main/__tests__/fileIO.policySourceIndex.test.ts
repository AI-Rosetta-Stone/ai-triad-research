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

vi.mock('electron', () => ({ app: { getAppPath: () => process.cwd(), isPackaged: false } }));

import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../../../../lib/topic/index.js';
import { buildPolicySourceIndex, buildPolicySourceIndexFor, getActiveTaxonomyDirPath } from '../fileIO.js';

let taxDir: string;
const writeJson = (dir: string, name: string, body: unknown): void => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), JSON.stringify(body)); };
const node = (id: string, policy: string) => ({ id, graph_attributes: { policy_actions: [{ policy_id: policy }] } });

beforeEach(() => {
  taxDir = getActiveTaxonomyDirPath();
  fs.rmSync(H.root, { recursive: true, force: true });
  writeJson(taxDir, 'policy_actions.json', { policies: [{ id: 'pol-001' }, { id: 'pol-002' }] });
  writeJson(path.join(H.root, 'summaries'), 'doc-1.json', {
    pov_summaries: { safetyist: { key_points: [{ taxonomy_node_id: 'saf-beliefs-001', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' }] } },
  });
  writeJson(path.join(H.root, 'summaries'), 'doc-2.json', {
    pov_summaries: { safetyist: { key_points: [{ taxonomy_node_id: 'sit-001', stance: 'supports', point: 'p', verbatim: 'v', excerpt_context: 'c' }] } },
  });
});
afterEach(() => { fs.rmSync(H.root, { recursive: true, force: true }); });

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

  it('situations are not scanned: a situation node that references a policy adds nothing', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [] });
    writeJson(taxDir, 'situations.json', { nodes: [node('sit-001', 'pol-002')] });
    expect(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT)['pol-002']).toEqual([]);
  });

  it('without a policy registry the index is empty', () => {
    fs.rmSync(path.join(taxDir, 'policy_actions.json'));
    expect(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT)).toEqual({});
  });
});

describe('buildPolicySourceIndex is exactly the built-in call (t/1971, @deprecated [topic-wrapper])', () => {
  it('returns what buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT) returns, and that is not empty', () => {
    writeJson(taxDir, 'safetyist.json', { nodes: [node('saf-beliefs-001', 'pol-001')] });
    const viaWrapper = buildPolicySourceIndex();
    expect(viaWrapper).toEqual(buildPolicySourceIndexFor(BUILTIN_AI_CONTEXT));
    expect(viaWrapper['pol-001']).toHaveLength(1);
    expect(viaWrapper['pol-001'][0]).toMatchObject({ docId: 'doc-1', nodeId: 'saf-beliefs-001' });
  });
});
