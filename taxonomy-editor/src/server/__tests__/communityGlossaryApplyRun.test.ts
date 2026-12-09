// @vitest-environment node
// t/1639 step 2 (t/1607): the CLI's apply and rollback runs over an in-memory backend. Pins: the plan is fresh and in the same run, a
// dry run writes nothing, a stale transcript hash is skipped, the prior bytes are saved and a rollback restores them exactly, files
// that hold stored bytes are refused inside a git repo, the apply file is validated whole, and the output carries no original_id.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const files = new Map<string, string>();
const norm = (p: string) => p.replace(/\\/g, '/');
const sha = (s: string) => crypto.createHash('sha1').update(`blob ${Buffer.byteLength(s)}\0${s}`).digest('hex');
const ctl = vi.hoisted(() => ({ writes: 0 }));

vi.mock('../storage/fileIO.js', () => ({
  assertSafeId: (id: string, label: string) => { if (!id || id.includes('..') || id.includes('/')) throw new Error(`Unsafe ${label}: ${id}`); },
  getUserContentBackend: () => ({}),
}));
vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() } } }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { transcriptSha } from '../community/communityGlossaryWrite.js';
import { parseApplyFile, runApply, runRollback, insideAGitRepo, assertConfirmed, accountNameOf, exitCodeFor, assertKnownArgs } from '../community/communityGlossaryApplyRun.js';
import type { StorageBackend } from '../storage/storageBackend.js';

const DIR = '/data/community/debates';
const backend = {
  async readFile(p: string) { return files.get(norm(p)) ?? null; },
  async readFileWithVersion(p: string) { const c = files.get(norm(p)); return c === undefined ? null : { content: c, version: sha(c) }; },
  async writeFile(p: string, content: string, opts?: { baseSha?: string }) {
    const cur = files.get(norm(p));
    if (opts?.baseSha !== undefined && cur !== undefined && sha(cur) !== opts.baseSha) throw Object.assign(new Error('conflict'), { code: 'WRITE_CONFLICT' });
    ctl.writes++;
    files.set(norm(p), content);
    return { version: sha(content) };
  },
  async listDirectory(dir: string) {
    const prefix = `${norm(dir)}/`;
    return [...files.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length));
  },
} as unknown as StorageBackend;

const TRANSCRIPT = [{ id: 'e1', speaker: 'safetyist', content: 'First.' }, { id: 'e2', speaker: 'skeptic', content: 'Second.' }];
const itemPath = (id: string) => `${DIR}/debate-${id}.json`;
const seed = (id: string) => files.set(itemPath(id), JSON.stringify({
  id, title: 'T', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z', topic: { original: 'Q', final: 'Q' }, phase: 'debate',
  transcript: TRANSCRIPT, community_metadata: { approved_at: '2026-02-01T00:00:00Z', original_id: 'SECRET-orig-uuid', submitted_at: '2026-01-30T00:00:00Z' },
}, null, 2));
const GLOSSARY = (debateId: string) => ({
  schema_version: 1, debate_id: debateId,
  entries: [{ id: 'g-ladder', term: 'ladder', aliases: [], kind: 'text', definition: 'A rung-by-rung escalation.', origin: 'ai', source_turns: [0, 1], first_turn: 0, updated_at: '2026-12-08T00:00:00Z' }],
});
const entry = (id: string, over: Record<string, unknown> = {}) => ({ id, transcriptSha: transcriptSha(TRANSCRIPT), glossary: GLOSSARY(id), source: 'test', ...over });

let work: string;
const writeJson = (name: string, v: unknown) => { const f = path.join(work, name); fs.writeFileSync(f, JSON.stringify(v), 'utf8'); return f; };

beforeEach(() => { files.clear(); ctl.writes = 0; work = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-apply-run-')); });
afterEach(() => { fs.rmSync(work, { recursive: true, force: true }); });

const opts = (applyFile: string, extra: Record<string, unknown> = {}) => ({ applyFile, priorDir: path.join(work, 'prior'), dir: DIR, allowTempPriorDir: true, ...extra });

describe('parseApplyFile', () => {
  it('accepts an array of complete entries', () => {
    expect(parseApplyFile(writeJson('ok.json', [entry('c1')]))).toHaveLength(1);
  });
  it.each([
    ['not an array', { id: 'c1' }],
    ['an entry that is not an object', ['c1']],
    ['a missing transcriptSha', [{ id: 'c1', glossary: {}, source: 's' }]],
    ['an empty id', [entry('')]],
    ['a glossary that is not an object', [entry('c1', { glossary: 'x' })]],
    ['a repeated id', [entry('c1'), entry('c1')]],
  ])('refuses the whole file for %s', (_n, v) => {
    expect(() => parseApplyFile(writeJson('bad.json', v))).toThrow();
  });
  it('refuses a file that is missing or not JSON', () => {
    expect(() => parseApplyFile(path.join(work, 'nope.json'))).toThrow();
    const f = path.join(work, 'txt.json'); fs.writeFileSync(f, 'not json');
    expect(() => parseApplyFile(f)).toThrow();
  });
});

describe('runApply', () => {
  it('dry run writes nothing: no blob write, no prior directory', async () => {
    seed('c1');
    const r = await runApply(backend, opts(writeJson('a.json', [entry('c1')]), { dryRun: true }));
    expect(r.counts).toEqual({ dry_run: 1 });
    expect(ctl.writes).toBe(0);
    expect(fs.existsSync(path.join(work, 'prior'))).toBe(false);
  });

  it('writes the glossary, saves the prior bytes exactly, records the item, and prints no original_id', async () => {
    seed('c1');
    const before = files.get(itemPath('c1'))!;
    const r = await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    expect(r).toMatchObject({ counts: { written: 1 }, ids: { written: ['c1'] }, stopped: false });
    expect(JSON.parse(files.get(itemPath('c1'))!).glossary.entries[0].id).toBe('g-ladder');
    expect(fs.readFileSync(path.join(work, 'prior', 'c1.prior.json'), 'utf8')).toBe(before);
    expect(fs.existsSync(path.join(work, 'prior', 'apply-records.json'))).toBe(true);
    expect(JSON.stringify(r)).not.toContain('SECRET-orig-uuid');
  });

  it('skips an entry whose transcript hash no longer matches the fresh plan, and one that is not in the plan', async () => {
    seed('c1');
    const r = await runApply(backend, opts(writeJson('a.json', [entry('c1', { transcriptSha: 'stale' }), entry('ghost')])));
    expect(r.counts).toEqual({ skipped_transcript_changed: 1, skipped_not_in_plan: 1 });
    expect(ctl.writes).toBe(0);
  });

  it('plans fresh in the run: an item that gained a glossary since the apply file was made is skipped', async () => {
    seed('c1');
    const raw = JSON.parse(files.get(itemPath('c1'))!);
    files.set(itemPath('c1'), JSON.stringify({ ...raw, glossary: GLOSSARY('c1') }, null, 2));
    const r = await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    expect(r.counts).toEqual({ skipped_has_glossary: 1 });
    expect(ctl.writes).toBe(0);
  });

  it('refuses a prior directory inside a git repository before any read or write', async () => {
    seed('c1');
    const inRepo = path.join(process.cwd(), '..', 'never-created-prior');
    expect(insideAGitRepo(inRepo)).toBe(true);
    await expect(runApply(backend, { ...opts(writeJson('a.json', [entry('c1')])), priorDir: inRepo })).rejects.toThrow(/git repository/);
    expect(ctl.writes).toBe(0);
    expect(fs.existsSync(inRepo)).toBe(false);
  });

  it('refuses a temp prior directory unless the test seam is set (the rollback depends on it being durable)', async () => {
    seed('c1');
    await expect(runApply(backend, { ...opts(writeJson('a.json', [entry('c1')])), allowTempPriorDir: false })).rejects.toThrow(/temp location/);
    expect(ctl.writes).toBe(0);
  });
});

describe('runRollback', () => {
  it('restores the exact prior bytes of every written item', async () => {
    seed('c1'); seed('c2');
    const before = [files.get(itemPath('c1')), files.get(itemPath('c2'))];
    await runApply(backend, opts(writeJson('a.json', [entry('c1'), entry('c2')])));
    expect(files.get(itemPath('c1'))).not.toBe(before[0]);
    const r = await runRollback(backend, { resultsFile: path.join(work, 'prior', 'apply-records.json'), priorDir: path.join(work, 'prior'), dir: DIR });
    expect(r.counts).toEqual({ restored: 2 });
    expect([files.get(itemPath('c1')), files.get(itemPath('c2'))]).toEqual(before);
    expect(JSON.stringify(r)).not.toContain('SECRET-orig-uuid');
  });

  it('leaves an item someone edited after the apply alone', async () => {
    seed('c1');
    await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    const edited = JSON.stringify({ ...JSON.parse(files.get(itemPath('c1'))!), title: 'edited later' }, null, 2);
    files.set(itemPath('c1'), edited);
    const r = await runRollback(backend, { resultsFile: path.join(work, 'prior', 'apply-records.json'), priorDir: path.join(work, 'prior'), dir: DIR });
    expect(r.counts).toEqual({ skipped_changed_since: 1 });
    expect(files.get(itemPath('c1'))).toBe(edited);
  });

  it('refuses a results file or prior directory inside a git repository, and a results file that is not an apply-records file', async () => {
    const inRepo = path.join(process.cwd(), '..', 'never-created-results.json');
    await expect(runRollback(backend, { resultsFile: inRepo, priorDir: work, dir: DIR })).rejects.toThrow(/git repository/);
    await expect(runRollback(backend, { resultsFile: path.join(work, 'x.json'), priorDir: path.join(process.cwd(), '..', 'p'), dir: DIR })).rejects.toThrow(/git repository/);
    await expect(runRollback(backend, { resultsFile: writeJson('r.json', { nope: 1 }), priorDir: work, dir: DIR })).rejects.toThrow(/records/);
    expect(ctl.writes).toBe(0);
  });
});

describe('t/1654: guards before a prod apply (Security p/238#102, Second Opinion p/259#44)', () => {
  it('apply refuses a prior directory that already holds apply-records.json, so a re-run cannot drop earlier items from the rollback', async () => {
    seed('c1'); seed('c2');
    await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    const records = fs.readFileSync(path.join(work, 'prior', 'apply-records.json'), 'utf8');
    const writes = ctl.writes;
    await expect(runApply(backend, opts(writeJson('b.json', [entry('c2')])))).rejects.toThrow(/already holds apply-records/);
    expect(ctl.writes).toBe(writes);
    expect(fs.readFileSync(path.join(work, 'prior', 'apply-records.json'), 'utf8')).toBe(records);
  });

  it('a dry run into a prior directory that has records is allowed (it writes nothing)', async () => {
    seed('c1'); seed('c2');
    await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    const r = await runApply(backend, opts(writeJson('b.json', [entry('c2')]), { dryRun: true }));
    expect(r.counts).toEqual({ dry_run: 1 });
  });

  it('the summary carries the count of written items the public read did not show (0 when all are visible)', async () => {
    seed('c1');
    expect((await runApply(backend, opts(writeJson('a.json', [entry('c1')])))).publicUnverified).toBe(0);
  });

  it('rollback reports failed:true when an item could not be restored, and failed:false on a clean rollback', async () => {
    seed('c1');
    await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    const results = path.join(work, 'prior', 'apply-records.json');
    const broken = { ...backend, readFileWithVersion: async () => { throw new Error('boom'); } } as unknown as StorageBackend;
    const bad = await runRollback(broken, { resultsFile: results, priorDir: path.join(work, 'prior'), dir: DIR });
    expect(bad).toMatchObject({ failed: true, counts: { restore_failed: 1 } });
    const ok = await runRollback(backend, { resultsFile: results, priorDir: path.join(work, 'prior'), dir: DIR });
    expect(ok.failed).toBe(false);
  });

  it('rollback refuses a results file with an unsafe id before any prior-file path is built', async () => {
    const f = writeJson('r.json', { records: [{ id: '../../etc/x', outcome: 'written', newVersion: 'v' }] });
    await expect(runRollback(backend, { resultsFile: f, priorDir: work, dir: DIR })).rejects.toThrow(/Unsafe/);
    expect(ctl.writes).toBe(0);
  });
});

describe('t/1654, t/1676: --confirm <storage account>/<community container>', () => {
  const URL_ = 'https://acctshared.blob.core.windows.net';
  it('takes the account name from the URL host', () => {
    expect(accountNameOf(URL_)).toBe('acctshared');
    expect(accountNameOf('not a url')).toBe('');
  });
  it('passes only when --confirm is <account>/<container> for this run (case and whitespace ignored)', () => {
    expect(() => assertConfirmed(URL_, 'community', 'acctshared/community')).not.toThrow();
    expect(() => assertConfirmed(URL_, 'community-staging', ' AcctShared/Community-Staging ')).not.toThrow();
  });
  it('REFUSES a staging container with a confirm that names the prod container (staging and prod share the account)', () => {
    expect(() => assertConfirmed(URL_, 'community-staging', 'acctshared/community')).toThrow(/--confirm/);
  });
  it('refuses the prod container with a confirm that names the staging container, and an account-only confirm', () => {
    expect(() => assertConfirmed(URL_, 'community', 'acctshared/community-staging')).toThrow(/--confirm/);
    expect(() => assertConfirmed(URL_, 'community', 'acctshared')).toThrow(/--confirm/);
  });
  it.each([[undefined], [''], ['acctother/community'], ['community'], ['acctshared/'], ['https://acctshared.blob.core.windows.net']])('refuses %s', (c) => {
    expect(() => assertConfirmed(URL_, 'community', c)).toThrow(/--confirm/);
  });
  it('refuses when the account URL has no usable name or the container is empty', () => {
    expect(() => assertConfirmed('not a url', 'community', '/community')).toThrow(/--confirm/);
    expect(() => assertConfirmed(URL_, '', 'acctshared/')).toThrow(/--confirm/);
  });
});

describe('t/1654 follow-up: leftovers in the prior dir, and the exit code', () => {
  it('apply refuses a prior dir that holds a *.prior.json left by a run that crashed before its first record', async () => {
    seed('c1');
    fs.mkdirSync(path.join(work, 'prior'));
    fs.writeFileSync(path.join(work, 'prior', 'c9.prior.json'), '{}');
    await expect(runApply(backend, opts(writeJson('a.json', [entry('c1')])))).rejects.toThrow(/prior\.json|already holds/);
    expect(ctl.writes).toBe(0);
  });

  it('apply accepts an existing EMPTY prior dir and an unrelated file in it', async () => {
    seed('c1');
    fs.mkdirSync(path.join(work, 'prior'));
    fs.writeFileSync(path.join(work, 'prior', 'notes.txt'), 'x');
    expect((await runApply(backend, opts(writeJson('a.json', [entry('c1')])))).counts).toEqual({ written: 1 });
  });

  it.each([
    ['clean apply', { counts: {}, ids: {}, stopped: false, publicUnverified: 0 }, 0],
    ['stopped apply', { counts: {}, ids: {}, stopped: true }, 2],
    ['a written item the public read does not show', { counts: {}, ids: {}, stopped: false, publicUnverified: 1 }, 2],
    ['unrestored rollback', { counts: {}, ids: {}, failed: true }, 2],
    ['clean rollback', { counts: {}, ids: {}, failed: false }, 0],
  ])('exit code for %s', (_n, summary, code) => {
    expect(exitCodeFor(summary as never)).toBe(code);
  });
});

describe('t/1654: rollback --dry-run (Debate Engine #6385)', () => {
  const rb = (b: StorageBackend, dryRun: boolean) => runRollback(b, { resultsFile: path.join(work, 'prior', 'apply-records.json'), priorDir: path.join(work, 'prior'), dir: DIR, dryRun });

  it('lists what would be restored and writes nothing', async () => {
    seed('c1');
    await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    const applied = files.get(itemPath('c1'));
    const writes = ctl.writes;
    const r = await rb(backend, true);
    expect(r).toMatchObject({ counts: { would_restore: 1 }, ids: { would_restore: ['c1'] }, failed: false });
    expect(ctl.writes).toBe(writes);
    expect(files.get(itemPath('c1'))).toBe(applied);
  });

  it('reports an item changed since the apply, and one whose read fails counts as failed (exit 2)', async () => {
    seed('c1');
    await runApply(backend, opts(writeJson('a.json', [entry('c1')])));
    files.set(itemPath('c1'), JSON.stringify({ ...JSON.parse(files.get(itemPath('c1'))!), title: 'later' }, null, 2));
    expect((await rb(backend, true)).counts).toEqual({ skipped_changed_since: 1 });
    const broken = { ...backend, readFileWithVersion: async () => { throw new Error('boom'); } } as unknown as StorageBackend;
    const bad = await rb(broken, true);
    expect(bad).toMatchObject({ failed: true, counts: { read_failed: 1 } });
    expect(exitCodeFor(bad)).toBe(2);
  });
});

describe('t/1674: *.preread.json and unknown flags (Security p/238#106, Second Opinion p/259#48)', () => {
  it('apply refuses a prior dir holding a *.preread.json (after a crash it is the only copy of the prior bytes)', async () => {
    seed('c1');
    fs.mkdirSync(path.join(work, 'prior'));
    fs.writeFileSync(path.join(work, 'prior', 'c9.preread.json'), '{}');
    await expect(runApply(backend, opts(writeJson('a.json', [entry('c1')])))).rejects.toThrow(/preread/);
    expect(ctl.writes).toBe(0);
  });

  const argv = (...rest: string[]) => ['node', 'cli.ts', ...rest];
  it('accepts the documented arguments of each mode', () => {
    expect(() => assertKnownArgs(argv('apply', '--account-url', 'U', '--apply-file', 'F', '--prior-dir', 'D', '--confirm', 'a', '--dry-run'))).not.toThrow();
    expect(() => assertKnownArgs(argv('rollback', '--account-url', 'U', '--results', 'R', '--prior-dir', 'D', '--confirm', 'a', '--dry-run'))).not.toThrow();
    expect(() => assertKnownArgs(argv('plan', '--account-url', 'U', '--out', 'o.json', '--ids-file', 'i', '--export-dir', 'E'))).not.toThrow();
  });
  it.each([
    ['a misspelled dry-run', argv('rollback', '--account-url', 'U', '--results', 'R', '--prior-dir', 'D', '--confirm', 'a', '--dryrun')],
    ['a single-dash dry-run', argv('apply', '--account-url', 'U', '-dry-run')],
    ['dry-run with a value', argv('apply', '--account-url', 'U', '--dry-run=true')],
    ['a stray word', argv('apply', '--account-url', 'U', 'dry-run')],
    ['a flag of another mode', argv('plan', '--account-url', 'U', '--dry-run')],
    ['a value flag with no value', argv('apply', '--account-url')],
    ['a value flag followed by a flag', argv('apply', '--prior-dir', '--dry-run')],
  ])('refuses %s', (_n, a) => {
    expect(() => assertKnownArgs(a)).toThrow(/Unknown or malformed argument/);
  });
});

describe('t/1676: a repeated flag is refused (SO p/259#50, Security p/238#108)', () => {
  const argv = (...rest: string[]) => ['node', 'cli.ts', ...rest];
  it.each([
    ['--confirm twice', argv('apply', '--confirm', 'a/b', '--confirm', 'c/d')],
    ['--prior-dir twice', argv('rollback', '--prior-dir', 'A', '--prior-dir', 'B')],
    ['--dry-run twice', argv('apply', '--dry-run', '--dry-run')],
  ])('refuses %s', (_n, a) => {
    expect(() => assertKnownArgs(a)).toThrow(/Unknown or malformed argument/);
  });
});
