// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1124 (pilot, packet f5808ec69510): characterization of fileIO's private buildNodeToPoliciesMap on the ORIGINAL code, before
// the refactor. It is private, so it is observed through buildPolicySourceIndex: the node → policy-ids map it returns decides
// which policies each node's source references are joined to. Real POV files and policy_actions.json are written to a temp
// data root; only the node→source index is mocked (it is a separate module with its own tests).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ index: {} as Record<string, Array<Record<string, unknown>>> }));
vi.mock('../storage/nodeSourceIndex.js', async (orig) => ({
  ...(await orig<typeof import('../storage/nodeSourceIndex.js')>()),
  buildNodeSourceIndex: async () => h.index,
}));

import { buildPolicySourceIndex } from '../storage/fileIO.js';

let dataRoot: string;
let sourcesRoot: string;
let taxDir: string;

const writePov = (pov: string, nodes: unknown): void => { fs.writeFileSync(path.join(taxDir, `${pov}.json`), JSON.stringify(nodes === undefined ? {} : { nodes })); };
const writeRegistry = (ids: string[]): void => { fs.writeFileSync(path.join(taxDir, 'policy_actions.json'), JSON.stringify({ policies: ids.map(id => ({ id })) })); };
const ref = (docId: string, pov: string) => ({ docId, title: `T-${docId}`, datePublished: '2026-01-01', stance: 'supports', pov });
const withActions = (id: string, policyIds: Array<string | undefined>) => ({ id, graph_attributes: { policy_actions: policyIds.map(policy_id => ({ policy_id })) } });
const cites = (result: Record<string, Array<{ docId: string; nodeId: string }>>, pol: string) => result[pol].map(r => `${r.nodeId}:${r.docId}`);

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1124-bntpm-data-'));
  sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 't1124-bntpm-src-'));
  taxDir = path.join(dataRoot, 'taxonomy', 'Origin');
  fs.mkdirSync(taxDir, { recursive: true });
  process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
  h.index = {};
  writeRegistry(['pol-1', 'pol-2', 'pol-unused']);
});
afterEach(() => {
  fs.rmSync(dataRoot, { recursive: true, force: true });
  fs.rmSync(sourcesRoot, { recursive: true, force: true });
  delete process.env.AI_TRIAD_DATA_ROOT;
  delete process.env.AI_TRIAD_SOURCES_ROOT;
});

describe('buildNodeToPoliciesMap through buildPolicySourceIndex (t/1124)', () => {
  it('maps each node to the policies in its graph_attributes.policy_actions and joins the node\'s source refs to them', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-1', 'pol-2'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist'), ref('d2', 'accelerationist')] };
    const result = await buildPolicySourceIndex();
    expect(cites(result, 'pol-1')).toEqual(['acc-beliefs-001:d1', 'acc-beliefs-001:d2']);
    expect(cites(result, 'pol-2')).toEqual(['acc-beliefs-001:d1', 'acc-beliefs-001:d2']);
    expect(result['pol-unused']).toEqual([]);
  });

  it('a policy cited by nodes of several POVs collects them in POV order (accelerationist, safetyist, skeptic)', async () => {
    writePov('skeptic', [withActions('skp-beliefs-001', ['pol-1'])]);
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-1'])]);
    writePov('safetyist', [withActions('saf-beliefs-001', ['pol-1'])]);
    h.index = { 'acc-beliefs-001': [ref('a', 'accelerationist')], 'saf-beliefs-001': [ref('s', 'safetyist')], 'skp-beliefs-001': [ref('k', 'skeptic')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['acc-beliefs-001:a', 'saf-beliefs-001:s', 'skp-beliefs-001:k']);
  });

  it('nodes in one file keep their file order', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-002', ['pol-1']), withActions('acc-beliefs-001', ['pol-1'])]);
    h.index = { 'acc-beliefs-001': [ref('a1', 'accelerationist')], 'acc-beliefs-002': [ref('a2', 'accelerationist')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['acc-beliefs-002:a2', 'acc-beliefs-001:a1']);
  });

  it('a node with no graph_attributes, or no policy_actions, contributes nothing', async () => {
    writePov('accelerationist', [{ id: 'acc-beliefs-001' }, { id: 'acc-beliefs-002', graph_attributes: {} }, withActions('acc-beliefs-003', ['pol-1'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist')], 'acc-beliefs-002': [ref('d2', 'accelerationist')], 'acc-beliefs-003': [ref('d3', 'accelerationist')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['acc-beliefs-003:d3']);
  });

  it('an action without a policy_id (missing or empty) is skipped, the others on the same node still count', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', [undefined, '', 'pol-2'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist')] };
    const result = await buildPolicySourceIndex();
    expect(Object.keys(result).sort()).toEqual(['pol-1', 'pol-2', 'pol-unused']);
    expect(cites(result, 'pol-2')).toEqual(['acc-beliefs-001:d1']);
    expect(result['pol-1']).toEqual([]);
  });

  it('a node that lists the same policy twice is joined twice', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-1', 'pol-1'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['acc-beliefs-001:d1', 'acc-beliefs-001:d1']);
  });

  it('a policy id missing from the registry still collects its references', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-ghost'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-ghost')).toEqual(['acc-beliefs-001:d1']);
  });

  it('a node with policies but no source refs adds nothing', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-1'])]);
    h.index = {};
    expect((await buildPolicySourceIndex())['pol-1']).toEqual([]);
  });

  it('an unreadable POV file (missing) is skipped and the other POVs are still read', async () => {
    writePov('safetyist', [withActions('saf-beliefs-001', ['pol-1'])]); // accelerationist.json and skeptic.json do not exist
    h.index = { 'saf-beliefs-001': [ref('s', 'safetyist')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['saf-beliefs-001:s']);
  });

  it('a corrupt POV file is skipped too', async () => {
    fs.writeFileSync(path.join(taxDir, 'accelerationist.json'), '{not json');
    writePov('skeptic', [withActions('skp-beliefs-001', ['pol-1'])]);
    h.index = { 'skp-beliefs-001': [ref('k', 'skeptic')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['skp-beliefs-001:k']);
  });

  it('a POV file with no nodes array is skipped without stopping the loop', async () => {
    writePov('accelerationist', undefined);
    writePov('safetyist', [withActions('saf-beliefs-001', ['pol-2'])]);
    h.index = { 'saf-beliefs-001': [ref('s', 'safetyist')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-2')).toEqual(['saf-beliefs-001:s']);
  });

  it('a file whose nodes is null is skipped like a missing one', async () => {
    fs.writeFileSync(path.join(taxDir, 'accelerationist.json'), 'null');
    writePov('skeptic', [withActions('skp-beliefs-001', ['pol-1'])]);
    h.index = { 'skp-beliefs-001': [ref('k', 'skeptic')] };
    expect(cites(await buildPolicySourceIndex(), 'pol-1')).toEqual(['skp-beliefs-001:k']);
  });

  it('a node id repeated across files accumulates all its policies (the map is by node id)', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-1'])]);
    writePov('safetyist', [withActions('acc-beliefs-001', ['pol-2'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist')] };
    const result = await buildPolicySourceIndex();
    expect(cites(result, 'pol-1')).toEqual(['acc-beliefs-001:d1']);
    expect(cites(result, 'pol-2')).toEqual(['acc-beliefs-001:d1']);
  });

  it('the joined entries carry the ref fields, the ingest-date fallback, and the node id and pov', async () => {
    writePov('accelerationist', [withActions('acc-beliefs-001', ['pol-1'])]);
    h.index = { 'acc-beliefs-001': [ref('d1', 'accelerationist')] };
    expect((await buildPolicySourceIndex())['pol-1']).toEqual([{
      docId: 'd1', title: 'T-d1', dateIngested: '2026-01-01', sourceTime: '', stance: 'supports', nodeId: 'acc-beliefs-001', pov: 'accelerationist',
    }]);
  });
});
