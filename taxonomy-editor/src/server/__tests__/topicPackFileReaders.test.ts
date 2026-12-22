// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const recorded = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (r: Record<string, unknown>) => { recorded.push(r); } }) }));
beforeEach(() => { recorded.length = 0; clearDuplicateOfMemoForTests(); });
import { createTopicContext } from '../../../../lib/topic/context.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';
import type { TopicManifest } from '../../../../lib/topic/schema.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';
import { clearDuplicateOfMemoForTests } from '../storage/sourceDuplicateOf.js';
import type { TopicReadScope } from '../storage/topicPackReaders.js';
import {
  readConflictsWithVersionFor, readConflictClustersWithVersionFor, readAggregatedCruxesWithVersionFor, readLineageCategoriesFor,
  readPolicyRegistryFor, readLineageEnrichmentsFor, isDataAvailableFor, PACK_FIXED_PATHS, loadSyntheticCorpusFor, loadDictionaryFor, loadColloquialTermsFor, readPackFileFor, resolveSourceDocumentFor, readSourceDocumentPdfFor, readSourceEvidenceIndexFor, readEmbeddingsFileFor, readContainerMentionsFor, readOrganizationsFor, readOrganizationEdgesFor, readEntitiesFor,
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
  [`${root}/${dir}/organizations.json`]: JSON.stringify({ organizations: [{ who }] }),
  [`${root}/${dir}/organization_edges.json`]: JSON.stringify({ edges: [{ who }] }),
  [`${root}/${dir}/entities.json`]: JSON.stringify({ entities: [{ who }] }),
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
    expect(Object.keys(PACK_FIXED_PATHS).sort()).toEqual(['aggregatedCruxes', 'conflictClusters', 'conflicts', 'dictionaryColloquial', 'dictionaryStandardized', 'embeddings', 'entities', 'entityMentions', 'lineageCategories', 'lineageEnrichments', 'organizationEdges', 'organizations', 'sourceEvidenceIndex', 'sourceIndex', 'sourcesFolder', 'sourcesIndex', 'syntheticCorpus']);
    const be = backendOf(files(A, 'taxonomy/Origin', 'alpha'));
    const s: TopicReadScope = { backend: be, ctx: a };
    await readConflictsWithVersionFor(s); await readConflictClustersWithVersionFor(s); await readAggregatedCruxesWithVersionFor(s); await readLineageCategoriesFor(s); await readLineageEnrichmentsFor(s);
    await readOrganizationsFor(s); await readOrganizationEdgesFor(s); await readEntitiesFor(s); await readSourceEvidenceIndexFor(s); await readEmbeddingsFileFor(s); await readContainerMentionsFor(s, 'c1'); await readPackFileFor(s, 'sourceIndex'); await readPackFileFor(s, 'sourcesIndex');
    const expected = Object.values(PACK_FIXED_PATHS).filter((f) => !f.path.includes('{prefix}') && !f.path.startsWith('dictionary/') && f.path !== 'sources').map((f) => (f.under === 'taxonomy' ? `${A}/taxonomy/Origin/${f.path}` : `${A}/${f.path}`)).sort();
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

describe('the strict registry readers (organizations, organization edges, entities)', () => {
  it('read their own topic files through readFileStrict, in the file shape, and answer null when absent', async () => {
    const strict = vi.fn(async (p: string) => (p in files(A, 'taxonomy/Origin', 'alpha') ? files(A, 'taxonomy/Origin', 'alpha')[p] as string : null));
    const s: TopicReadScope = { backend: { readFile: vi.fn(async () => { throw new Error('the lenient read must not be used'); }), readFileStrict: strict }, ctx: a };
    expect(await readOrganizationsFor(s)).toEqual({ organizations: [{ who: 'alpha' }] });
    expect(await readOrganizationEdgesFor(s)).toEqual([{ who: 'alpha' }]);
    expect(await readEntitiesFor(s)).toEqual([{ who: 'alpha' }]);
    expect(strict.mock.calls.every((c) => (c[0] as string).startsWith(`${A}/taxonomy/Origin/`))).toBe(true);
    const none: TopicReadScope = { backend: { readFile: vi.fn(), readFileStrict: async () => null }, ctx: a };
    expect(await readOrganizationsFor(none)).toBeNull();
    expect(await readOrganizationEdgesFor(none)).toBeNull();
    expect(await readEntitiesFor(none)).toBeNull();
  });
  it('a backend with no readFileStrict is read from the base branch; a file without the array is an empty list', async () => {
    const readFile = vi.fn(async () => '{}');
    const s: TopicReadScope = { backend: { readFile }, ctx: a };
    expect(await readOrganizationEdgesFor(s)).toEqual([]);
    expect(await readEntitiesFor(s)).toEqual([]);
    expect(readFile).toHaveBeenCalledWith(expect.stringContaining('organization_edges.json'), { ref: BASE_BRANCH_REF });
  });
  it('a transient backend failure is a 503 pack_file_unreadable (never "no organizations"); a parse failure is a 500', async () => {
    const transient = { kind: 'transient', reason: 'rate_limited' };
    const t: TopicReadScope = { backend: { readFile: vi.fn(), readFileStrict: async () => { throw transient; } }, ctx: a };
    for (const read of [readOrganizationsFor, readOrganizationEdgesFor, readEntitiesFor]) {
      await expect(read(t)).rejects.toMatchObject({ code: 'pack_file_unreadable', httpStatus: 503 });
    }
    const bad: TopicReadScope = { backend: { readFile: vi.fn(), readFileStrict: async () => '{nope' }, ctx: a };
    await expect(readEntitiesFor(bad)).rejects.toMatchObject({ code: 'pack_file_unreadable', httpStatus: 500 });
  });
});

describe('what a broken file leaves behind, and four guards Quality pinned (#7917)', () => {
  it('a present but unreadable or unparsable file records ONE system.error at level error with no file path in its message (condition 2), for the readers and for the folder listing', async () => {
    const bad: TopicReadScope = { backend: backendOf({ [`${A}/conflicts/_conflict-clusters.json`]: '{nope' }), ctx: a };
    await expect(readConflictClustersWithVersionFor(bad)).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ type: 'system.error', level: 'error' });
    expect(String(recorded[0]?.message)).not.toContain(A);
    recorded.length = 0;
    const cannotList: TopicReadScope = { backend: { readFile: vi.fn(), listDirectory: vi.fn(async () => { throw new Error('EIO'); }) }, ctx: a };
    await expect(isDataAvailableFor(cannotList)).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ type: 'system.error', level: 'error' });
    expect(String(recorded[0]?.message)).not.toContain(A);
  });

  it('an absent file records nothing', async () => {
    await readConflictClustersWithVersionFor({ backend: backendOf({}), ctx: a });
    expect(recorded).toEqual([]);
  });

  it('a folder with only non-JSON files (a README, a .gitkeep) is not data', async () => {
    const onlyOther: TopicReadScope = { backend: backendOf({ [`${A}/taxonomy/Origin/README.md`]: 'x', [`${A}/taxonomy/Origin/.gitkeep`]: '', [`${A}/taxonomy/Origin/embeddings.json`]: '{}' }), ctx: a };
    expect(await isDataAvailableFor(onlyOther)).toBe(false);
  });

  it('a backend with no versions still gets the base-branch pin and the optional flag', async () => {
    const be = backendOf(files(A, 'taxonomy/Origin', 'alpha'), false);
    const s: TopicReadScope = { backend: be, ctx: a };
    await readConflictClustersWithVersionFor(s); await readLineageCategoriesFor(s); await readLineageEnrichmentsFor(s);
    const opts = (name: string) => be.reads.find((r) => r.p.endsWith(name))?.opts;
    expect(opts('_conflict-clusters.json')).toEqual({ ref: BASE_BRANCH_REF });
    expect(opts('lineage_categories.json')).toEqual({ ref: BASE_BRANCH_REF });
    expect(opts('lineage-enrichments.json')).toEqual({ optional: true });
  });

  it('a topic with no policy module is never read: the backend is not asked for any file', async () => {
    const be = backendOf(files(A, 'taxonomy/Origin', 'alpha'));
    expect(await readPolicyRegistryFor({ backend: be, ctx: ctxOf('alpha', A, 'taxonomy/Origin', false) })).toBeNull();
    expect(be.readFile).not.toHaveBeenCalled();
    expect(be.readFileWithVersion).not.toHaveBeenCalled(); // the versioned read is the one a real backend would be handed `undefined` through
  });
});

describe('the synthetic corpus and the dictionary (t/2172 PR4b-2b)', () => {
  const CORPUS = `${A}/taxonomy/Origin/synthetic/corpus_acc.json`;
  const camp = a.camps[0] as { prefix: string };
  it('the corpus is read for a prefix of THIS topic only, pinned to the base branch, BOM stripped; another prefix and an absent file are null', async () => {
    const be = backendOf({ [CORPUS.replace('corpus_acc', `corpus_${camp.prefix}`)]: '﻿{"nodes":[1]}' });
    const s: TopicReadScope = { backend: be, ctx: a };
    expect(await loadSyntheticCorpusFor(s, camp.prefix)).toEqual({ nodes: [1] });
    expect(be.reads[0]?.opts).toEqual({ ref: BASE_BRANCH_REF });
    expect(await loadSyntheticCorpusFor(s, 'zzz')).toBeNull();
    expect(be.reads).toHaveLength(1); // a prefix that is not a camp of this topic is never read
    expect(await loadSyntheticCorpusFor({ backend: backendOf({}), ctx: a }, camp.prefix)).toBeNull();
  });
  it('a corpus that exists but cannot be parsed is pack_file_unreadable', async () => {
    const be = backendOf({ [`${A}/taxonomy/Origin/synthetic/corpus_${camp.prefix}.json`]: '{nope' });
    await expect(loadSyntheticCorpusFor({ backend: be, ctx: a }, camp.prefix)).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ level: 'error' });
  });
  it('the dictionary is the .json term files of the two folders of THIS pack; a missing folder is empty; a README is not a term', async () => {
    const be = backendOf({
      [`${A}/dictionary/standardized/t1.json`]: '{"term":"one"}', [`${A}/dictionary/standardized/README.md`]: 'x',
      [`${A}/dictionary/colloquial/c1.json`]: '{"term":"c"}', [`${B}/dictionary/standardized/other.json`]: '{"term":"beta"}',
    });
    expect(await loadDictionaryFor({ backend: be, ctx: a })).toEqual({ standardized: [{ term: 'one' }], colloquial: [{ term: 'c' }], lintViolations: [] });
    expect(await loadDictionaryFor({ backend: backendOf({}), ctx: a })).toEqual({ standardized: [], colloquial: [], lintViolations: [] });
    const enoent: TopicReadScope = { backend: { readFile: vi.fn(), listDirectory: vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }) }, ctx: a };
    expect(await loadDictionaryFor(enoent)).toEqual({ standardized: [], colloquial: [], lintViolations: [] });
  });
  it('the colloquial terms alone: only the colloquial folder is listed or read, per topic; same errors as the dictionary', async () => {
    const be = backendOf({ [`${A}/dictionary/standardized/t1.json`]: '{nope', [`${A}/dictionary/colloquial/c1.json`]: '{"term":"c"}', [`${B}/dictionary/colloquial/c2.json`]: '{"term":"beta"}' });
    expect(await loadColloquialTermsFor({ backend: be, ctx: a })).toEqual([{ term: 'c' }]); // the broken standardized file is never touched
    expect(be.listDirectory).toHaveBeenCalledTimes(1);
    expect(be.listDirectory).toHaveBeenCalledWith(`${A}/dictionary/colloquial`);
    expect(be.reads.every((r) => r.p.includes('/dictionary/colloquial/'))).toBe(true);
    expect(await loadColloquialTermsFor({ backend: backendOf({}), ctx: a })).toEqual([]);
    await expect(loadColloquialTermsFor({ backend: backendOf({ [`${A}/dictionary/colloquial/c1.json`]: '{nope' }), ctx: a })).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    const noList: TopicReadScope = { backend: { readFile: vi.fn(), listDirectory: vi.fn(async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); }) }, ctx: a };
    await expect(loadColloquialTermsFor(noList)).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });
  it('a term file that cannot be parsed, or a folder that cannot be listed, is pack_file_unreadable', async () => {
    const badTerm = backendOf({ [`${A}/dictionary/standardized/t1.json`]: '{nope' });
    await expect(loadDictionaryFor({ backend: badTerm, ctx: a })).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    const noList: TopicReadScope = { backend: { readFile: vi.fn(), listDirectory: vi.fn(async () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }); }) }, ctx: a };
    await expect(loadDictionaryFor(noList)).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });
});

describe('the source-evidence index and the container mentions (t/2172 PR4b-3a)', () => {
  const mk = (root: string, dir: string, who: string) => backendOf({
    [`${root}/${dir}/source_evidence_index.json`]: JSON.stringify({ who }),
    [`${root}/${dir}/entity_mentions.json`]: JSON.stringify({ containers: { c1: { who } } }),
  });
  it('each topic reads its own index and its own container mentions; absent is null', async () => {
    expect(await readSourceEvidenceIndexFor({ backend: mk(A, 'taxonomy/Origin', 'alpha'), ctx: a })).toEqual({ who: 'alpha' });
    expect(await readSourceEvidenceIndexFor({ backend: mk(B, 'taxonomy/data', 'beta'), ctx: b })).toEqual({ who: 'beta' });
    expect(await readContainerMentionsFor({ backend: mk(B, 'taxonomy/data', 'beta'), ctx: b }, 'c1')).toEqual({ who: 'beta' });
    expect(await readContainerMentionsFor({ backend: mk(A, 'taxonomy/Origin', 'alpha'), ctx: a }, 'nope')).toBeNull();
    expect(await readSourceEvidenceIndexFor({ backend: backendOf({}), ctx: a })).toBeNull();
    expect(await readContainerMentionsFor({ backend: backendOf({}), ctx: a }, 'c1')).toBeNull();
  });
  it('a container id is an OWN key only: constructor and __proto__ find nothing', async () => {
    const s: TopicReadScope = { backend: mk(A, 'taxonomy/Origin', 'alpha'), ctx: a };
    for (const id of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(await readContainerMentionsFor(s, id)).toBeNull();
  });
  it('an index or mentions file that exists but cannot be parsed is pack_file_unreadable', async () => {
    const bad = (name: string): TopicReadScope => ({ backend: backendOf({ [`${A}/taxonomy/Origin/${name}`]: '{nope' }), ctx: a });
    await expect(readSourceEvidenceIndexFor(bad('source_evidence_index.json'))).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    await expect(readContainerMentionsFor(bad('entity_mentions.json'), 'c1')).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });
});

describe('readEmbeddingsFileFor (t/2735)', () => {
  const env = (who: string) => JSON.stringify({ model: 'all-MiniLM-L6-v2', dimension: 3, nodes: { 'acc-goals-001': { vector: [0.1, 0.2, 0.3], who } } });
  it('returns the envelope as stored, from each topic own taxonomy folder, pinned to the base branch', async () => {
    const be = backendOf({ [`${A}/taxonomy/Origin/embeddings.json`]: env('alpha'), [`${B}/taxonomy/data/embeddings.json`]: env('beta') });
    const got = await readEmbeddingsFileFor({ backend: be, ctx: a }) as { model: string; dimension: number; nodes: Record<string, { who: string }> };
    expect(got).toMatchObject({ model: 'all-MiniLM-L6-v2', dimension: 3 });
    expect(got.nodes['acc-goals-001']?.who).toBe('alpha');
    expect(be.reads.every((r) => r.p === `${A}/taxonomy/Origin/embeddings.json` && r.opts?.ref === BASE_BRANCH_REF)).toBe(true);
    expect(((await readEmbeddingsFileFor({ backend: be, ctx: b })) as { nodes: Record<string, { who: string }> }).nodes['acc-goals-001']?.who).toBe('beta');
  });
  it('absent is null; present but unparsable is pack_file_unreadable', async () => {
    expect(await readEmbeddingsFileFor({ backend: backendOf({}), ctx: a })).toBeNull();
    await expect(readEmbeddingsFileFor({ backend: backendOf({ [`${A}/taxonomy/Origin/embeddings.json`]: '{nope' }), ctx: a })).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });
});

describe('resolveSourceDocumentFor (t/2172 PR4b-3b)', () => {
  const S = `${A}/sources`;
  const meta = (extra: object = {}) => JSON.stringify({ source_type: 'html', ...extra });
  it('the markdown snapshot wins over a PDF; a PDF alone is a pdf with the route URL; neither is unavailable; every read is pinned to the base branch', async () => {
    const be = backendOf({ [`${S}/d1/snapshot.md`]: 'Title body', [`${S}/d1/raw/x.pdf`]: 'pdf', [`${S}/d2/raw/Y.PDF`]: 'pdf' });
    const s: TopicReadScope = { backend: be, ctx: a };
    expect(await resolveSourceDocumentFor(s, 'd1')).toEqual({ available: true, type: 'markdown', content: 'Title body' });
    expect(await resolveSourceDocumentFor(s, 'd2')).toEqual({ available: true, type: 'pdf', path: '/api/source-documents/d2/file' });
    expect(await resolveSourceDocumentFor(s, 'd3')).toEqual({ available: false, type: null });
    expect(be.reads.every((r) => r.opts?.ref === BASE_BRANCH_REF)).toBe(true);
    expect(be.reads.every((r) => r.p.startsWith(`${S}/`))).toBe(true);
  });
  it('a copy resolves ONE hop to the canonical document and says so', async () => {
    const be = backendOf({ [`${S}/copy/metadata.json`]: meta({ duplicate_of: 'canon' }), [`${S}/canon/metadata.json`]: meta(), [`${S}/canon/snapshot.md`]: 'canonical text' });
    expect(await resolveSourceDocumentFor({ backend: be, ctx: a }, 'copy')).toEqual({ available: true, type: 'markdown', content: 'canonical text', duplicateOf: { requestedId: 'copy', canonicalId: 'canon' } });
  });
  it('two topics with the SAME document id never share the duplicate_of memo', async () => {
    const withMark = backendOf({ [`${S}/doc1/metadata.json`]: meta({ duplicate_of: 'canon' }), [`${S}/canon/metadata.json`]: meta(), [`${S}/canon/snapshot.md`]: 'alpha canonical' });
    const noMark = backendOf({ [`${B}/sources/doc1/metadata.json`]: meta(), [`${B}/sources/doc1/snapshot.md`]: 'beta own text' });
    expect((await resolveSourceDocumentFor({ backend: withMark, ctx: a }, 'doc1')).duplicateOf).toBeDefined();
    expect(await resolveSourceDocumentFor({ backend: noMark, ctx: b }, 'doc1')).toEqual({ available: true, type: 'markdown', content: 'beta own text' }); // not alpha's mark
  });
  it('an unsafe id is a 400; a missing raw folder is unavailable; a raw folder that cannot be listed is pack_file_unreadable', async () => {
    const s: TopicReadScope = { backend: backendOf({}), ctx: a };
    for (const id of ['../x', 'a/b', '..', '.', '']) await expect(resolveSourceDocumentFor(s, id), id).rejects.toMatchObject({ statusCode: 400 });
    const enoent: TopicReadScope = { backend: { readFile: vi.fn(async () => null), listDirectory: vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); }) }, ctx: a };
    expect(await resolveSourceDocumentFor(enoent, 'd1')).toEqual({ available: false, type: null });
    const eio: TopicReadScope = { backend: { readFile: vi.fn(async () => null), listDirectory: vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }) }, ctx: a };
    await expect(resolveSourceDocumentFor(eio, 'd1')).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });
});

describe('readSourceDocumentPdfFor (t/2170 B2 3c)', () => {
  const S = `${A}/sources`;
  const bin = (be: ReturnType<typeof backendOf>, bytes: Record<string, Buffer>) => Object.assign(be, { readBinaryFile: vi.fn(async (p: string, opts?: { ref?: string }) => { be.reads.push({ p, opts }); return bytes[p] ?? null; }) });
  it('reads the raw PDF through the topic backend, pinned to the base ref, under its own sources folder', async () => {
    const pdf = Buffer.from('%PDF-alpha');
    const be = bin(backendOf({ [`${S}/d2/raw/Y.PDF`]: 'x', [`${S}/d1/raw/notes.txt`]: 'x' }), { [`${S}/d2/raw/Y.PDF`]: pdf });
    expect(await readSourceDocumentPdfFor({ backend: be, ctx: a }, 'd2')).toEqual(pdf);
    expect(be.readBinaryFile).toHaveBeenCalledWith(`${S}/d2/raw/Y.PDF`, { ref: BASE_BRANCH_REF });
    expect(await readSourceDocumentPdfFor({ backend: be, ctx: a }, 'd1')).toBeNull(); // no PDF in raw
    expect(await readSourceDocumentPdfFor({ backend: be, ctx: a }, 'nope')).toBeNull();
    expect(be.reads.every((r) => r.p.startsWith(`${S}/`) && r.opts?.ref === BASE_BRANCH_REF)).toBe(true);
  });
  it('a copy serves the canonical document PDF (one hop); another topic with the same id does not use that mark', async () => {
    const pdf = Buffer.from('%PDF-canon');
    const be = bin(backendOf({ [`${S}/copy/metadata.json`]: JSON.stringify({ duplicate_of: 'canon' }), [`${S}/canon/metadata.json`]: '{}', [`${S}/canon/raw/c.pdf`]: 'x' }), { [`${S}/canon/raw/c.pdf`]: pdf });
    expect(await readSourceDocumentPdfFor({ backend: be, ctx: a }, 'copy')).toEqual(pdf);
    const other = bin(backendOf({ [`${B}/sources/copy/metadata.json`]: '{}' }), {});
    expect(await readSourceDocumentPdfFor({ backend: other, ctx: b }, 'copy')).toBeNull();
  });
  it('an unsafe id is a 400; a raw folder that cannot be listed or a backend without binary reads is pack_file_unreadable', async () => {
    const s: TopicReadScope = { backend: bin(backendOf({}), {}), ctx: a };
    for (const id of ['../x', 'a/b', '..', '.', '']) await expect(readSourceDocumentPdfFor(s, id), id).rejects.toMatchObject({ statusCode: 400 });
    const eio: TopicReadScope = { backend: { readFile: vi.fn(async () => null), listDirectory: vi.fn(async () => { throw Object.assign(new Error('x'), { code: 'EIO' }); }) }, ctx: a };
    await expect(readSourceDocumentPdfFor(eio, 'd1')).rejects.toMatchObject({ code: 'pack_file_unreadable' });
    await expect(readSourceDocumentPdfFor({ backend: backendOf({ [`${S}/d2/raw/Y.pdf`]: 'x' }), ctx: a }, 'd2')).rejects.toMatchObject({ code: 'pack_file_unreadable' });
  });
});
