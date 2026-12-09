// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateDebateGlossary } from './debateGlossary.js';
import type { LinkRegistries } from './glossaryLinks.js';
import { rollbackNonEntityLinks, runRollback } from './glossaryLinkRollback.js';

const NOW = '2026-12-08T12:00:00.000Z';
const e = (id: string, over: Record<string, unknown>) => ({ id, term: id.slice(2), aliases: [], origin: 'admin', source_turns: [], updated_at: NOW, ...over });
const regs: LinkRegistries = {
  organization: id => (id === 'org-014' ? { id, name: 'NIST', description: 'US standards body.', internal: 'X' } : undefined),
  vocabulary: c => (c === 'v' ? { canonical_form: 'v', display_form: 'V', definition: 'A *markdown* [link](http://x) definition.' } : undefined),
};
const GLOSS = {
  schema_version: 1, debate_id: 'd1',
  entries: [
    e('g-nist', { kind: 'entity', link: { kind: 'organization', id: 'org-014' } }),
    e('g-vocab', { kind: 'entity', link: { kind: 'vocabulary', id: 'term:v' } }),
    e('g-gone', { kind: 'entity', link: { kind: 'organization', id: 'org-404' } }),
    e('g-ent', { kind: 'entity', link: { kind: 'entity', id: 'ent-1' }, entity_ref: 'ent-1' }),
    e('g-old', { kind: 'entity', entity_ref: 'ent-2' }),
    e('g-text', { kind: 'text', definition: 'Plain.' }),
  ],
};

describe('rollbackNonEntityLinks', () => {
  it('turns non-entity links into valid text, drops unresolved ones, leaves entity and text entries alone', () => {
    const { glossary, changes } = rollbackNonEntityLinks(GLOSS as never, regs, NOW);
    expect(changes.map(c => `${c.id}:${c.action}`)).toEqual(['g-nist:to_text', 'g-vocab:to_text', 'g-gone:dropped_unresolved']);
    expect(glossary.entries.map(x => x.id)).toEqual(['g-nist', 'g-vocab', 'g-ent', 'g-old', 'g-text']);
    expect(glossary.entries[0]).toMatchObject({ kind: 'text', definition: 'US standards body.' });
    expect(glossary.entries[0].link).toBeUndefined();
    expect(glossary.entries[2]).toEqual(GLOSS.entries[3]);
    // the definition has its markdown stripped, so the OLD reader rules (no flag) accept the result
    expect(validateDebateGlossary(glossary).ok).toBe(true);
  });
  it('is idempotent', () => {
    const once = rollbackNonEntityLinks(GLOSS as never, regs, NOW).glossary;
    const twice = rollbackNonEntityLinks(once, regs, NOW);
    expect(twice.changes).toEqual([]);
    expect(twice.glossary).toEqual(once);
  });
});

describe('runRollback (rehearsal on a copy)', () => {
  let dir: string; let bk: string;
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lr-d-')); bk = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lr-b-')), 'bk'); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(path.dirname(bk), { recursive: true, force: true }); vi.restoreAllMocks(); });
  const put = (n: string, text: string) => fs.writeFileSync(path.join(dir, n), text);
  const get = (n: string) => fs.readFileSync(path.join(dir, n), 'utf8');
  const quiet = <T>(f: () => T): T => { vi.spyOn(console, 'log').mockImplementation(() => {}); try { return f(); } finally { vi.restoreAllMocks(); } };

  it('dry-run writes nothing', () => {
    put('debate-a-glossary.json', JSON.stringify(GLOSS));
    const before = get('debate-a-glossary.json');
    const r = quiet(() => runRollback({ mode: 'dry-run', debatesDir: dir }, regs));
    expect(r).toMatchObject({ files: 1, changes: 3, dropped: 1 });
    expect(get('debate-a-glossary.json')).toBe(before);
    expect(fs.existsSync(bk)).toBe(false);
  });
  it('apply backs up the exact prior bytes first, rewrites, preserves CRLF, and restore returns the originals', () => {
    const crlf = JSON.stringify(GLOSS, null, 2).replace(/\n/g, '\r\n');
    put('debate-a-glossary.json', crlf);
    put('debate-b-glossary.json', JSON.stringify({ ...GLOSS, entries: [GLOSS.entries[3]] })); // entity only: untouched
    put('debate-c.json', '{"not":"a glossary file"}');
    const r = quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs));
    expect(r).toMatchObject({ scanned: 3, files: 1, changes: 3 }); // debate-c.json has no glossary key: scanned, left alone
    expect(fs.readFileSync(path.join(bk, 'debate-a-glossary.json'), 'utf8')).toBe(crlf);
    expect(get('debate-a-glossary.json')).toContain('\r\n');
    const after = validateDebateGlossary(JSON.parse(get('debate-a-glossary.json')));
    expect(after.ok).toBe(true);
    expect(get('debate-b-glossary.json')).toBe(JSON.stringify({ ...GLOSS, entries: [GLOSS.entries[3]] }));
    quiet(() => runRollback({ mode: 'restore', debatesDir: dir, backupDir: bk }));
    expect(get('debate-a-glossary.json')).toBe(crlf);
  });
  it('apply is idempotent: a second run finds nothing to change', () => {
    put('debate-a-glossary.json', JSON.stringify(GLOSS));
    quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs));
    const r = quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: path.join(path.dirname(bk), 'bk2'), allowTempBackup: true }, regs));
    expect(r).toMatchObject({ files: 0, changes: 0 });
  });
  it('refuses a temp backup location', () => {
    put('debate-a-glossary.json', JSON.stringify(GLOSS));
    expect(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk }, regs)).toThrow(/temp location/);
    expect(JSON.parse(get('debate-a-glossary.json')).entries[0].link).toBeDefined();
  });
  it('stops at the first file whose read-back differs, with its original already saved', () => {
    put('debate-a-glossary.json', JSON.stringify(GLOSS));
    put('debate-b-glossary.json', JSON.stringify(GLOSS));
    const real = fs.readFileSync.bind(fs);
    let n = 0;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((p: fs.PathOrFileDescriptor, o?: unknown) => {
      const out = real(p as never, o as never) as string | Buffer;
      return typeof out === 'string' && String(p).endsWith('debate-a-glossary.json') && ++n >= 2 ? `${out} ` : out;
    }) as typeof fs.readFileSync);
    expect(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs)).toThrow(/read-back differs/);
    vi.restoreAllMocks();
    expect(fs.existsSync(path.join(bk, 'debate-a-glossary.json'))).toBe(true);
    expect(fs.existsSync(path.join(bk, 'debate-b-glossary.json'))).toBe(false);
  });

  // t/1619: the hosted glossaries live INSIDE the debate JSON (community blobs, desktop sessions), not in admin files.
  describe('a glossary inside a debate document', () => {
    const docOf = (g: unknown) => JSON.stringify({ id: 'x', title: 'T', transcript: [{ id: 'e0', content: 'keep this' }], glossary: g, community_metadata: { n: 1 } }, null, 2);

    it('rewrites only the glossary key, keeps the other keys and the missing trailing newline, and restore is byte-identical', () => {
      const raw = docOf(GLOSS);
      expect(raw.endsWith('\n')).toBe(false);
      put('debate-x.json', raw);
      const r = quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs));
      expect(r).toMatchObject({ files: 1, changes: 3, dropped: 1 });
      const after = JSON.parse(get('debate-x.json'));
      expect(Object.keys(after)).toEqual(['id', 'title', 'transcript', 'glossary', 'community_metadata']);
      expect(after.transcript).toEqual([{ id: 'e0', content: 'keep this' }]);
      expect(after.community_metadata).toEqual({ n: 1 });
      expect(after.glossary.entries.map((x: { id: string }) => x.id)).toEqual(['g-nist', 'g-vocab', 'g-ent', 'g-old', 'g-text']);
      expect(after.glossary.entries.some((x: { link?: unknown; kind: string }) => x.kind === 'text' && x.link === undefined)).toBe(true);
      expect(get('debate-x.json').endsWith('\n')).toBe(false);
      expect(validateDebateGlossary(after.glossary).ok).toBe(true);
      quiet(() => runRollback({ mode: 'restore', debatesDir: dir, backupDir: bk }));
      expect(get('debate-x.json')).toBe(raw);
    });
    it('leaves a debate with no glossary, one without non-entity links, and a non-debate-shaped file byte-identical and unsaved', () => {
      const none = JSON.stringify({ id: 'n', transcript: [] }, null, 2);
      const entityOnly = docOf({ ...GLOSS, entries: [GLOSS.entries[3]] });
      put('debate-none.json', none);
      put('debate-entity.json', entityOnly);
      const r = quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs));
      expect(r).toMatchObject({ scanned: 2, files: 0, changes: 0 });
      expect(get('debate-none.json')).toBe(none);
      expect(get('debate-entity.json')).toBe(entityOnly);
    });
    it('dry-run on a debate document writes nothing and reports it', () => {
      const raw = docOf(GLOSS);
      put('debate-x.json', raw);
      expect(quiet(() => runRollback({ mode: 'dry-run', debatesDir: dir }, regs))).toMatchObject({ files: 1, changes: 3 });
      expect(get('debate-x.json')).toBe(raw);
    });
    it('keeps a byte-order mark', () => {
      put('debate-x.json', `\uFEFF${docOf(GLOSS)}`);
      quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs));
      expect(get('debate-x.json').charCodeAt(0)).toBe(0xFEFF);
    });
  });

  it('keeps the fields the validator does not know (audit stamps, _saveVersion, an entry extra) when it rewrites an admin file', () => {
    const withExtras = {
      ...GLOSS, updated_by: 'admin-1', _saveVersion: 7,
      entries: GLOSS.entries.map((x, i) => (i === 3 ? { ...x, approved_by: 'admin-1', x_audit: 'keep me' } : x)),
    };
    put('debate-a-glossary.json', JSON.stringify(withExtras, null, 2));
    quiet(() => runRollback({ mode: 'apply', debatesDir: dir, backupDir: bk, allowTempBackup: true }, regs));
    const after = JSON.parse(get('debate-a-glossary.json'));
    expect(after.updated_by).toBe('admin-1');
    expect(after._saveVersion).toBe(7);
    expect(after.entries.find((x: { id: string }) => x.id === 'g-ent')).toMatchObject({ approved_by: 'admin-1', x_audit: 'keep me' });
  });
});
