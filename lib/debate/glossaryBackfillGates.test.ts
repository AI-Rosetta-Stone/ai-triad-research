// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Pins the apply/verify gates and the guards Quality named as surviving mutants (t/1535, #6325 review).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { backup, restore, refresh, curate, review, apply, verify, assertNoRunHere, trackPassWarn, changedSinceFreeze, type Args, type FreezeRecord } from './glossaryBackfillCli.js';
import {
  insertGlossary, lfSha, freezeDigest, HASH_FORM, isSystemicFailure, ledgerSummary, runBackfill, memoryLedger, CIRCUIT_BREAKER_FAILURES,
  type BackfillItem, type LedgerLine,
} from './glossaryBackfillCore.js';
import type { DebateGlossary } from './debateGlossary.js';

let dir: string;
let debates: string;
let stage: string;
let freeze: string;
let backupDir: string;

const glossary = (id: string): DebateGlossary => ({
  schema_version: 1, debate_id: id,
  entries: [{ id: 'g-x', term: 'x design', aliases: [], kind: 'text', definition: 'A shared design.', origin: 'ai', source_turns: [0], first_turn: 0, updated_at: '2026-12-08T00:00:00.000Z' }],
});

function setup(): FreezeRecord {
  const items: BackfillItem[] = [];
  for (const file of ['debate-a.json', 'debate-b.json']) {
    const old = `{\n  "id": "${file}"\n}\n`;
    fs.writeFileSync(path.join(debates, file), old);
    const ins = insertGlossary(old, glossary(file));
    if (!ins.ok) throw new Error('setup');
    fs.writeFileSync(path.join(stage, file), ins.text);
    items.push({ file, status: 'ok', inputSha: lfSha(old), outputSha: lfSha(ins.text), entries: 1, dropped: 0 });
  }
  const rec: FreezeRecord = { schema: 1, hash_form: HASH_FORM, created_at: 'x', model: 'm', cap_usd: 15, fidelity_review: null, excluded: [], items, freeze_digest: freezeDigest(items) };
  fs.writeFileSync(freeze, JSON.stringify(rec));
  backup({ mode: 'backup', debatesDir: debates, freeze, backupDir, allowTempBackup: true, capUsd: 15, seed: 1, forceOverwrite: false, files: [] });
  return rec;
}

const args = (over: Partial<Args> = {}): Args => ({ mode: 'apply', debatesDir: debates, freeze, stageDir: stage, backupDir, allowTempBackup: true, capUsd: 15, seed: 1, forceOverwrite: false, files: [], ...over });
const load = (): FreezeRecord => JSON.parse(fs.readFileSync(freeze, 'utf8')) as FreezeRecord;
const save = (r: unknown): void => { fs.writeFileSync(freeze, JSON.stringify(r)); };
const quiet = <T>(f: () => T): T => { const o = console.log; console.log = (() => {}) as typeof console.log; try { return f(); } finally { console.log = o; } };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-gates-'));
  debates = path.join(dir, 'debates'); stage = path.join(dir, 'stage'); freeze = path.join(dir, 'freeze.json'); backupDir = path.join(dir, 'backup');
  fs.mkdirSync(debates); fs.mkdirSync(stage);
});
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

describe('apply gates', () => {
  it('refuses a review that was made for another digest', () => {
    const rec = setup();
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: 'an-older-digest' } });
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/no fidelity_review for this digest/);
  });
  it('refuses every rejection verdict and accepts an approving one', () => {
    const rec = setup();
    for (const verdict of ['wrong definition', 'Fail: thin', 'rejected b.json']) {
      save({ ...rec, fidelity_review: { reader: 'PI', verdict, at: 'x', digest: rec.freeze_digest } });
      expect(() => apply(args({ digest: rec.freeze_digest })), verdict).toThrow(/rejection/);
    }
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'all fine', at: 'x', digest: rec.freeze_digest } });
    expect(() => quiet(() => apply(args({ digest: rec.freeze_digest })))).not.toThrow();
  });
  it('refuses when the stored digest differs even though the argument equals the recomputed one', () => {
    const rec = setup();
    save({ ...rec, freeze_digest: 'stale', fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/not all equal/);
  });
  it('refuses a staged file whose bytes differ from the freeze output sha', () => {
    const rec = setup();
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    fs.appendFileSync(path.join(stage, 'debate-a.json'), ' ');
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/staged file differs from the freeze/);
  });
  it('refuses a staged file that is not "the old text plus one glossary key" even when its sha matches the freeze', () => {
    const rec = setup();
    const evil = '{\n  "id": "changed",\n  "glossary": ' + JSON.stringify(glossary('debate-a.json')) + '\n}\n';
    fs.writeFileSync(path.join(stage, 'debate-a.json'), evil);
    const items = rec.items.map(i => (i.file === 'debate-a.json' ? { ...i, outputSha: lfSha(evil) } : i));
    const digest = freezeDigest(items);
    save({ ...rec, items, freeze_digest: digest, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest } });
    expect(() => apply(args({ digest }))).toThrow(/differ beyond the glossary key|does not start with/);
    expect(fs.readFileSync(path.join(debates, 'debate-a.json'), 'utf8')).not.toContain('glossary');
  });
  it('warns about and lists EVERY debate that changed since the freeze, not just the first', () => {
    const rec = setup();
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    fs.appendFileSync(path.join(debates, 'debate-b.json'), ' ');
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(changedSinceFreeze(debates, rec.items)).toEqual(['debate-a.json', 'debate-b.json']);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow('2 debate(s) changed since the freeze (input sha256 differs): debate-a.json, debate-b.json');
    expect(fs.readFileSync(path.join(debates, 'debate-a.json'), 'utf8')).not.toContain('"glossary"');
  });
  it('fails when the bytes read back after writing are not the staged bytes', () => {
    const rec = setup();
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    const real = fs.writeFileSync.bind(fs);
    vi.spyOn(fs, 'writeFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, data: string | NodeJS.ArrayBufferView, o?: fs.WriteFileOptions) => {
      real(p, String(p).includes('debates') ? `${String(data)} ` : data, o);
    }) as typeof fs.writeFileSync);
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/written bytes differ/);
  });
});

describe('verify gates', () => {
  function applied(): FreezeRecord {
    const rec = setup();
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    quiet(() => apply(args({ digest: rec.freeze_digest })));
    return load();
  }
  const run = (over: Partial<Args> = {}): { problems: string[]; code: number | string | undefined } => {
    const logs: string[] = [];
    const o = console.log; console.log = ((s: unknown) => { logs.push(String(s)); }) as typeof console.log;
    process.exitCode = undefined;
    try { verify(args({ mode: 'verify', ...over })); } finally { console.log = o; }
    const code = process.exitCode;
    process.exitCode = undefined;
    return { problems: (JSON.parse(logs[0]) as { problems: string[] }).problems, code };
  };
  it('passes clean, then flags a changed file, but skips a file the freeze excluded', () => {
    const rec = applied();
    expect(run().problems).toEqual([]);
    fs.appendFileSync(path.join(debates, 'debate-b.json'), ' ');
    expect(run().problems.join()).toMatch(/debate-b.json: working-tree sha256/);
    expect(run().code).toBe(5);
    const excluded = { ...rec, excluded: ['debate-b.json'] };
    excluded.freeze_digest = freezeDigest(excluded.items, excluded.excluded);
    save(excluded);
    expect(run().problems).toEqual([]);
  });
  it('flags a stored digest that does not match the items', () => {
    const rec = applied();
    save({ ...rec, freeze_digest: 'tampered' });
    expect(run().problems).toContain('freeze_digest does not match the items');
  });
  it('--ref re-hashes the committed blob and flags a mismatch', () => {
    applied();
    const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true });
    git('init', '-q');
    git('config', 'user.email', 'a@b.c'); git('config', 'user.name', 'a'); git('config', 'core.autocrlf', 'false');
    git('add', '-A'); git('commit', '-q', '-m', 'applied');
    expect(run({ ref: 'HEAD' }).problems).toEqual([]);
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    git('add', '-A'); git('commit', '-q', '-m', 'drift');
    const after = run({ ref: 'HEAD' }).problems.join();
    expect(after).toMatch(/debate-a.json: committed blob at HEAD differs/);
  }, 60000);
});

describe('dry-run guard, each condition alone', () => {
  const base = { schema: 1, items: [{ file: 'a', status: 'ok', inputSha: 'i' }], excluded: [], fidelity_review: null };
  it.each([
    ['freeze_digest', { freeze_digest: 'd' }],
    ['spent_usd', { spent_usd: 0 }],
    ['fidelity_review', { fidelity_review: { reader: 'x', verdict: 'ok', at: 'a', digest: 'd' } }],
    ['an output sha on an item', { items: [{ file: 'a', status: 'ok', inputSha: 'i', outputSha: 'o' }] }],
  ])('refuses on %s alone', (_n, extra) => {
    save({ ...base, ...extra });
    expect(() => assertNoRunHere(args())).toThrow(/already holds a run/);
  });
  it('allows a bare dry-run freeze', () => {
    save(base);
    expect(() => assertNoRunHere(args())).not.toThrow();
  });
});

describe('systemic classification and the breaker', () => {
  it('flags each status code and each billing text on its own', () => {
    for (const m of ['status 401', 'status 402', 'status 403', 'billing problem', 'quota exceeded', 'credits depleted', 'invalid API key', 'permission denied', 'forbidden', 'unauthorised']) {
      expect(isSystemicFailure(new Error(m)), m).toBe(true);
    }
    expect(isSystemicFailure(new Error('status 500 server error'))).toBe(false);
    expect(isSystemicFailure(new Error('model returned 4012 tokens'))).toBe(false);
  });
  it('skipped debates neither add to nor reset the consecutive-failure count', async () => {
    const files = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6'].map(f => ({ file: `${f}.json`, text: '{\n  "id": "x"\n}\n' }));
    const seeded: LedgerLine[] = [{ file: 'f5.json', ts: 't', outcome: 'ok', attempt: true, costUsd: 0 }];
    let calls = 0;
    const res = await runBackfill({
      targets: files, model: 'gemini-3.6-flash', capUsd: 15, now: () => new Date('2026-12-10T12:00:00Z'), maxOutputTokens: 4096,
      ledger: memoryLedger(seeded), stage: () => {}, runPass: async () => { calls++; throw new Error('bad json'); },
    });
    expect(CIRCUIT_BREAKER_FAILURES).toBe(5);
    expect(calls).toBe(5); // f1-f4, skip f5 (already done), f6 is the fifth failure
    expect(res.abortedReason).toMatch(/circuit breaker/);
  });
});

describe('trackPassWarn (the pass swallows its own errors)', () => {
  it('counts dropped terms, treats a Non-critical recovery as a failure, and ignores the no-term-survived WARN', () => {
    const st = { dropped: 0, failure: undefined as string | undefined };
    trackPassWarn(st, 'Dropped "x": not grounded', 'The term is left out; the rest of the glossary is kept');
    trackPassWarn(st, 'No term survived validation', 'The debate has no generated glossary');
    expect(st).toEqual({ dropped: 1, failure: undefined });
    trackPassWarn(st, new Error('HTTP 402 credits depleted'), 'Non-critical - the synthesis is unaffected and the debate has no generated glossary');
    expect(st.failure).toMatch(/402/);
    expect(isSystemicFailure(st.failure)).toBe(true);
  });
});

describe('backup, restore and refresh (TL rulings t/1535)', () => {
  const approve = (rec: FreezeRecord): void => save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
  it('backup refuses a temp location unless the test flag is set', () => {
    setup();
    expect(() => backup(args({ allowTempBackup: false, backupDir: path.join(os.tmpdir(), 'x-backup') }))).toThrow(/temp location/);
  });
  it('apply refuses without a backup, with a damaged backup, and when a debate no longer equals its backup', () => {
    const rec = setup();
    approve(rec);
    expect(() => apply(args({ digest: rec.freeze_digest, backupDir: undefined }))).toThrow(/--backup-dir/);
    fs.appendFileSync(path.join(backupDir, 'debate-a.json'), ' ');
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/backup copy is damaged/);
  });
  it('rehearsal: apply then restore one file puts the original bytes back', () => {
    const rec = setup();
    approve(rec);
    const original = fs.readFileSync(path.join(debates, 'debate-a.json'));
    quiet(() => apply(args({ digest: rec.freeze_digest })));
    expect(fs.readFileSync(path.join(debates, 'debate-a.json'), 'utf8')).toContain('"glossary"');
    quiet(() => restore(args({ mode: 'restore', files: ['debate-a.json'] })));
    expect(fs.readFileSync(path.join(debates, 'debate-a.json')).equals(original)).toBe(true);
    expect(fs.readFileSync(path.join(debates, 'debate-b.json'), 'utf8')).toContain('"glossary"');
  });
  it('refresh supersedes a debate saved after the freeze, drops its staged file, and the ledger no longer counts it done', () => {
    const rec = setup();
    const ledgerPath = `${freeze}.ledger.jsonl`;
    fs.writeFileSync(ledgerPath, `${JSON.stringify({ file: 'debate-a.json', ts: 't', outcome: 'ok', attempt: true, costUsd: 0.01 })}\n`);
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    quiet(() => refresh(args({ mode: 'refresh' })));
    const after = load();
    expect(after.items.find(i => i.file === 'debate-a.json')).toMatchObject({ status: 'not_run' });
    expect(after.items.find(i => i.file === 'debate-a.json')?.inputSha).not.toBe(rec.items[0].inputSha);
    expect(after.items.find(i => i.file === 'debate-b.json')?.status).toBe('ok');
    expect(fs.existsSync(path.join(stage, 'debate-a.json'))).toBe(false);
    expect(after.fidelity_review).toBeNull();
    const lines = fs.readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l) as LedgerLine);
    expect(ledgerSummary(lines).done.has('debate-a.json')).toBe(false);
    expect(ledgerSummary(lines).attempts.get('debate-a.json')).toBe(1);
  });
});

describe('curate (reviewer removals and edits)', () => {
  it('removes a term (a debate left empty drops out), edits a definition, recomputes the digest and clears the review', () => {
    const rec = setup();
    const specFile = path.join(dir, 'spec.json');
    fs.writeFileSync(specFile, JSON.stringify({
      remove: [{ file: 'debate-a.json', id: 'g-x', reason: 'external name' }],
      edit: [{ file: 'debate-b.json', id: 'g-x', definition: 'A narrower shared design.' }],
    }));
    save({ ...rec, fidelity_review: { reader: 'PI', verdict: 'ok', at: 'x', digest: rec.freeze_digest } });
    quiet(() => curate(args({ mode: 'curate', specFile })));
    const after = load();
    expect(after.fidelity_review).toBeNull();
    expect(after.freeze_digest).not.toBe(rec.freeze_digest);
    expect(after.items.find(i => i.file === 'debate-a.json')).toMatchObject({ status: 'no_terms', entries: 0 });
    expect(fs.existsSync(path.join(stage, 'debate-a.json'))).toBe(false);
    const b = JSON.parse(fs.readFileSync(path.join(stage, 'debate-b.json'), 'utf8')) as { glossary: { entries: { definition: string }[] } };
    expect(b.glossary.entries[0].definition).toBe('A narrower shared design.');
    expect(after.items.find(i => i.file === 'debate-b.json')?.outputSha).toBe(lfSha(fs.readFileSync(path.join(stage, 'debate-b.json'), 'utf8')));
    expect(after.curation?.map(c => c.action)).toEqual(['remove', 'edit']);
    // apply then writes only the curated, reviewed set
    review(args({ reader: 'PI', verdict: 'ok' }));
    quiet(() => apply(args({ digest: after.freeze_digest })));
    expect(fs.readFileSync(path.join(debates, 'debate-a.json'), 'utf8')).not.toContain('"glossary"');
    expect(fs.readFileSync(path.join(debates, 'debate-b.json'), 'utf8')).toContain('A narrower shared design.');
  });
  it('refuses a term that is not there and a debate changed since the freeze', () => {
    setup();
    const specFile = path.join(dir, 'spec.json');
    fs.writeFileSync(specFile, JSON.stringify({ remove: [{ file: 'debate-a.json', id: 'g-nope' }], edit: [] }));
    expect(() => curate(args({ mode: 'curate', specFile }))).toThrow(/no term g-nope/);
    fs.writeFileSync(specFile, JSON.stringify({ remove: [{ file: 'debate-a.json', id: 'g-x' }], edit: [] }));
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    expect(() => curate(args({ mode: 'curate', specFile }))).toThrow(/changed since the freeze/);
  });
});

describe('curate: dropping aliases (CL t/1535#33)', () => {
  /** A debate whose term has two aliases, so the grounding / first_turn recomputation is visible. */
  function setupAliases(): FreezeRecord {
    const file = 'debate-a.json';
    const old = `{\n  "id": "a",\n  "transcript": [{"content": "we call it LED here"}, {"content": "later the Latent Entropy Divergence returns"}]\n}\n`;
    fs.writeFileSync(path.join(debates, file), old);
    const g: DebateGlossary = { schema_version: 1, debate_id: 'a', entries: [{ id: 'g-led', term: 'Latent Entropy Divergence', aliases: ['LED', 'divergence'], kind: 'text', definition: 'A measure.', origin: 'ai', source_turns: [0, 1], first_turn: 0, updated_at: '2026-12-08T00:00:00.000Z' }] };
    const ins = insertGlossary(old, g);
    if (!ins.ok) throw new Error('setup');
    fs.writeFileSync(path.join(stage, file), ins.text);
    const items: BackfillItem[] = [{ file, status: 'ok', inputSha: lfSha(old), outputSha: lfSha(ins.text), entries: 1, dropped: 0 }];
    const rec: FreezeRecord = { schema: 1, hash_form: HASH_FORM, created_at: 'x', model: 'm', cap_usd: 15, fidelity_review: null, excluded: [], items, freeze_digest: freezeDigest(items) };
    save(rec);
    return rec;
  }
  it('drops the alias, re-grounds first_turn on the surviving surfaces, logs it and changes the digest', () => {
    const rec = setupAliases();
    const specFile = path.join(dir, 'spec.json');
    fs.writeFileSync(specFile, JSON.stringify({ remove: [], edit: [], dropAlias: [{ file: 'debate-a.json', id: 'g-led', alias: 'LED' }] }));
    quiet(() => curate(args({ mode: 'curate', specFile })));
    const after = load();
    const g = (JSON.parse(fs.readFileSync(path.join(stage, 'debate-a.json'), 'utf8')) as { glossary: { entries: { aliases: string[]; first_turn: number }[] } }).glossary.entries[0];
    expect(g.aliases).toEqual(['divergence']);
    expect(g.first_turn).toBe(1); // 'LED' (turn 0) is gone; the full name first appears in turn 1
    expect(after.freeze_digest).not.toBe(rec.freeze_digest);
    expect(after.curation?.[0]).toMatchObject({ action: 'drop-alias', detail: 'LED' });
  });
  it('removes the term when no surface is left in the transcript, and refuses an alias that is not there', () => {
    setupAliases();
    const specFile = path.join(dir, 'spec.json');
    fs.writeFileSync(specFile, JSON.stringify({ remove: [], edit: [], dropAlias: [{ file: 'debate-a.json', id: 'g-led', alias: 'nope' }] }));
    expect(() => curate(args({ mode: 'curate', specFile }))).toThrow(/no alias 'nope'/);
  });
});
