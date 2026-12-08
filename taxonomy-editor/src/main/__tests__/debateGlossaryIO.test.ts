// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1530: desktop glossary file IO. No Electron import, so this runs the real module against a temp dir.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { GLOSSARY_MAX_ENTRIES } from '../../../../lib/debate/debateGlossary.js';
import {
  checkDebateGlossary,
  glossaryFileName,
  loadGlossaryFile,
  saveGlossaryFile,
} from '../debateGlossaryIO.js';
import type { DebateGlossary, DebateGlossaryEntry } from '../debateGlossaryTypes.js';

const ID = 'b6fd58f0';
const TURNS = 40;

function entry(over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry {
  return {
    id: 'g-merged-design', term: 'the merged design', aliases: ['merged design'], kind: 'text',
    definition: 'A fiduciary collective with reversion, custodian records and floor payments.',
    origin: 'admin', source_turns: [22, 30], updated_at: '2026-12-07T18:00:00.000Z', ...over,
  };
}
const glossary = (entries: DebateGlossaryEntry[]): DebateGlossary => ({ schema_version: 1, debate_id: ID, entries });

describe('debate glossary file IO (t/1530)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('stores the file beside the debate, named like the comments file', () => {
    expect(glossaryFileName(ID)).toBe(`debate-${ID}-glossary.json`);
    expect(() => glossaryFileName('../escape')).toThrow();
  });

  it('loads an empty glossary with version "" when there is no file', () => {
    expect(loadGlossaryFile(dir, ID)).toEqual({ glossary: glossary([]), version: '' });
  });

  it('round-trips a save and returns the version a later save must present', () => {
    const first = saveGlossaryFile(dir, ID, glossary([entry()]), '', TURNS);
    const loaded = loadGlossaryFile(dir, ID);
    expect(loaded.glossary.entries[0].term).toBe('the merged design');
    expect(loaded.version).toBe(first.version);
    expect(fs.existsSync(path.join(dir, `debate-${ID}-glossary.json.tmp`))).toBe(false);
    const second = saveGlossaryFile(dir, ID, glossary([entry({ definition: 'Changed.' })]), first.version, TURNS);
    expect(second.version).not.toBe(first.version);
  });

  it('refuses a stale baseVersion and leaves the file untouched (HLD §4a condition 8)', () => {
    const first = saveGlossaryFile(dir, ID, glossary([entry()]), '', TURNS);
    saveGlossaryFile(dir, ID, glossary([entry({ definition: 'Other window.' })]), first.version, TURNS);
    const before = fs.readFileSync(path.join(dir, glossaryFileName(ID)), 'utf-8');
    expect(() => saveGlossaryFile(dir, ID, glossary([entry({ definition: 'Stale.' })]), first.version, TURNS)).toThrow(/changed since it was loaded/);
    expect(fs.readFileSync(path.join(dir, glossaryFileName(ID)), 'utf-8')).toBe(before);
  });

  it('refuses a first save that claims a base version when no file exists', () => {
    expect(() => saveGlossaryFile(dir, ID, glossary([entry()]), 'abc', TURNS)).toThrow(/changed since it was loaded/);
  });

  it('reports a corrupt file instead of returning an empty glossary', () => {
    fs.writeFileSync(path.join(dir, glossaryFileName(ID)), '{not json');
    expect(() => loadGlossaryFile(dir, ID)).toThrow(/not valid JSON/);
  });

  describe('validation names the failing field', () => {
    const cases: Array<[string, Partial<DebateGlossaryEntry>, RegExp]> = [
      ['empty term', { term: '' }, /entries\[0\]\.term/],
      ['term over 80 characters', { term: 'x'.repeat(81) }, /entries\[0\]\.term/],
      ['11 aliases', { aliases: Array.from({ length: 11 }, (_, i) => `a${i}`) }, /entries\[0\]\.aliases/],
      ['definition over 60 words', { definition: Array.from({ length: 61 }, () => 'w').join(' ') }, /at most 60 words/],
      ['HTML in a definition', { definition: 'a <b>bold</b> claim' }, /plain text/],
      ['a Markdown link in a definition', { definition: 'see [this](http://x.test)' }, /plain text/],
      ['text entry with an entity_ref', { entity_ref: 'ent-467' }, /entries\[0\]\.entity_ref not allowed/],
      ['entity entry with a definition', { kind: 'entity', entity_ref: 'ent-467' }, /entries\[0\]\.definition not allowed/],
      ['entity_ref that is not an entity', { kind: 'entity', definition: undefined, entity_ref: 'pol-001' }, /entries\[0\]\.entity_ref/],
      ['source_turn beyond the transcript', { source_turns: [TURNS] }, /source_turns\[0\] must be an integer in 0\.\.39/],
      ['non-integer source_turn', { source_turns: [1.5] }, /source_turns\[0\]/],
      ['bad origin', { origin: 'robot' as never }, /origin/],
      ['bad date', { updated_at: 'yesterday' }, /updated_at/],
      ['id without g- prefix', { id: 'merged' }, /entries\[0\]\.id/],
    ];
    it.each(cases)('%s', (_name, over, message) => {
      expect(() => checkDebateGlossary(glossary([entry(over)]), ID, TURNS)).toThrow(message);
    });

    it('accepts a valid entity-linked entry', () => {
      const e = entry({ id: 'g-cppa', term: 'California Privacy Protection Agency', kind: 'entity', definition: undefined, entity_ref: 'ent-467' });
      delete e.definition;
      expect(() => checkDebateGlossary(glossary([e]), ID, TURNS)).not.toThrow();
    });

    it('refuses a duplicate id, a wrong debate_id and a wrong schema_version', () => {
      expect(() => checkDebateGlossary(glossary([entry(), entry()]), ID, TURNS)).toThrow(/duplicate id/);
      expect(() => checkDebateGlossary({ ...glossary([]), debate_id: 'other' }, ID, TURNS)).toThrow(/debate_id/);
      expect(() => checkDebateGlossary({ ...glossary([]), schema_version: 2 }, ID, TURNS)).toThrow(/schema_version/);
    });

    it('refuses more than 200 entries; 200 maximal entries are over the 256 KB limit and nothing is written', () => {
      const many = Array.from({ length: GLOSSARY_MAX_ENTRIES + 1 }, (_, i) => entry({ id: `g-${i}`, term: `t${i}` }));
      expect(() => checkDebateGlossary(glossary(many), ID, TURNS)).toThrow(/at most 200 entries/);
      const words = Array.from({ length: 60 }, () => 'wordwordwo').join(' ');
      const full = Array.from({ length: 200 }, (_, i) => entry({ id: `g-${i}`, term: 'x'.repeat(70) + i, definition: words, aliases: Array.from({ length: 10 }, (_, j) => `${'a'.repeat(70)}${i}-${j}`) }));
      expect(() => saveGlossaryFile(dir, ID, glossary(full), '', TURNS)).toThrow(/larger than 262144 bytes/);
      expect(fs.existsSync(path.join(dir, glossaryFileName(ID)))).toBe(false);
    });
  });
});

describe('the audit stamp is stamped by main, not taken from the renderer (t/1565)', () => {
  let dir: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glossary-audit-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
  const T1 = '2026-12-08T10:00:00.000Z';
  const T2 = '2026-12-08T11:00:00.000Z';

  it('overwrites a forged approved_by and updated_at on a new entry', () => {
    saveGlossaryFile(dir, ID, glossary([entry({ approved_by: 'someone-else', updated_at: '2001-01-01T00:00:00.000Z' })]), '', TURNS, { now: T1 });
    const saved = loadGlossaryFile(dir, ID).glossary.entries[0];
    expect(saved.approved_by).toBe('desktop-admin');
    expect(saved.updated_at).toBe(T1);
  });

  it('fills updated_at when the renderer omits it', () => {
    const e = entry();
    delete (e as Partial<DebateGlossaryEntry>).updated_at;
    saveGlossaryFile(dir, ID, glossary([e]), '', TURNS, { now: T1 });
    expect(loadGlossaryFile(dir, ID).glossary.entries[0].updated_at).toBe(T1);
  });

  it('strips a forged approved_by from an unchanged entry that was stored without one (trust boundary)', () => {
    // A file written before main stamped anything: the stored entry has no approved_by.
    const stored = glossary([entry()]);
    fs.writeFileSync(path.join(dir, glossaryFileName(ID)), JSON.stringify(stored, null, 2));
    const { version } = loadGlossaryFile(dir, ID);
    // The renderer sends the same entry back, unchanged, with an approved_by it made up.
    saveGlossaryFile(dir, ID, glossary([entry({ approved_by: 'forged-admin' })]), version, TURNS, { now: T2 });
    const saved = loadGlossaryFile(dir, ID).glossary.entries[0];
    expect(saved).not.toHaveProperty('approved_by');
    expect(saved.updated_at).toBe(entry().updated_at); // unchanged entry keeps its stored time too
  });

  it('keeps the earlier stamp on an unchanged entry (even if the renderer forges a new one) and restamps a changed one', () => {
    const first = saveGlossaryFile(dir, ID, glossary([entry(), entry({ id: 'g-other', term: 'other' })]), '', TURNS, { now: T1, actor: 'first-admin' });
    const forged = glossary([entry({ approved_by: 'forged', updated_at: T2 }), entry({ id: 'g-other', term: 'other', definition: 'Changed.' })]);
    saveGlossaryFile(dir, ID, forged, first.version, TURNS, { now: T2, actor: 'second-admin' });
    const [kept, changed] = loadGlossaryFile(dir, ID).glossary.entries;
    expect(kept).toMatchObject({ approved_by: 'first-admin', updated_at: T1 });
    expect(changed).toMatchObject({ approved_by: 'second-admin', updated_at: T2, definition: 'Changed.' });
  });
});
