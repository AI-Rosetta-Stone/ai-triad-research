// @vitest-environment node
/** t/2150 (Quality p/17#285, TL p/16#1109, Security p/93#439): the CLI's apply path, driven through runApply with a fake store.
 *  The exclusion set must reach apply(), be bound to the go, and a malformed flag must stop the run before any write. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runApply, runRollback, isDebateFile } from '../storage/debateTitleBackfillCli.js';
import { dryRun, SpendMeter, sha256, type DraftResult } from '../storage/debateTitleBackfill.js';
import { excludeSetHash } from '../storage/debateTitleBackfillGuards.js';

const debate = (id: string): string => JSON.stringify({ id, title: 'Top', source_type: 'url', source_ref: 'https://example.org/a', source_content: 'Body text of the source.', topic: { original: 'o', refined: null, final: 'final text' }, transcript: [] }, null, 2) + '\n';
async function* files(items: Array<{ key: string; raw: string }>) { for (const i of items) yield i; }
const ok = (title: string): DraftResult => ({ title, provenance: 'ai-drafted', model: 'gemini-2.5-flash-lite' });
type Areas = Parameters<typeof runApply>[1];

let dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); dirs = []; });

async function setup() {
  const raws: Record<string, string> = { ka: debate('a'), kb: debate('b'), kc: debate('c') };
  const plan = await dryRun({ files: files(Object.entries(raws).map(([key, raw]) => ({ key, raw }))), draft: async t => ok(`T ${t.debateId}`), meter: new SpendMeter(3, { inputPer1M: 0.1, outputPer1M: 0.4 }), ticket: 't/2150', store: 's', model: 'm' });
  const dir = fs.mkdtempSync(path.join(os.homedir(), '.t2150-cliapply-')); dirs.push(dir);
  const { titleIndex: _t, ...onDisk } = plan;
  const planText = JSON.stringify(onDisk, null, 2) + '\n';
  const planFile = path.join(dir, 'plan.json'); const frozenFile = path.join(dir, 'frozen.json');
  fs.writeFileSync(planFile, planText, 'utf8');
  fs.writeFileSync(frozenFile, JSON.stringify({ sha256: plan.planSha256, plan_file_sha256: sha256(planText), area: 'user-content' }), 'utf8');
  const m = new Map(Object.entries(raws)); const writes: string[] = [];
  const areas: Areas = [{ area: 'user-content', store: {
    list: () => files([...m].map(([key, raw]) => ({ key, raw }))),
    write: async (key: string, expected: string, next: string) => { if (m.get(key) !== expected) return false; m.set(key, next); writes.push(key); return true; },
  } }];
  const argvFor = (extra: string[], expectExclude: string | null) => [
    'apply', '--plan', planFile, '--frozen', frozenFile, '--go', 't/2150#test', '--expect-sha256', plan.planSha256, '--backup-dir', path.join(dir, 'backups'),
    ...(expectExclude === null ? [] : ['--expect-exclude-sha256', expectExclude]), ...extra,
  ];
  return { plan, raws, m, writes, areas, argvFor, dir };
}

describe('runApply: the exclusion set', () => {
  it('an excluded key reaches apply(): its file is not written, the others are', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { raws, m, writes, areas, argvFor } = await setup();
    const x = sha256('kb');
    await runApply(argvFor(['--exclude-key-sha256', x], excludeSetHash([x])), areas);
    expect(writes.sort()).toEqual(['ka', 'kc']);
    expect(m.get('kb')).toBe(raws.kb);
  });
  it('with no exclusion, --expect-exclude-sha256 of the empty string is stated and everything is written', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { writes, areas, argvFor } = await setup();
    await runApply(argvFor([], excludeSetHash([])), areas);
    expect(writes.sort()).toEqual(['ka', 'kb', 'kc']);
  });
  it('--expect-exclude-sha256 is required, and a mismatch is refused before any write (a dropped exclusion would write a ruled-out title)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { writes, areas, argvFor } = await setup();
    const x = sha256('kb');
    await expect(runApply(argvFor(['--exclude-key-sha256', x], null), areas)).rejects.toThrow(/--expect-exclude-sha256 is required/);
    await expect(runApply(argvFor([], excludeSetHash([x])), areas)).rejects.toThrow(/different exclusion set/);
    expect(writes).toEqual([]);
  });
  it('a trailing --exclude-key-sha256, or one followed by a flag, is refused before any write', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { writes, areas, argvFor } = await setup();
    await expect(runApply(argvFor(['--exclude-key-sha256'], excludeSetHash([])), areas)).rejects.toThrow(/needs a full key hash/);
    await expect(runApply([...argvFor([], excludeSetHash([])), '--exclude-key-sha256', '--go'], areas)).rejects.toThrow(/needs a full key hash/);
    expect(writes).toEqual([]);
  });
});

describe('runApply --only (a canary), the backup before each write, and runRollback (TL t/2150#58)', () => {
  const none = excludeSetHash([]);
  it('--only writes just the named entry: the plan and exclude hashes still bind, the rest are counted as not selected', async () => {
    const logs: string[] = []; vi.spyOn(console, 'log').mockImplementation((m: unknown) => { logs.push(String(m)); });
    const { raws, m, writes, areas, argvFor } = await setup();
    await runApply(argvFor(['--only', sha256('kb')], none), areas);
    expect(writes).toEqual(['kb']); expect(m.get('ka')).toBe(raws.ka); expect(m.get('kc')).toBe(raws.kc);
    expect(logs.some(l => /written 1,.*not selected 2/.test(l))).toBe(true);
    // the rest, in a second run (the canary's file is "already titled", never rewritten): 3 writes in total over the two runs
    await runApply(argvFor([], none), areas);
    expect(writes.sort()).toEqual(['ka', 'kb', 'kc']);
  });
  it('--only is refused before any write when it names a key not in the plan, a malformed hash, an excluded key, or nothing', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { writes, areas, argvFor } = await setup();
    await expect(runApply(argvFor(['--only', sha256('zz')], none), areas)).rejects.toThrow(/not a full key hash in this plan/);
    await expect(runApply(argvFor(['--only', 'abc'], none), areas)).rejects.toThrow(/not a full key hash in this plan/);
    await expect(runApply(argvFor(['--only', sha256('kb'), '--exclude-key-sha256', sha256('kb')], excludeSetHash([sha256('kb')])), areas)).rejects.toThrow(/also excluded/);
    await expect(runApply(argvFor(['--only'], none), areas)).rejects.toThrow(/needs a full key hash/);
    expect(writes).toEqual([]);
  });
  it('apply needs --backup-dir (a private directory) and refuses without it before any write', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { writes, areas, argvFor } = await setup();
    const argv = argvFor([], none); const i = argv.indexOf('--backup-dir');
    await expect(runApply([...argv.slice(0, i), ...argv.slice(i + 2)], areas)).rejects.toThrow(/--backup-dir is required/);
    await expect(runApply([...argv.slice(0, i), '--backup-dir', path.join(os.tmpdir(), 'x'), ...argv.slice(i + 2)], areas)).rejects.toThrow(/scratch|world-modifiable/);
    expect(writes).toEqual([]);
  });
  it('the ORIGINAL bytes of each file are saved before its write, with a manifest (sha256Before/After), and nothing else is saved', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { raws, areas, argvFor, dir } = await setup();
    await runApply(argvFor(['--only', sha256('kb')], none), areas);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'backups', 'manifest.json'), 'utf8')) as Array<{ keySha256: string; file: string; sha256Before: string; sha256After: string }>;
    expect(manifest.map(e => e.keySha256)).toEqual([sha256('kb')]);
    expect(manifest[0]!.sha256Before).toBe(sha256(raws.kb));
    expect(fs.readFileSync(path.join(dir, 'backups', manifest[0]!.file), 'utf8')).toBe(raws.kb);
  });
  it('a backup that cannot be saved stops the run before that write', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { writes, areas, argvFor, dir } = await setup();
    fs.mkdirSync(path.join(dir, 'backups'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'backups', `${sha256('ka')}.before.json`)); // a directory where the file must go: the save throws
    await expect(runApply(argvFor([], none), areas)).rejects.toThrow();
    expect(writes).toEqual([]);
  });
  it('rollback restores the originals while a file still holds what apply wrote; a file edited since is listed and never overwritten', async () => {
    const logs: string[] = []; vi.spyOn(console, 'log').mockImplementation((m: unknown) => { logs.push(String(m)); });
    const { raws, m, areas, argvFor, dir } = await setup();
    await runApply(argvFor([], none), areas);
    m.set('kc', m.get('kc') + ' EDITED-BY-USER'); // a later edit
    await runRollback(['rollback', '--go', 't/2150#test', '--backup-dir', path.join(dir, 'backups')], areas);
    expect(m.get('ka')).toBe(raws.ka); expect(m.get('kb')).toBe(raws.kb);
    expect(m.get('kc')!.endsWith('EDITED-BY-USER')).toBe(true); // never overwritten
    expect(logs.some(l => /restored 2, changed since apply 1/.test(l))).toBe(true);
  });
  it('rollback needs --go and --backup-dir', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { areas, dir } = await setup();
    await expect(runRollback(['rollback', '--backup-dir', path.join(dir, 'backups')], areas)).rejects.toThrow(/--go/);
    await expect(runRollback(['rollback', '--go', 't/2150#x'], areas)).rejects.toThrow(/--backup-dir/);
  });
});

describe('which files are debates (t/3072)', () => {
  it('takes debate-<id>.json and not its sidecars', () => {
    expect(['debate-a1.json', 'users/u/debates/debate-a1.json'].map(isDebateFile)).toEqual([true, true]);
    expect(['debate-a1-glossary.json', 'debate-a1-diagnostics.json', '_index.json'].map(isDebateFile)).toEqual([false, false, false]);
  });
});
