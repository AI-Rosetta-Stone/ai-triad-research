// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup, review, exclude, apply, verify, assertNoRunHere, type Args, type FreezeRecord } from './glossaryBackfillCli.js';
import { insertGlossary, lfSha, freezeDigest, HASH_FORM, type BackfillItem } from './glossaryBackfillCore.js';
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

/** Two debates (one LF, one CRLF), their staged outputs and a freeze over them. */
function setup(): FreezeRecord {
  const items: BackfillItem[] = [];
  for (const [file, eol] of [['debate-a.json', '\n'], ['debate-b.json', '\r\n']] as const) {
    const old = `{${eol}  "id": "${file}"${eol}}${eol}`;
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

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backfill-'));
  debates = path.join(dir, 'debates'); stage = path.join(dir, 'stage'); freeze = path.join(dir, 'freeze.json'); backupDir = path.join(dir, 'backup');
  fs.mkdirSync(debates); fs.mkdirSync(stage);
});
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('review / apply gating', () => {
  it('refuses apply with no review, a review of another digest, or a digest argument that is not the recomputed one', () => {
    const rec = setup();
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/fidelity_review/);
    review(args({ reader: 'Comp-Linguist', verdict: 'ok' }));
    expect(() => apply(args({ digest: 'deadbeef' }))).toThrow(/not all equal/);
    // a tampered stored digest is caught because apply recomputes it from the items
    const tampered = { ...load(), freeze_digest: 'deadbeef' };
    fs.writeFileSync(freeze, JSON.stringify(tampered));
    expect(() => apply(args({ digest: 'deadbeef' }))).toThrow(/not all equal/);
  });
  it('the author of the pass cannot review, and a review is bound to the digest', () => {
    setup();
    expect(() => review(args({ reader: 'Debate Engine', verdict: 'ok' }))).toThrow(/author/);
    review(args({ reader: 'PI', verdict: 'ok' }));
    expect(load().fidelity_review?.digest).toBe(load().freeze_digest);
  });
  it('applies both a LF and a CRLF file and verify passes in the LF hash form', () => {
    const rec = setup();
    review(args({ reader: 'PI', verdict: 'ok' }));
    apply(args({ digest: rec.freeze_digest }));
    for (const f of ['debate-a.json', 'debate-b.json']) expect(fs.readFileSync(path.join(debates, f), 'utf8')).toContain('"glossary"');
    const logs: string[] = [];
    const spy = (s: unknown) => { logs.push(String(s)); };
    const orig = console.log; console.log = spy as typeof console.log;
    try { verify(args({ mode: 'verify' })); } finally { console.log = orig; }
    expect(JSON.parse(logs[0]).problems).toEqual([]);
  });
  it('refuses when a debate changed since the freeze, or the stage directory holds a stray file', () => {
    const rec = setup();
    review(args({ reader: 'PI', verdict: 'ok' }));
    fs.writeFileSync(path.join(stage, 'stray.json'), '{}');
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/not completed items/);
    fs.rmSync(path.join(stage, 'stray.json'));
    fs.appendFileSync(path.join(debates, 'debate-a.json'), ' ');
    expect(() => apply(args({ digest: rec.freeze_digest }))).toThrow(/changed since the freeze/);
  });
});

describe('exclude', () => {
  it('drops a rejected file, recomputes the digest, clears the review and apply then writes only the rest', () => {
    const rec = setup();
    review(args({ reader: 'PI', verdict: 'ok' }));
    const out = console.log; console.log = (() => {}) as typeof console.log;
    try { exclude(args({ files: ['debate-b.json'] })); } finally { console.log = out; }
    const after = load();
    expect(after.excluded).toEqual(['debate-b.json']);
    expect(after.freeze_digest).not.toBe(rec.freeze_digest);
    expect(after.fidelity_review).toBeNull();
    expect(() => apply(args({ digest: after.freeze_digest }))).toThrow(/fidelity_review/);
    review(args({ reader: 'PI', verdict: 'ok' }));
    const out2 = console.log; console.log = (() => {}) as typeof console.log;
    try { apply(args({ digest: after.freeze_digest })); } finally { console.log = out2; }
    expect(fs.readFileSync(path.join(debates, 'debate-a.json'), 'utf8')).toContain('"glossary"');
    expect(fs.readFileSync(path.join(debates, 'debate-b.json'), 'utf8')).not.toContain('"glossary"');
  });
  it('refuses a file that is not a completed item', () => {
    setup();
    expect(() => exclude(args({ files: ['nope.json'] }))).toThrow(/unknown/);
  });
});

describe('dry run guard', () => {
  it('refuses to overwrite a freeze that already holds outputs, a digest or a review, unless forced', () => {
    setup();
    expect(() => assertNoRunHere(args())).toThrow(/already holds a run/);
    expect(() => assertNoRunHere(args({ forceOverwrite: true }))).not.toThrow();
    fs.writeFileSync(freeze, JSON.stringify({ schema: 1, items: [{ file: 'a', status: 'ok', inputSha: 'i' }], excluded: [], fidelity_review: null }));
    expect(() => assertNoRunHere(args())).not.toThrow();
  });
});
