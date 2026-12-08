// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { transcriptSha, matchPlanToFrozen, localSourceFromDisk, assertBoundToDigest, main, type PlanItem, type LocalSource } from './communityGlossaryMatch.js';
import { freezeDigest, lfSha } from './glossaryBackfillCore.js';
import type { DebateGlossary } from './debateGlossary.js';

// Golden vectors shared with Community's transcriptSha (communityGlossaryWrite.ts): both must produce these hashes.
const V1 = [{ id: 'a', speaker: 'safetyist', content: 'Line one.\r\nLine two.\rLine three. ' }, { speaker: 'skeptic', content: 'x' }, { id: 3, content: null }];
const V1_LF = [{ id: 'a', speaker: 'safetyist', content: 'Line one.\nLine two.\nLine three. ' }, { speaker: 'skeptic', content: 'x' }, { id: 3, content: null }];
const GOLDEN_EMPTY = '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';
const GOLDEN_V1 = '71c5032c02417dac6781f8c258a7aa92c76e36e5c4e049a728295a11142d9593';

describe('transcriptSha', () => {
  it('matches the golden vectors (the same ones Community pins)', () => {
    expect(transcriptSha([])).toBe(GOLDEN_EMPTY);
    expect(transcriptSha('not an array')).toBe(GOLDEN_EMPTY);
    expect(transcriptSha(V1)).toBe(GOLDEN_V1);
  });
  it('treats CRLF and lone CR as LF, keeps whitespace, and depends on order and count', () => {
    expect(transcriptSha(V1)).toBe(transcriptSha(V1_LF));
    expect(transcriptSha([{ content: 'a ' }])).not.toBe(transcriptSha([{ content: 'a' }]));
    expect(transcriptSha([{ content: 'a' }, { content: 'b' }])).not.toBe(transcriptSha([{ content: 'b' }, { content: 'a' }]));
    expect(transcriptSha([{ content: 'a' }])).not.toBe(transcriptSha([{ content: 'a' }, { content: 'a' }]));
  });
  it('ignores fields other than id, speaker and content, and tolerates junk entries', () => {
    expect(transcriptSha([{ id: 'a', speaker: 's', content: 'c', metadata: { x: 1 } }])).toBe(transcriptSha([{ id: 'a', speaker: 's', content: 'c' }]));
    expect(() => transcriptSha([null, 3, 'x', undefined])).not.toThrow();
  });
});

const transcript = [{ id: 't0', speaker: 'a', content: 'We call it the merged design.' }, { id: 't1', speaker: 'b', content: 'ok' }];
const frozenGlossary: DebateGlossary = {
  schema_version: 1, debate_id: 'local-1',
  entries: [{ id: 'g-merged-design', term: 'merged design', aliases: [], kind: 'text', definition: 'The shared proposal.', origin: 'ai', source_turns: [0], first_turn: 0, updated_at: '2026-12-08T00:00:00.000Z' }],
};
const item = (over: Partial<PlanItem> = {}): PlanItem => ({ id: 'c1', original_id: 'local-1', transcriptSha: transcriptSha(transcript), transcriptLength: 2, hasGlossary: false, version: 'v1', ...over });
const local = (over: Partial<LocalSource> = {}): LocalSource => ({
  transcriptOf: id => (id === 'local-1' ? transcript : undefined),
  frozenGlossaryOf: id => (id === 'local-1' ? frozenGlossary : undefined),
  ...over,
});

describe('matchPlanToFrozen', () => {
  it('reuses the frozen glossary when the transcripts are equal, with the community id as debate_id and the plan version pinned', () => {
    const r = matchPlanToFrozen([item()], local());
    expect(r.needGeneration).toEqual([]);
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0]).toMatchObject({ id: 'c1', expectedVersion: 'v1', source: 'frozen', transcriptSha: transcriptSha(transcript) });
    expect(r.entries[0].glossary.debate_id).toBe('c1');
    expect(r.entries[0].glossary.entries[0].term).toBe('merged design');
    expect(frozenGlossary.debate_id).toBe('local-1'); // the frozen object is not mutated
  });
  it('always carries expectedVersion (never empty) for every entry', () => {
    const r = matchPlanToFrozen([item({ id: 'c1', version: 'etag-1' }), item({ id: 'c2', version: 'etag-2' })], local());
    expect(r.entries.map(e => e.expectedVersion)).toEqual(['etag-1', 'etag-2']);
  });
  it('leaves a debate that already has a glossary alone', () => {
    const r = matchPlanToFrozen([item({ hasGlossary: true })], local());
    expect(r.alreadyHave).toEqual(['c1']);
    expect(r.entries).toEqual([]);
    expect(r.needGeneration).toEqual([]);
  });
  it('sends each unmatched case to generation with its reason', () => {
    const r = matchPlanToFrozen([
      item({ id: 'no-orig', original_id: null }),
      item({ id: 'no-local', original_id: 'gone' }),
      item({ id: 'changed', transcriptSha: 'deadbeef' }),
      item({ id: 'no-frozen' }),
    ], local({ frozenGlossaryOf: () => undefined }));
    expect(Object.fromEntries(r.needGeneration.map(n => [n.id, n.reason]))).toEqual({ 'no-orig': 'no_original_id', 'no-local': 'local_debate_missing', changed: 'transcript_differs', 'no-frozen': 'no_frozen_glossary' });
    expect(r.entries).toEqual([]);
  });
  it('does not reuse a glossary whose turn indexes do not fit the community transcript length', () => {
    const r = matchPlanToFrozen([item({ transcriptLength: 0 })], local());
    expect(r.entries).toEqual([]);
    expect(r.needGeneration[0].reason).toBe('no_frozen_glossary');
  });
});

describe('localSourceFromDisk', () => {
  it('serves transcripts from the debates dir and glossaries only for ok, non-excluded freeze items', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgm-'));
    try {
      const debates = path.join(dir, 'debates'); const stage = path.join(dir, 'stage'); fs.mkdirSync(debates); fs.mkdirSync(stage);
      for (const id of ['ok1', 'excl', 'nt']) fs.writeFileSync(path.join(debates, `debate-${id}.json`), JSON.stringify({ transcript }));
      for (const id of ['ok1', 'excl']) fs.writeFileSync(path.join(stage, `debate-${id}.json`), JSON.stringify({ glossary: { ...frozenGlossary, debate_id: id } }));
      const freeze = path.join(dir, 'freeze.json');
      fs.writeFileSync(freeze, JSON.stringify({ items: [{ file: 'debate-ok1.json', status: 'ok' }, { file: 'debate-excl.json', status: 'ok' }, { file: 'debate-nt.json', status: 'no_terms' }], excluded: ['debate-excl.json'] }));
      const src = localSourceFromDisk(debates, freeze, stage);
      expect(src.transcriptOf('ok1')).toEqual(transcript);
      expect(src.transcriptOf('missing')).toBeUndefined();
      expect(src.frozenGlossaryOf('ok1')?.debate_id).toBe('ok1');
      expect(src.frozenGlossaryOf('excl')).toBeUndefined();
      expect(src.frozenGlossaryOf('nt')).toBeUndefined();
      expect(src.frozenGlossaryOf('nope')).toBeUndefined();
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});

describe('assertBoundToDigest', () => {
  function setup(): { dir: string; freeze: string; stage: string; digest: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgm-bind-'));
    const stage = path.join(dir, 'stage');
    fs.mkdirSync(stage);
    const out = '{"glossary":{"entries":[]}}\n';
    fs.writeFileSync(path.join(stage, 'debate-a.json'), out);
    const items = [{ file: 'debate-a.json', status: 'ok', inputSha: 'in', outputSha: lfSha(out) }];
    const digest = freezeDigest(items as never, []);
    const freeze = path.join(dir, 'freeze.json');
    fs.writeFileSync(freeze, JSON.stringify({ items, excluded: [], freeze_digest: digest }));
    return { dir, freeze, stage, digest };
  }
  it('accepts the exact digest', () => {
    const s = setup();
    expect(() => assertBoundToDigest(s.freeze, s.stage, s.digest)).not.toThrow();
    fs.rmSync(s.dir, { recursive: true, force: true });
  });
  it('refuses another digest, an edited freeze, and a staged file changed after the freeze', () => {
    const s = setup();
    expect(() => assertBoundToDigest(s.freeze, s.stage, 'a'.repeat(64))).toThrow(/not the required/);
    const rec = JSON.parse(fs.readFileSync(s.freeze, 'utf8'));
    rec.items[0].outputSha = 'b'.repeat(64);
    fs.writeFileSync(s.freeze, JSON.stringify(rec));
    expect(() => assertBoundToDigest(s.freeze, s.stage, s.digest)).toThrow(/edited after the digest/);
    rec.items[0].outputSha = lfSha('{"glossary":{"entries":[]}}\n');
    fs.writeFileSync(s.freeze, JSON.stringify(rec));
    fs.writeFileSync(path.join(s.stage, 'debate-a.json'), '{"glossary":{"entries":[{"x":1}]}}\n');
    expect(() => assertBoundToDigest(s.freeze, s.stage, s.digest)).toThrow(/staged output/);
    fs.rmSync(s.dir, { recursive: true, force: true });
  });
  it('treats CRLF in a staged file as the same bytes (LF-normalised sha)', () => {
    const s = setup();
    fs.writeFileSync(path.join(s.stage, 'debate-a.json'), '{"glossary":{"entries":[]}}\r\n');
    expect(() => assertBoundToDigest(s.freeze, s.stage, s.digest)).not.toThrow();
    fs.rmSync(s.dir, { recursive: true, force: true });
  });
});

describe('match CLI is bound to the digest (Quality survivors on #6363)', () => {
  function setupFreeze(): { dir: string; freeze: string; stage: string; digest: string } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgm-cli-'));
    const stage = path.join(dir, 'stage');
    fs.mkdirSync(stage);
    const out = '{"glossary":{"entries":[]}}\n';
    fs.writeFileSync(path.join(stage, 'debate-a.json'), out);
    const items = [{ file: 'debate-a.json', status: 'ok', inputSha: 'in', outputSha: lfSha(out) }];
    const digest = freezeDigest(items as never, []);
    const freeze = path.join(dir, 'freeze.json');
    fs.writeFileSync(freeze, JSON.stringify({ items, excluded: [], freeze_digest: digest }));
    return { dir, freeze, stage, digest };
  }
  const argv = (s: { freeze: string; stage: string; dir: string }, digest?: string): string[] => [
    'match', '--plan', path.join(s.dir, 'NO-SUCH-PLAN.json'), '--debates-dir', s.dir, '--freeze', s.freeze, '--stage-dir', s.stage,
    ...(digest === undefined ? [] : ['--digest', digest]), '--out', path.join(s.dir, 'out.json'),
  ];
  it('refuses a wrong --digest before it reads the plan (the plan path does not exist, so reaching it would be a different error)', () => {
    const s = setupFreeze();
    expect(() => main(argv(s, 'f'.repeat(64)))).toThrow(/not the required/);
    expect(fs.existsSync(path.join(s.dir, 'out.json'))).toBe(false);
    fs.rmSync(s.dir, { recursive: true, force: true });
  });
  it('refuses a missing --digest before it reads the plan', () => {
    const s = setupFreeze();
    expect(() => main(argv(s))).toThrow(/Missing --digest/);
    fs.rmSync(s.dir, { recursive: true, force: true });
  });
  it('with the right --digest it gets past the binding (and fails only on the missing plan)', () => {
    const s = setupFreeze();
    expect(() => main(argv(s, s.digest))).toThrow(/NO-SUCH-PLAN/);
    fs.rmSync(s.dir, { recursive: true, force: true });
  });
});

describe('assertBoundToDigest honours the excluded list', () => {
  it('an excluded item whose staged file is missing or different must not refuse, and the digest counts only the non-excluded items', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgm-excl-'));
    const stage = path.join(dir, 'stage');
    fs.mkdirSync(stage);
    const outA = '{"glossary":{"entries":[]}}\n';
    fs.writeFileSync(path.join(stage, 'debate-a.json'), outA);
    fs.writeFileSync(path.join(stage, 'debate-c.json'), 'DIFFERENT BYTES'); // excluded and not equal to its frozen sha
    // debate-b.json is excluded and has no staged file at all
    const items = [
      { file: 'debate-a.json', status: 'ok', inputSha: 'in-a', outputSha: lfSha(outA) },
      { file: 'debate-b.json', status: 'ok', inputSha: 'in-b', outputSha: 'b'.repeat(64) },
      { file: 'debate-c.json', status: 'ok', inputSha: 'in-c', outputSha: 'c'.repeat(64) },
    ];
    const excluded = ['debate-b.json', 'debate-c.json'];
    const digest = freezeDigest(items as never, excluded);
    expect(digest).not.toBe(freezeDigest(items as never, [])); // the digest only matches when excluded is honoured
    const freeze = path.join(dir, 'freeze.json');
    fs.writeFileSync(freeze, JSON.stringify({ items, excluded, freeze_digest: digest }));
    expect(() => assertBoundToDigest(freeze, stage, digest)).not.toThrow();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
