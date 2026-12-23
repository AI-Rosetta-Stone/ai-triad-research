// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// aipack-exempt: the file system or data root is mocked; the AI data is not read

// t/2678: the CLI passes its sources root to the REAL evidence/canonical readers. Model, index and runner
// collaborators are cut away; the mocked mapNode asks the evidence reader built by main for a real claim.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  repoRoot: '',
  dataRoot: '',
  sourcesRoot: '',
  node: { id: 'n1' },
  claim: undefined as unknown,
  evidence: undefined as unknown,
}));

vi.mock('../taxonomyLoader.js', () => ({
  resolveRepoRoot: () => h.repoRoot,
  resolveDataRoot: () => h.dataRoot,
  loadTaxonomy: () => ({}),
}));
vi.mock('../../claims/claimIndex.js', () => ({ loadClaimIndex: () => ({}) }));
vi.mock('../../embeddings/onnxEmbedding.js', () => ({ computeEmbedding: vi.fn() }));
vi.mock('../../ai-client/usageRegistry.js', () => ({
  getUsage: () => ({ model: 'gemini-3.1-pro-preview' }),
  callByUsage: vi.fn(),
}));
vi.mock('../../ai-client/registry.js', () => ({
  loadModelRegistry: () => ({}),
  resolvePricingKey: () => 'test-price',
  estimateCost: vi.fn(),
}));
vi.mock('./inputs.js', () => ({
  checkFamilyFromRecords: () => ['gemini-3.5-flash-lite'],
  relationNodesOf: () => [h.node],
  selectNodes: vi.fn(),
}));
vi.mock('./map.js', () => ({
  mapNode: async (_node: unknown, deps: { evidenceFor: (claim: unknown) => Promise<unknown> }) => {
    h.evidence = await deps.evidenceFor(h.claim);
    return {};
  },
}));
vi.mock('./runner.js', () => ({
  makePricedRelationCall: () => vi.fn(),
  runNodes: async (nodes: readonly unknown[], deps: { mapNode: (node: unknown) => Promise<unknown> }) => {
    await deps.mapNode(nodes[0]);
    return { stopped: null, perNode: [] };
  },
  summaryJson: () => '',
}));

import { main } from './claimMappingCli.js';

const DOC = 'doc-a';
const RUN = 'run-1';
const TEXT = 'Alpha evidence.';
const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
let priorSourcesRoot: string | undefined;

describe('claimMappingCli sources-root wiring (t/2678)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    priorSourcesRoot = process.env.AI_TRIAD_SOURCES_ROOT;
    h.repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-cli-repo-'));
    h.dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-cli-data-'));
    h.sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-cli-sources-'));
    h.evidence = undefined;

    const currentDir = path.join(h.dataRoot, 'claims', 'v2', DOC);
    fs.mkdirSync(currentDir, { recursive: true });
    fs.writeFileSync(path.join(currentDir, 'current.json'), JSON.stringify({ run_id: RUN }));
    fs.mkdirSync(path.join(h.dataRoot, 'cache', 'claim-index', 'test'), { recursive: true });
    const canonicalDir = path.join(h.sourcesRoot, DOC, 'derived', RUN);
    fs.mkdirSync(canonicalDir, { recursive: true });
    fs.writeFileSync(path.join(canonicalDir, 'canonical.txt'), TEXT);
    // Deliberately no canonical.txt anywhere under dataRoot.

    h.claim = {
      claimId: 'c1', docId: DOC,
      evidence: [{ segmentId: 's1', start: 0, end: TEXT.length, textSha256: sha256(TEXT) }],
    };
    process.env.AI_TRIAD_SOURCES_ROOT = h.sourcesRoot;
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    if (priorSourcesRoot === undefined) delete process.env.AI_TRIAD_SOURCES_ROOT;
    else process.env.AI_TRIAD_SOURCES_ROOT = priorSourcesRoot;
    for (const root of [h.repoRoot, h.dataRoot, h.sourcesRoot]) fs.rmSync(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('passes AI_TRIAD_SOURCES_ROOT through main to the real evidence reader', async () => {
    await expect(main(['--node', 'n1'])).resolves.toBe(0);
    expect(h.evidence).toEqual([{ id: 's1', text: TEXT }]);
  });

  it('uses .aitriad.json sources_root when the environment variable is absent', async () => {
    delete process.env.AI_TRIAD_SOURCES_ROOT;
    fs.writeFileSync(path.join(h.repoRoot, '.aitriad.json'), JSON.stringify({ sources_root: path.relative(h.repoRoot, h.sourcesRoot) }));
    await expect(main(['--node', 'n1'])).resolves.toBe(0);
    expect(h.evidence).toEqual([{ id: 's1', text: TEXT }]);
  });

  it('keeps sources optional when neither setting is present', async () => {
    delete process.env.AI_TRIAD_SOURCES_ROOT;
    await expect(main(['--node', 'n1'])).rejects.toThrow(/No canonical.txt/);
  });
});
