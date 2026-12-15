// @vitest-environment node
/** t/2150 (Quality p/17#285, TL p/16#1109, Security p/93#439): the CLI's apply path, driven through runApply with a fake store.
 *  The exclusion set must reach apply(), be bound to the go, and a malformed flag must stop the run before any write. */
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runApply } from '../storage/debateTitleBackfillCli.js';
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
    'apply', '--plan', planFile, '--frozen', frozenFile, '--go', 't/2150#test', '--expect-sha256', plan.planSha256,
    ...(expectExclude === null ? [] : ['--expect-exclude-sha256', expectExclude]), ...extra,
  ];
  return { plan, raws, m, writes, areas, argvFor };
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
