// @vitest-environment node
// t/1217: the Home "N source documents" count. Distinct base documents with a stored summary; chunk ids fold into their base,
// accepted orphans do not count; never 0 for a missing folder.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fsSync from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { listMock, detailedMock, warnMock, recordMock, flags } = vi.hoisted(() => ({ listMock: vi.fn(), detailedMock: vi.fn(), warnMock: vi.fn(), recordMock: vi.fn(), flags: { detailed: false } }));
vi.mock('../storage/fileIO.js', () => ({ getBackend: () => (flags.detailed ? { listDirectory: listMock, listDirectoryDetailed: detailedMock } : { listDirectory: listMock }) }));
vi.mock('../logger.js', () => ({ log: { server: { warn: warnMock, info: vi.fn(), error: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: recordMock }) }));

import { countBaseDocuments, parseAcceptedOrphans, countSourceDocuments } from '../sourceDocumentCount.js';
import { BASE_BRANCH_REF } from '../storage/baseBranchRef.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..', '..');
const orphansFile = JSON.parse(fsSync.readFileSync(path.join(repoRoot, 'docs/specs/source-identity-accepted-orphans.json'), 'utf-8'));
const chunksFile = JSON.parse(fsSync.readFileSync(path.join(repoRoot, 'docs/specs/source-identity-legacy-chunks.json'), 'utf-8'));

describe('countBaseDocuments (pure)', () => {
  it('counts distinct ids; a chunk folds into its base; an accepted orphan does not count', () => {
    const ids = ['a', 'b', 'b-1', 'b-2', 'c', 'orphan'];
    expect(countBaseDocuments(ids, { 'b-1': 'b', 'b-2': 'b' }, new Set(['orphan']))).toBe(3); // a, b, c
  });
  it('a chunk whose base has no summary of its own counts once toward that base', () => {
    expect(countBaseDocuments(['x-1', 'y'], { 'x-1': 'x' }, new Set())).toBe(2); // x, y
  });
  it('an orphan that is also a chunk key is excluded (the orphan rule wins)', () => {
    expect(countBaseDocuments(['o-1', 'o'], { 'o-1': 'o' }, new Set(['o-1']))).toBe(1);
  });
  it('is not fooled by inherited object keys', () => {
    expect(countBaseDocuments(['constructor', 'toString', 'a'], {}, new Set())).toBe(3);
  });
});

describe('the accepted-orphan file (t/1217)', () => {
  it('has the expected shape and parses', () => {
    expect(parseAcceptedOrphans(orphansFile).size).toBe(orphansFile.accepted.length);
  });
  it('rejects a wrong shape', () => {
    expect(() => parseAcceptedOrphans({ accepted: [{ nope: 1 }] })).toThrow();
    expect(() => parseAcceptedOrphans(null)).toThrow();
  });
  it('matches $script:CitationIntegrityAcceptedBaseline in the PowerShell gate (drift guard until the script reads this file)', () => {
    const ps = fsSync.readFileSync(path.join(repoRoot, 'scripts/AITriad/Public/Test-CitationLinkIntegrity.ps1'), 'utf-8');
    const block = /\$script:CitationIntegrityAcceptedBaseline\s*=\s*@\(([\s\S]*?)\n\)/.exec(ps)![1];
    const psIds = [...block.matchAll(/source_id\s*=\s*'([^']+)'/g)].map(m => m[1]).sort();
    expect(psIds.length).toBeGreaterThan(0);
    expect(orphansFile.accepted.map((e: { source_id: string }) => e.source_id).sort()).toEqual(psIds);
  });
});

describe('countSourceDocuments (reads the real manifests, a fake summaries folder)', () => {
  beforeEach(() => { listMock.mockReset(); detailedMock.mockReset(); flags.detailed = false; warnMock.mockClear(); recordMock.mockClear(); });

  it('counts the folder: json files only, chunks folded, orphans dropped', async () => {
    const chunkIds = Object.keys(chunksFile.chunks);
    const orphanIds = orphansFile.accepted.map((e: { source_id: string }) => e.source_id);
    const bases = ['base-1', 'base-2', ...new Set(Object.values(chunksFile.chunks) as string[])];
    listMock.mockResolvedValue([...bases, ...chunkIds, ...orphanIds].map(i => `${i}.json`).concat(['README.md', '_index.txt']));
    const res = await countSourceDocuments();
    expect(res).toEqual({ count: new Set(bases).size });
  });

  it('a missing or empty summaries folder is unavailable, NEVER 0', async () => {
    listMock.mockResolvedValue([]);
    expect(await countSourceDocuments()).toEqual({ unavailable: true });
    expect(warnMock).toHaveBeenCalled();
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ type: 'system.error', component: 'source-document-count' }));
  });

  it('a listing at the 1000-entry directory cap is unavailable (it may be truncated), 999 is counted', async () => {
    const mk = (n: number) => Array.from({ length: n }, (_, i) => `doc-${i}.json`);
    listMock.mockResolvedValue(mk(1000));
    expect(await countSourceDocuments()).toEqual({ unavailable: true });
    expect(warnMock.mock.calls.some(c => /directory-listing cap/.test(String(c[0].reason)))).toBe(true);
    listMock.mockResolvedValue(mk(999));
    const res = await countSourceDocuments();
    expect('count' in res && res.count > 0).toBe(true);
  });

  it('a folder with only non-json entries is unavailable', async () => {
    listMock.mockResolvedValue(['README.md']);
    expect(await countSourceDocuments()).toEqual({ unavailable: true });
  });

  it.each(['source-identity-legacy-chunks.json', 'source-identity-accepted-orphans.json'])('an unreadable %s is unavailable with a WARN, never a guessed number', async (name) => {
    listMock.mockResolvedValue(['a.json', 'b.json']);
    const real = fsSync.readFileSync;
    const spy = vi.spyOn(fsSync, 'readFileSync').mockImplementation(((p: unknown, ...rest: unknown[]) => {
      if (String(p).endsWith(name)) throw new Error('ENOENT: not shipped in the image');
      return (real as (...a: unknown[]) => unknown)(p, ...rest);
    }) as never);
    try {
      expect(await countSourceDocuments()).toEqual({ unavailable: true });
      expect(warnMock).toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });

  it('a listing failure is unavailable with a WARN, not a throw', async () => {
    listMock.mockRejectedValue(new Error('blob unreachable'));
    expect(await countSourceDocuments()).toEqual({ unavailable: true });
    expect(warnMock.mock.calls[0][0]).toMatchObject({ reason: 'the summaries folder could not be listed' });
  });
});

describe('countSourceDocuments with a backend that reports truncation (t/1220: listDirectoryDetailed)', () => {
  beforeEach(() => { listMock.mockReset(); detailedMock.mockReset(); flags.detailed = true; warnMock.mockClear(); recordMock.mockClear(); });
  const mk = (n: number) => Array.from({ length: n }, (_, i) => `doc-${i}.json`);

  it('a complete listing over the old 1000 cap is counted, not refused', async () => {
    detailedMock.mockResolvedValue({ names: mk(1200), degraded: null });
    expect(await countSourceDocuments()).toEqual({ count: 1200 });
  });
  it.each(['listing-truncated', 'api-unavailable', 'circuit-breaker-open'])('a listing degraded as %s is unavailable with a WARN naming it', async (flag) => {
    detailedMock.mockResolvedValue({ names: mk(500), degraded: flag });
    expect(await countSourceDocuments()).toEqual({ unavailable: true });
    expect(warnMock.mock.calls.some(c => String(c[0].reason).includes(flag))).toBe(true);
    expect(recordMock).toHaveBeenCalledWith(expect.objectContaining({ component: 'source-document-count' }));
  });
  it('lists the summaries folder pinned to the base branch ref, and never uses the plain listing', async () => {
    detailedMock.mockResolvedValue({ names: mk(3), degraded: null });
    await countSourceDocuments();
    expect(detailedMock).toHaveBeenCalledTimes(1);
    expect(detailedMock.mock.calls[0][1]).toEqual({ ref: BASE_BRANCH_REF });
    expect(listMock).not.toHaveBeenCalled();
  });
  it('a plain-backend listing keeps its ref pin too', async () => {
    flags.detailed = false;
    listMock.mockResolvedValue(mk(3));
    await countSourceDocuments();
    expect(listMock.mock.calls[0][1]).toEqual({ ref: BASE_BRANCH_REF });
  });
});
