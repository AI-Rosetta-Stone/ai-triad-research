// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Pins the survivors of Quality's #6333 mutant list (t/1535): backup coverage, restore read-back, stale backup,
// curate verification, the durable-location check, makePass failure handling, alias matching, curation log.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const passMock = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock('./glossaryPass.js', async (orig) => ({ ...(await orig<typeof import('./glossaryPass.js')>()), runGlossaryPass: passMock.run }));
vi.mock('../ai-client/usageRegistry.js', async (orig) => ({ ...(await orig<typeof import('../ai-client/usageRegistry.js')>()), callByUsage: vi.fn() }));

import { backup, restore, curate, apply, review, refresh, makePass, type Args, type FreezeRecord } from './glossaryBackfillCli.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { insertGlossary, lfSha, freezeDigest, HASH_FORM, PassFailure, type BackfillItem } from './glossaryBackfillCore.js';
import type { DebateGlossary } from './debateGlossary.js';

let dir: string; let debates: string; let stage: string; let freeze: string; let backupDir: string;

const glossary = (id: string, term = 'x design', aliases: string[] = []): DebateGlossary => ({
  schema_version: 1, debate_id: id,
  entries: [{ id: 'g-x', term, aliases, kind: 'text', definition: 'A shared design.', origin: 'ai', source_turns: [0], first_turn: 0, updated_at: '2026-12-08T00:00:00.000Z' }],
});

function setup(opts: { term?: string; aliases?: string[]; transcript?: string[] } = {}): FreezeRecord {
  const items: BackfillItem[] = [];
  const transcript = (opts.transcript ?? ['we discuss the x design']).map(c => `{"content": ${JSON.stringify(c)}}`).join(', ');
  for (const file of ['debate-a.json', 'debate-b.json']) {
    const old = `{\n  "id": "${file}",\n  "transcript": [${transcript}]\n}\n`;
    fs.writeFileSync(path.join(debates, file), old);
    const ins = insertGlossary(old, glossary(file, opts.term, opts.aliases));
    if (!ins.ok) throw new Error('setup');
    fs.writeFileSync(path.join(stage, file), ins.text);
    items.push({ file, status: 'ok', inputSha: lfSha(old), outputSha: lfSha(ins.text), entries: 1, dropped: 0 });
  }
  const rec: FreezeRecord = { schema: 1, hash_form: HASH_FORM, created_at: 'x', model: 'm', cap_usd: 15, fidelity_review: null, excluded: [], items, freeze_digest: freezeDigest(items) };
  fs.writeFileSync(freeze, JSON.stringify(rec));
  return rec;
}
const args = (over: Partial<Args> = {}): Args => ({ mode: 'apply', debatesDir: debates, freeze, stageDir: stage, backupDir, allowTempBackup: true, capUsd: 15, seed: 1, forceOverwrite: false, files: [], ...over });
const load = (): FreezeRecord => JSON.parse(fs.readFileSync(freeze, 'utf8')) as FreezeRecord;
const save = (r: unknown): void => { fs.writeFileSync(freeze, JSON.stringify(r)); };
const quiet = <T>(f: () => T): T => { const o = console.log; console.log = (() => {}) as typeof console.log; try { return f(); } finally { console.log = o; } };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-surv-'));
  debates = path.join(dir, 'debates'); stage = path.join(dir, 'stage'); freeze = path.join(dir, 'freeze.json'); backupDir = path.join(dir, 'backup');
  fs.mkdirSync(debates); fs.mkdirSync(stage);
});
afterEach(() => { vi.restoreAllMocks(); passMock.run.mockReset(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('backup coverage and staleness', () => {
  it('apply refuses a file that has no backup copy', () => {
    const rec = setup();
    quiet(() => backup(args({ mode: 'backup' })));
    const manifestPath = path.join(backupDir, 'backup-manifest.json');
    const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { entries: { file: string }[] };
    fs.writeFileSync(manifestPath, JSON.stringify({ ...m, entries: m.entries.filter(e => e.file !== 'debate-b.json') }));
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/debate-b.json: not in the backup/);
    expect(fs.readFileSync(path.join(debates, 'debate-b.json'), 'utf8')).not.toContain('"glossary"');
  });
  it('apply names the changed debate (not a later backup error) when a debate changed after the backup', () => {
    const rec = setup();
    quiet(() => backup(args({ mode: 'backup' })));
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/1 debate\(s\) changed since the freeze/);
  });
  it('backup refuses a debate that changed since the freeze', () => {
    setup();
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    expect(() => backup(args({ mode: 'backup' }))).toThrow(/changed since the freeze/);
  });
  it('backup refuses a temp location, including C:/tmp, and accepts a durable one', () => {
    setup();
    expect(() => backup(args({ mode: 'backup', allowTempBackup: false, backupDir: path.join(os.tmpdir(), 'bk') }))).toThrow(/temp location/);
    // 'C:/tmp' is only a drive path on Windows; on Linux it resolves under the cwd.
    if (process.platform === 'win32') {
      expect(() => backup(args({ mode: 'backup', allowTempBackup: false, backupDir: 'C:/tmp/t1535-bk' }))).toThrow(/temp location/);
    }
    const durable = path.join(os.homedir(), 'aitriad-backups', `vitest-${Date.now()}`);
    try {
      quiet(() => backup(args({ mode: 'backup', allowTempBackup: false, backupDir: durable })));
      expect(fs.existsSync(path.join(durable, 'KEEP.txt'))).toBe(true);
    } finally { fs.rmSync(durable, { recursive: true, force: true }); }
  });
});

describe('restore read-back', () => {
  it('fails when the restored bytes are not the backup bytes', () => {
    setup();
    quiet(() => backup(args({ mode: 'backup' })));
    const real = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, o?: fs.WriteFileOptions) => {
      real(p, String(p).includes('debates') ? 'tampered' : data, o);
    }) as typeof fs.writeFileSync);
    expect(() => restore(args({ mode: 'restore' }))).toThrow(/restored bytes differ/);
  });
});

describe('curate verification, alias matching and the curation log', () => {
  const spec = (obj: unknown): string => { const p = path.join(dir, 'spec.json'); fs.writeFileSync(p, JSON.stringify(obj)); return p; };
  it('refuses an edit whose rebuilt output fails verification (an invalid definition)', () => {
    setup();
    expect(() => curate(args({ mode: 'curate', specFile: spec({ remove: [], edit: [{ file: 'debate-a.json', id: 'g-x', definition: '<b>bold</b>' }] }) }))).toThrow(/glossary invalid|plain text/);
  });
  it('matches an alias trimmed and case-insensitively, and appends to the curation log across runs', () => {
    setup({ aliases: ['LED', 'x-design'], transcript: ['the x design is x-design'] });
    quiet(() => curate(args({ mode: 'curate', specFile: spec({ remove: [], edit: [], dropAlias: [{ file: 'debate-a.json', id: 'g-x', alias: ' led ' }] }) })));
    quiet(() => curate(args({ mode: 'curate', specFile: spec({ remove: [], edit: [], dropAlias: [{ file: 'debate-b.json', id: 'g-x', alias: 'LED' }] }) })));
    const log = load().curation ?? [];
    expect(log.map(l => `${l.file.slice(7, 8)}:${l.action}:${l.detail}`)).toEqual(['a:drop-alias: led ', 'b:drop-alias:LED']);
  });
  it('removes a term that is left ungrounded after its only matching alias is dropped', () => {
    setup({ term: 'Latent Entropy Divergence', aliases: ['LED'], transcript: ['we call it LED here'] });
    quiet(() => curate(args({ mode: 'curate', specFile: spec({ remove: [], edit: [], dropAlias: [{ file: 'debate-a.json', id: 'g-x', alias: 'LED' }] }) })));
    expect(load().items.find(i => i.file === 'debate-a.json')).toMatchObject({ status: 'no_terms', entries: 0 });
    expect(load().curation?.map(c => c.action)).toEqual(['drop-alias', 'remove']);
  });
});

describe('refresh leaves other statuses and clears the review', () => {
  it('only supersedes completed (ok/no_terms) debates whose input changed; other items and untouched ones stay', () => {
    const rec = setup();
    const items: BackfillItem[] = [...rec.items, { file: 'debate-c.json', status: 'failed', inputSha: 'zzz' }];
    save({ ...rec, items, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    quiet(() => refresh(args({ mode: 'refresh' })));
    const after = load();
    expect(after.items.map(i => i.status)).toEqual(['not_run', 'ok', 'failed']);
    expect(after.fidelity_review).toBeNull();
    expect(after.freeze_digest).toBeUndefined();
  });
});

describe('makePass tells the pass which topic the debate is on (t/3135)', () => {
  it.each([
    [undefined, false], ['ai-policy-builtin', undefined], ['tidal-power', true],
  ])('topic_id %s', async (topicId, expected) => {
    const seen: boolean[] = [];
    passMock.run.mockImplementation(async (input: { otherTopic: boolean }) => { seen.push(input.otherTopic); return undefined; });
    const id = topicId === 'ai-policy-builtin' ? BUILTIN_AI_CONTEXT.id : topicId;
    await makePass('C:/repo', 'key')({ file: 'debate-a.json', text: JSON.stringify({ id: 'a', topic: 't', ...(id ? { topic_id: id } : {}), transcript: [{ content: 'x' }] }) });
    expect(seen).toEqual([expected ?? false]);
  });
});

describe('makePass turns a swallowed pass error into a failed attempt', () => {
  const target = { file: 'debate-a.json', text: JSON.stringify({ id: 'a', topic: 't', transcript: [{ content: 'x' }] }) };
  it('throws a PassFailure when the pass reports a Non-critical recovery, marking billing errors systemic', async () => {
    passMock.run.mockImplementation(async (input: { warn: (op: string, err: unknown, rec: string) => void }) => {
      input.warn('Glossary pass', new Error('HTTP 402 credits depleted'), 'Non-critical: the synthesis is unaffected');
      return undefined;
    });
    const pass = makePass('C:/repo', 'key');
    await expect(pass(target)).rejects.toMatchObject({ name: 'PassFailure', systemic: true });
    passMock.run.mockImplementation(async (input: { warn: (op: string, err: unknown, rec: string) => void }) => {
      input.warn('Glossary pass', new Error('Cannot parse JSON'), 'Non-critical: the synthesis is unaffected');
      return undefined;
    });
    const err = await pass(target).catch(e => e as PassFailure);
    expect(err).toBeInstanceOf(PassFailure);
    expect((err as PassFailure).systemic).toBe(false);
  });
  it('resets the failure flag between debates and counts dropped terms in a good pass', async () => {
    let n = 0;
    passMock.run.mockImplementation(async (input: { warn: (op: string, err: unknown, rec: string) => void }) => {
      n++;
      if (n === 1) { input.warn('Glossary pass', new Error('Cannot parse JSON'), 'Non-critical: x'); return undefined; }
      input.warn('Glossary pass', 'Dropped "t": not grounded', 'The term is left out');
      return { schema_version: 1, debate_id: 'a', entries: [] };
    });
    const pass = makePass('C:/repo', 'key');
    await expect(pass(target)).rejects.toBeInstanceOf(PassFailure);
    const out = await pass(target);
    expect(out.dropped).toBe(1);
  });
});
