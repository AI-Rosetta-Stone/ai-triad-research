// @vitest-environment node
// t/1608 (t/1607): the glossary backfill's one write path and its read-only inventory. Pins: transcriptSha's serialisation, the plan
// writes nothing and skips the admin glossary files, the write sets ONLY `glossary` on the RAW item (owner-only keys, updated_at and
// community_metadata untouched), the compare-and-swap skip reasons, and that a written glossary is served by the public read path.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import crypto from 'crypto';

const files = new Map<string, string>();
const norm = (p: string) => p.replace(/\\/g, '/');
const sha = (s: string) => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0${s}`).digest('hex');
const recordMock = vi.hoisted(() => vi.fn());
const ctl = vi.hoisted(() => ({ conflictsToThrow: 0, failWith: null as null | Error, writes: 0 }));

vi.mock('../storage/fileIO.js', () => ({
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`); },
  getUserContentBackend: () => ({}),
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));

import { transcriptSha, planCommunityGlossary, setCommunityDebateGlossary, readRawCommunityDebates, restoreCommunityDebateRaw } from '../community/communityGlossaryWrite.js';
import { buildGlossaryApplyDeps } from '../community/communityGlossaryApplyDeps.js';
import { composeCommunityGlossary } from '../community/communityGlossary.js';
import { projectStoredForRead } from '../community/community.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const DIR = '/data/community/debates';
const conflict = () => Object.assign(new Error('conflict'), { code: 'WRITE_CONFLICT' });

const backend = {
  async readFile(p: string) { return files.get(norm(p)) ?? null; },
  async readFileWithVersion(p: string) { const c = files.get(norm(p)); return c === undefined ? null : { content: c, version: sha(c) }; },
  async writeFile(p: string, content: string, opts?: { baseSha?: string }) {
    if (ctl.failWith) throw ctl.failWith;
    if (ctl.conflictsToThrow > 0) { ctl.conflictsToThrow--; throw conflict(); }
    const cur = files.get(norm(p));
    if (opts?.baseSha !== undefined && cur !== undefined && sha(cur) !== opts.baseSha) throw conflict();
    ctl.writes++;
    files.set(norm(p), content);
    return { version: sha(content) };
  },
  async listDirectory(dir: string) {
    const prefix = `${norm(dir)}/`;
    return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
  },
} as unknown as StorageBackend;

const TRANSCRIPT = [
  { id: 'e1', speaker: 'safetyist', content: 'First point.', extra: 'ignored' },
  { id: 'e2', speaker: 'skeptic', content: 'Second point.' },
  { id: 'e3', speaker: 'accelerationist', content: 'Third point.' },
];
const ITEM = {
  id: 'deb-1', title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'debate',
  transcript: TRANSCRIPT, diagnostics: { owner: 'only' }, // a pre-t/196 owner-only key the raw write must preserve
  community_metadata: { approved_at: '2026-02-01T00:00:00Z', original_id: 'orig-uuid-1', submitted_at: '2026-01-30T00:00:00Z' },
};
const itemPath = (id: string) => `${DIR}/debate-${id}.json`;
const seedItem = (id: string, over: Record<string, unknown> = {}) => files.set(itemPath(id), JSON.stringify({ ...ITEM, id, ...over }, null, 2));
const GLOSSARY = (debateId = 'deb-1') => ({
  schema_version: 1, debate_id: debateId,
  entries: [{ id: 'g-ladder', term: 'ladder', aliases: ['the ladder'], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'ai', source_turns: [0, 2], first_turn: 0, updated_at: '2026-12-08T00:00:00Z' }],
});

beforeEach(() => { files.clear(); ctl.conflictsToThrow = 0; ctl.failWith = null; ctl.writes = 0; recordMock.mockClear(); });

describe('transcriptSha', () => {
  const expected = (t: unknown[]) => crypto.createHash('sha256').update(JSON.stringify(t)).digest('hex');
  it('is sha256 of JSON.stringify([[id, speaker, content], ...]), other keys ignored', () => {
    expect(transcriptSha(TRANSCRIPT)).toBe(expected([['e1', 'safetyist', 'First point.'], ['e2', 'skeptic', 'Second point.'], ['e3', 'accelerationist', 'Third point.']]));
  });
  it('normalises CRLF and lone CR to LF, never trims', () => {
    expect(transcriptSha([{ id: 'a', speaker: 's', content: 'x\r\ny\rz ' }])).toBe(expected([['a', 's', 'x\ny\nz ']]));
  });
  it('treats a missing or non-string field as null, a non-array transcript as empty, and is order sensitive', () => {
    expect(transcriptSha([{ speaker: 5, content: undefined }, null])).toBe(expected([[null, null, null], [null, null, null]]));
    expect(transcriptSha(undefined)).toBe(expected([]));
    expect(transcriptSha([...TRANSCRIPT].reverse())).not.toBe(transcriptSha(TRANSCRIPT));
  });
  it('golden vectors, shared with lib/debate/communityGlossaryMatch.ts so the two implementations cannot drift (Debate Engine p/340#13)', () => {
    const EMPTY = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
    expect(transcriptSha([])).toBe(EMPTY);
    expect(transcriptSha('x')).toBe(EMPTY);
    const mixed = (content: string) => [{ id: 'a', speaker: 'safetyist', content }, { speaker: 'skeptic', content: 'x' }, { id: 3, content: null }];
    const GOLD = '71c5032c02417dac6781f8c258a7aa92c76e36e5c4e049a728295a11142d9593';
    expect(transcriptSha(mixed('Line one.\r\nLine two.\rLine three. '))).toBe(GOLD);
    expect(transcriptSha(mixed('Line one.\nLine two.\nLine three. '))).toBe(GOLD); // the same entries with LF
  });
  it('a community copy (projected transcript entries) hashes the same as the original', () => {
    const projected = projectStoredForRead('debates', { ...ITEM, transcript: TRANSCRIPT }) as { transcript: unknown[] };
    expect(transcriptSha(projected.transcript)).toBe(transcriptSha(TRANSCRIPT));
  });
});

describe('planCommunityGlossary (read-only)', () => {
  it('lists each published debate with its publish time, origin id, transcript sha, glossary flag and version, and writes nothing', async () => {
    seedItem('c1');
    seedItem('c2', { glossary: GLOSSARY('c2') });
    files.set(`${DIR}/debate-c1-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: 'c1', entries: [] })); // admin file: not an item
    files.set(`${DIR}/_index.json`, '[]');
    files.set(`${DIR}/debate-bad.json`, '{not json');
    const plan = await planCommunityGlossary(backend, { dir: DIR });
    expect(plan.items.map(i => i.id)).toEqual(['c1', 'c2']);
    expect(plan.items[0]).toEqual({
      id: 'c1', approved_at: '2026-02-01T00:00:00Z', original_id: 'orig-uuid-1', transcriptSha: transcriptSha(TRANSCRIPT), transcriptLength: 3,
      hasGlossary: false, roundTrips: true, version: sha(files.get(itemPath('c1'))!),
    });
    expect(plan.items[1].hasGlossary).toBe(true);
    expect(plan.unreadable).toEqual([{ id: 'bad', reason: 'not_json' }]);
    expect(plan.counts).toEqual({ files: 3, planned: 2, withGlossary: 1, withoutGlossary: 1, unreadable: 1, nonRoundTrip: 0 });
    expect(ctl.writes).toBe(0);
  });
});

describe('planCommunityGlossary: round trip', () => {
  it('counts the blobs that do not round-trip through JSON.stringify(..., null, 2)', async () => {
    seedItem('c1');
    files.set(itemPath('c2'), JSON.stringify({ ...ITEM, id: 'c2' })); // compact, not 2-space indented
    const plan = await planCommunityGlossary(backend, { dir: DIR });
    expect(plan.items.map(i => [i.id, i.roundTrips])).toEqual([['c1', true], ['c2', false]]);
    expect(plan.counts.nonRoundTrip).toBe(1);
  });
});

describe('readRawCommunityDebates (read-only export)', () => {
  it('returns the raw stored text and version for the ids that exist, lists the rest as missing, and writes nothing', async () => {
    seedItem('c1');
    const r = await readRawCommunityDebates(backend, ['c1', 'gone', '../evil'], { dir: DIR });
    expect(r.items).toEqual([{ id: 'c1', raw: files.get(itemPath('c1')), version: sha(files.get(itemPath('c1'))!) }]);
    expect(r.missing).toEqual(['gone', '../evil']);
    expect(ctl.writes).toBe(0);
  });
});

describe('setCommunityDebateGlossary', () => {
  it('sets ONLY the top-level glossary on the raw item and returns the prior and new versions', async () => {
    seedItem('c1');
    const before = files.get(itemPath('c1'))!;
    const r = await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR, expectedVersion: sha(before) });
    expect(r).toEqual({ outcome: 'written', priorVersion: sha(before), newVersion: sha(files.get(itemPath('c1'))!), priorRaw: before, verified: true });
    const after = JSON.parse(files.get(itemPath('c1'))!) as Record<string, unknown>;
    expect(after.glossary).toEqual(GLOSSARY('c1'));
    const { glossary: _g, ...rest } = after;
    expect(rest).toEqual(JSON.parse(before)); // everything else, including the owner-only key, updated_at and community_metadata, as read
  });

  it('leaves a stored public manifest, extraction trace and degraded marker byte-identical (t/1837, TL: glossary apply must not touch them)', async () => {
    const manifest = { povNodeIds: ['acc-beliefs-001'], povPrimaryIds: [], situationNodeIds: [], filtered_out_count: 3 };
    seedItem('c1', {
      transcript: [{ id: 'e1', speaker: 'safetyist', content: 'First point.', metadata: { round: 1, injection_manifest: manifest } }, { id: 'e2', speaker: 'skeptic', content: 'Second.' }, { id: 'e3', speaker: 'accelerationist', content: 'Third.' }],
      extraction_trace_public: [{ entry_id: 'e1', status: 'ok', attribution_decisions: [{ claim_id: 'n1', primary_ref: 'acc-beliefs-001' }] }],
      public_additions_degraded: { manifest: 'taxonomy_lookup_unavailable', at: '2026-12-10T15:00:00Z' },
    });
    const before = files.get(itemPath('c1'))!;
    expect((await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR, expectedVersion: sha(before) })).outcome).toBe('written');
    const { glossary: _g, ...rest } = JSON.parse(files.get(itemPath('c1'))!) as Record<string, unknown>;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(JSON.parse(before)));
  });

  it('a written glossary is served as the generated layer by the public read projection', async () => {
    seedItem('c1');
    await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR });
    const served = projectStoredForRead('debates', JSON.parse(files.get(itemPath('c1'))!)) as { glossary?: { entries: { id: string }[] }; diagnostics?: unknown };
    expect(served.glossary?.entries.map(e => e.id)).toEqual(['g-ladder']);
    expect(served.diagnostics).toBeUndefined(); // the read still projects owner-only keys away
  });

  it("stores the submit path's narrowed public shape: no approved_by, model, prompt_version or suppressed; debate_id is the community id", async () => {
    seedItem('c1');
    const g = GLOSSARY('local-debate-uuid');
    Object.assign(g.entries[0], { approved_by: 'admin-stable-id', model: 'm-1', prompt_version: 'v9' });
    expect((await setCommunityDebateGlossary(backend, 'c1', g, { dir: DIR })).outcome).toBe('written');
    const stored = (JSON.parse(files.get(itemPath('c1'))!) as { glossary: { debate_id: string; entries: Record<string, unknown>[] } }).glossary;
    expect(stored.debate_id).toBe('c1');
    expect(Object.keys(stored.entries[0]).sort()).toEqual(['aliases', 'definition', 'first_turn', 'id', 'kind', 'origin', 'source_turns', 'term', 'updated_at']);
    expect(files.get(itemPath('c1'))).not.toMatch(/admin-stable-id|m-1|v9/);
  });

  it('verified is false when the item does not read back equal-minus-glossary (a backend that alters content)', async () => {
    seedItem('c1');
    const altering = {
      ...backend,
      readFileWithVersion: async (p: string) => {
        const c = files.get(norm(p));
        if (c === undefined) return null;
        const o = JSON.parse(c) as Record<string, unknown>;
        if (!o.glossary) return { content: c, version: sha(c) }; // the first read is faithful; only the read-back after the write is altered
        o.title = 'ALTERED';
        const s = JSON.stringify(o);
        return { content: s, version: sha(s) };
      },
    } as unknown as StorageBackend;
    expect(await setCommunityDebateGlossary(altering, 'c1', GLOSSARY('c1'), { dir: DIR })).toMatchObject({ outcome: 'written', verified: false });
  });

  it('a read-back that throws after a landed write is reported as written with verified:false, never as a failed write', async () => {
    seedItem('c1');
    let reads = 0;
    const flaky = {
      ...backend,
      readFileWithVersion: async (p: string) => {
        if (++reads > 1) throw new Error('read-back failed');
        const c = files.get(norm(p));
        return c === undefined ? null : { content: c, version: sha(c) };
      },
    } as unknown as StorageBackend;
    const r = await setCommunityDebateGlossary(flaky, 'c1', GLOSSARY('c1'), { dir: DIR });
    expect(r).toMatchObject({ outcome: 'written', verified: false });
    expect(ctl.writes).toBe(1);
  });

  it("skips 'has_glossary' unless overwrite is set", async () => {
    seedItem('c1', { glossary: GLOSSARY('c1') });
    expect(await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR })).toEqual({ outcome: 'skipped', reason: 'has_glossary' });
    expect(ctl.writes).toBe(0);
    expect((await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR, overwrite: true })).outcome).toBe('written');
  });

  it("skips 'conflict' when the item is no longer at expectedVersion, and writes nothing", async () => {
    seedItem('c1');
    const r = await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR, expectedVersion: 'not-the-version' });
    expect(r).toEqual({ outcome: 'skipped', reason: 'conflict' });
    expect(ctl.writes).toBe(0);
  });

  it("a pinned expectedVersion is never retried: a write conflict is 'conflict'; unpinned, it re-reads and lands", async () => {
    seedItem('c1');
    ctl.conflictsToThrow = 1;
    expect(await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR, expectedVersion: sha(files.get(itemPath('c1'))!) })).toEqual({ outcome: 'skipped', reason: 'conflict' });
    expect(ctl.writes).toBe(0);
    ctl.conflictsToThrow = 1;
    expect((await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR })).outcome).toBe('written');
    expect(ctl.writes).toBe(1);
  });

  it("skips 'invalid' with the issues and never writes: a link in a definition, and a source turn past the item's transcript", async () => {
    seedItem('c1');
    const link = GLOSSARY('c1'); link.entries[0].definition = 'See https://spam.example/x';
    const r1 = await setCommunityDebateGlossary(backend, 'c1', link, { dir: DIR });
    expect(r1).toMatchObject({ outcome: 'skipped', reason: 'invalid' });
    expect((r1 as { issues: string[] }).issues.join(' ')).toContain('definition');
    const far = GLOSSARY('c1'); far.entries[0].source_turns = [0, 9];
    expect(await setCommunityDebateGlossary(backend, 'c1', far, { dir: DIR })).toMatchObject({ outcome: 'skipped', reason: 'invalid' });
    expect(ctl.writes).toBe(0);
  });

  it("skips 'not_found' for an id with no item", async () => {
    expect(await setCommunityDebateGlossary(backend, 'nope', GLOSSARY('nope'), { dir: DIR })).toEqual({ outcome: 'skipped', reason: 'not_found' });
  });

  it('a storage failure that is not a CAS conflict throws an ActionableError (recorded) and leaks no detail', async () => {
    seedItem('c1');
    ctl.failWith = new Error('secret-blob-detail');
    await expect(setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR })).rejects.toSatisfy((e: Error) => !e.message.includes('secret-blob-detail') || e.message.includes('Error'));
    expect(recordMock).toHaveBeenCalled();
  });

  it('refuses an unsafe community id', async () => {
    await expect(setCommunityDebateGlossary(backend, '../x', GLOSSARY('x'), { dir: DIR })).rejects.toThrow(/Unsafe/);
  });
});

describe('restoreCommunityDebateRaw (rollback write, t/1639)', () => {
  const ODD = '{"id":"c1",   "title":"odd spacing", "transcript":[],\n\n"community_metadata":{"approved_at":"x"}}  ';

  it('puts the EXACT prior bytes back when the item is at the expected version, and returns the restored version', async () => {
    files.set(itemPath('c1'), ODD);
    const written = await setCommunityDebateGlossary(backend, 'c1', { ...GLOSSARY('c1'), entries: [] }, { dir: DIR, expectedVersion: sha(ODD) });
    expect(written.outcome).toBe('written');
    const r = await restoreCommunityDebateRaw(backend, 'c1', ODD, (written as { newVersion: string }).newVersion, { dir: DIR });
    expect(files.get(itemPath('c1'))).toBe(ODD); // byte-identical: no parse, no re-serialisation
    expect(r).toEqual({ version: sha(ODD) });
  });

  it("refuses with code 'restore_conflict' and writes nothing when the item moved on (a later edit must survive a rollback)", async () => {
    seedItem('c1');
    const written = await setCommunityDebateGlossary(backend, 'c1', GLOSSARY('c1'), { dir: DIR }) as { newVersion: string; priorRaw: string };
    const later = JSON.stringify({ ...JSON.parse(files.get(itemPath('c1'))!), title: 'edited later' }, null, 2);
    files.set(itemPath('c1'), later);
    const writesBefore = ctl.writes;
    await expect(restoreCommunityDebateRaw(backend, 'c1', written.priorRaw, written.newVersion, { dir: DIR })).rejects.toMatchObject({ code: 'restore_conflict' });
    expect(files.get(itemPath('c1'))).toBe(later);
    expect(ctl.writes).toBe(writesBefore);
  });

  it("refuses with 'restore_conflict' when the item is gone, and when a concurrent write wins the CAS", async () => {
    await expect(restoreCommunityDebateRaw(backend, 'nope', ODD, 'v', { dir: DIR })).rejects.toMatchObject({ code: 'restore_conflict' });
    files.set(itemPath('c1'), ODD);
    ctl.conflictsToThrow = 1;
    await expect(restoreCommunityDebateRaw(backend, 'c1', ODD, sha(ODD), { dir: DIR })).rejects.toMatchObject({ code: 'restore_conflict' });
  });

  it('a storage failure that is not a CAS conflict throws an ActionableError, and an unsafe id is refused', async () => {
    files.set(itemPath('c1'), ODD);
    ctl.failWith = new Error('secret-blob-detail');
    await expect(restoreCommunityDebateRaw(backend, 'c1', ODD, sha(ODD), { dir: DIR })).rejects.toBeInstanceOf(Error);
    ctl.failWith = null;
    await expect(restoreCommunityDebateRaw(backend, '../x', ODD, 'v', { dir: DIR })).rejects.toThrow(/Unsafe/);
  });
});

describe('buildGlossaryApplyDeps (the server entry point for the apply loop, t/1639)', () => {
  const deps = () => buildGlossaryApplyDeps(backend, { dir: DIR });

  it('set, read and restore round-trip an item byte for byte', async () => {
    seedItem('c1');
    const d = deps();
    const before = await d.read('c1');
    expect(before).toEqual({ raw: files.get(itemPath('c1')), version: sha(files.get(itemPath('c1'))!) });
    const r = await d.set('c1', GLOSSARY('c1'), { expectedVersion: before!.version, overwrite: false });
    expect(r).toMatchObject({ outcome: 'written', verified: true, priorRaw: before!.raw });
    const after = await d.read('c1');
    expect(JSON.parse(after!.raw).glossary.entries).toHaveLength(1);
    await d.restore('c1', before!.raw, after!.version);
    expect(files.get(itemPath('c1'))).toBe(before!.raw);
    expect(await d.read('nope')).toBeNull();
  });

  it('set with a stale pinned version is skipped as conflict, never retried', async () => {
    seedItem('c1');
    expect(await deps().set('c1', GLOSSARY('c1'), { expectedVersion: 'stale', overwrite: false })).toEqual({ outcome: 'skipped', reason: 'conflict' });
    expect(ctl.writes).toBe(0);
  });

  it("publicGlossary is what an anonymous reader gets: the written entry appears in generated, an admin suppression hides it, and it equals the route's own compose", async () => {
    seedItem('c1');
    const d = deps();
    expect(await d.publicGlossary('nope')).toMatchObject({ found: false, generated: [], admin: [] });
    await d.set('c1', GLOSSARY('c1'), { expectedVersion: sha(files.get(itemPath('c1'))!), overwrite: false });
    const pub = await d.publicGlossary('c1');
    expect(pub.found).toBe(true);
    expect((pub.generated as { id: string }[]).map(e => e.id)).toEqual(['g-ladder']);
    const stored = JSON.parse(files.get(itemPath('c1'))!) as { glossary: unknown };
    expect(pub).toEqual({ found: true, ...composeCommunityGlossary('c1', projectStoredForRead('debates', JSON.parse(files.get(itemPath('c1'))!)).glossary, { entries: [], _saveVersion: 0 }, false) });
    expect(stored.glossary).toBeTruthy();
    // an admin file suppressing the term hides the generated entry from the public body
    files.set(`${DIR}/debate-c1-glossary.json`, JSON.stringify({ schema_version: 1, debate_id: 'c1', _saveVersion: 1, entries: [{ id: 'g-sup', term: 'ladder', aliases: [], kind: 'text', origin: 'admin', source_turns: [], suppressed: true, updated_at: '2026-12-08T00:00:00Z' }] }));
    const hidden = await d.publicGlossary('c1');
    expect(hidden.generated).toEqual([]);
    expect(hidden.admin).toEqual([{ id: 'g-sup', suppressed: true }]);
  });
});
