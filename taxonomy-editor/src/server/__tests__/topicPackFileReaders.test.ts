// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { createTopicContext } from '../../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../../lib/topic/schema.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';
import {
  readConflictsWithVersionFor, readConflictClustersWithVersionFor, readAggregatedCruxesWithVersionFor, readLineageCategoriesFor,
  readPolicyRegistryFor, readLineageEnrichmentsFor, isDataAvailableFor, PACK_FIXED_PATHS,
} from '../storage/topicPackFileReaders.js';

const M = BUILTIN_AI_MANIFEST as TopicManifest;
const ctxOf = (id: string, root: string, taxonomyDir: string, policy = true) =>
  createTopicContext({ ...M, topic: { ...M.topic, id, taxonomyDir }, modules: { ...M.modules, policyActions: policy ? M.modules.policyActions : { enabled: false } } } as TopicManifest, { packRoot: root });

function backendOf(files: Record<string, string>, versioned = true) {
  const reads: Array<{ p: string; opts?: { ref?: string; optional?: boolean } }> = [];
  const b = {
    reads,
    readFile: vi.fn(async (p: string, opts?: { ref?: string; optional?: boolean }) => { reads.push({ p, opts }); return p in files ? files[p] as string : null; }),
    listDirectory: vi.fn(async (d: string) => Object.keys(files).filter((f) => f.startsWith(`${d}/`)).map((f) => f.slice(d.length + 1))),
    ...(versioned ? { readFileWithVersion: vi.fn(async (p: string, opts?: { ref?: string }) => { reads.push({ p, opts }); return p in files ? { content: files[p] as string, version: `v:${p.split('/').pop()}` } : null; }) } : {}),
  };
  return b;
}

const A = '/data/alpha'; const B = '/data/beta';
const a = ctxOf('alpha', A, 'taxonomy/Origin');
const b = ctxOf('beta', B, 'taxonomy/data');
const files = (root: string, dir: string, who: string): Record<string, string> => ({
  [`${root}/conflicts/conflicts.json`]: JSON.stringify({ conflicts: [{ claim_id: `c-${who}` }] }),
  [`${root}/conflicts/_conflict-clusters.json`]: JSON.stringify({ who }),
  [`${root}/${dir}/aggregated-cruxes.json`]: JSON.stringify({ who }),
  [`${root}/${dir}/lineage_categories.json`]: JSON.stringify({ who }),
  [`${root}/${dir}/policy_actions.json`]: JSON.stringify({ policies: [{ who }] }),
  [`${root}/${dir}/accelerationist.json`]: '{}',
  [`${root}/${dir}/embeddings.json`]: '{}',
  [`${root}/calibration/core/lineage-enrichments.json`]: JSON.stringify({ L1: { category: 'cat', description: `desc-${who}`, url: 'https://x.example/' } }),
});
const sa: TopicReadScope = { backend: backendOf(files(A, 'taxonomy/Origin', 'alpha')), ctx: a };
const sb: TopicReadScope = { backend: backendOf(files(B, 'taxonomy/data', 'beta')), ctx: b };

describe('topic pack file readers (t/2172 PR4b-1)', () => {
  it('each reader answers from ITS topic\'s pack and backend, with the file\'s version', async () => {
    expect(await readConflictsWithVersionFor(sa)).toEqual({ conflicts: [{ claim_id: 'c-alpha' }], version: 'v:conflicts.json' });
    expect(await readConflictsWithVersionFor(sb)).toEqual({ conflicts: [{ claim_id: 'c-beta' }], version: 'v:conflicts.json' });
    expect(await readConflictClustersWithVersionFor(sb)).toEqual({ data: { who: 'beta' }, version: 'v:_conflict-clusters.json' });
    expect(await readAggregatedCruxesWithVersionFor(sa)).toEqual({ data: { who: 'alpha' }, version: 'v:aggregated-cruxes.json' });
    expect(await readLineageCategoriesFor(sb)).toEqual({ who: 'beta' });
    expect(await readPolicyRegistryFor(sa)).toEqual({ policies: [{ who: 'alpha' }] });
    expect(await readLineageEnrichmentsFor(sb)).toEqual({ L1: { label: 'L1', summary: 'desc-beta', example: '', frequency: 'Category: cat', links: [{ label: 'Reference', url: 'https://x.example/' }] } });
    expect(await isDataAvailableFor(sa)).toBe(true);
    const alphaReads = (sa.backend as ReturnType<typeof backendOf>).reads.map((r) => r.p);
    const betaReads = (sb.backend as ReturnType<typeof backendOf>).reads.map((r) => r.p);
    expect(alphaReads.every((p) => p.startsWith(`${A}/`))).toBe(true);
    expect(betaReads.every((p) => p.startsWith(`${B}/`))).toBe(true);
  });

  it('pipeline files are pinned to the base branch; the enrichments (written through the session) are not', async () => {
    const be = backendOf(files(A, 'taxonomy/Origin', 'alpha'));
    const s: TopicReadScope = { backend: be, ctx: a };
    await readConflictClustersWithVersionFor(s); await readLineageCategoriesFor(s); await readLineageEnrichmentsFor(s); await readAggregatedCruxesWithVersionFor(s);
    const opts = (name: string) => be.reads.find((r) => r.p.endsWith(name))?.opts;
    expect(opts('_conflict-clusters.json')).toEqual({ ref: BASE_BRANCH_REF });
    expect(opts('lineage_categories.json')).toEqual({ ref: BASE_BRANCH_REF });
    expect(opts('lineage-enrichments.json')).toEqual({ optional: true });
    expect(opts('aggregated-cruxes.json')).toBeUndefined();
  });

  it('absent files: null, an empty list or {} as the fileIO readers answer, and a backend with no versions answers the empty version', async () => {
    const empty: TopicReadScope = { backend: backendOf({}), ctx: a };
    expect(await readConflictsWithVersionFor(empty)).toEqual({ conflicts: [], version: '' });
    expect(await readConflictClustersWithVersionFor(empty)).toBeNull();
    expect(await readAggregatedCruxesWithVersionFor(empty)).toBeNull();
    expect(await readLineageCategoriesFor(empty)).toBeNull();
    expect(await readPolicyRegistryFor(empty)).toBeNull();
    expect(await readLineageEnrichmentsFor(empty)).toEqual({});
    expect(await isDataAvailableFor(empty)).toBe(false);
    const plain: TopicReadScope = { backend: backendOf(files(A, 'taxonomy/Origin', 'alpha'), false), ctx: a };
    expect(await readConflictsWithVersionFor(plain)).toEqual({ conflicts: [{ claim_id: 'c-alpha' }], version: '' });
    expect(await readAggregatedCruxesWithVersionFor(plain)).toEqual({ data: { who: 'alpha' }, version: '' });
  });

  it('a PRESENT file that cannot be read or parsed is an error (pack_file_unreadable, 500) with no path in it; an absent one is empty (PA t/2172#18 condition 2)', async () => {
    const bad = (name: string) => ({ [`${A}/${name}`]: '{nope' });
    const at = (extra: Record<string, string>): TopicReadScope => ({ backend: backendOf(extra), ctx: a });
    const failing = [
      readConflictsWithVersionFor(at(bad('conflicts/conflicts.json'))),
      readConflictClustersWithVersionFor(at(bad('conflicts/_conflict-clusters.json'))),
      readAggregatedCruxesWithVersionFor(at(bad('taxonomy/Origin/aggregated-cruxes.json'))),
      readLineageCategoriesFor(at(bad('taxonomy/Origin/lineage_categories.json'))),
      readPolicyRegistryFor(at(bad('taxonomy/Origin/policy_actions.json'))),
      readLineageEnrichmentsFor(at(bad('calibration/core/lineage-enrichments.json'))),
    ];
    for (const p of failing) {
      const e = await p.catch((x: Error) => x) as Error & { code?: string; httpStatus?: number; problem?: string };
      expect(e.code).toBe('pack_file_unreadable');
      expect(e.httpStatus).toBe(500);
      expect(JSON.stringify([e.message, e.problem])).not.toContain(A); // no path
    }
    // a read that THROWS (not just a parse) is the same error
    const throwing: TopicReadScope = { backend: { readFile: vi.fn(async () => { throw new Error('EIO at /secret/path'); }) }, ctx: a };
    await expect(readLineageCategoriesFor(throwing)).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    // an odd but valid wrapper (no array) is an empty list, not an error
    expect(await readConflictsWithVersionFor(at({ [`${A}/conflicts/conflicts.json`]: '{"conflicts":"x"}' }))).toEqual({ conflicts: [], version: 'v:conflicts.json' });
  });

  it('the fixed paths are ONE exported table (a line each), and every read of a fixed file goes to exactly the path in the table', async () => {
    expect(Object.keys(PACK_FIXED_PATHS).sort()).toEqual(['aggregatedCruxes', 'conflictClusters', 'conflicts', 'lineageCategories', 'lineageEnrichments']);
    const be = backendOf(files(A, 'taxonomy/Origin', 'alpha'));
    const s: TopicReadScope = { backend: be, ctx: a };
    await readConflictsWithVersionFor(s); await readConflictClustersWithVersionFor(s); await readAggregatedCruxesWithVersionFor(s); await readLineageCategoriesFor(s); await readLineageEnrichmentsFor(s);
    const expected = Object.values(PACK_FIXED_PATHS).map((f) => (f.under === 'taxonomy' ? `${A}/taxonomy/Origin/${f.path}` : `${A}/${f.path}`)).sort();
    expect(be.reads.map((r) => r.p).sort()).toEqual(expected);
  });

  it('a topic with no policy module has no policy registry, and the data check ignores the embeddings and edges files', async () => {
    const noPolicy: TopicReadScope = { backend: backendOf(files(A, 'taxonomy/Origin', 'alpha')), ctx: ctxOf('alpha', A, 'taxonomy/Origin', false) };
    expect(await readPolicyRegistryFor(noPolicy)).toBeNull();
    const onlyDerived: TopicReadScope = { backend: backendOf({ [`${A}/taxonomy/Origin/embeddings.json`]: '{}', [`${A}/taxonomy/Origin/edges.json`]: '{}' }), ctx: a };
    expect(await isDataAvailableFor(onlyDerived)).toBe(false);
    const thrower: TopicReadScope = { backend: { readFile: vi.fn(), listDirectory: vi.fn(async () => { throw new Error('boom'); }) }, ctx: a };
    await expect(isDataAvailableFor(thrower)).rejects.toMatchObject({ code: 'pack_file_unreadable' }); // a folder that cannot be listed is not 'no data'
  });
});
