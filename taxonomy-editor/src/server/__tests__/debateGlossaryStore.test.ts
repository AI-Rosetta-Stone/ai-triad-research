// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1528 (t/1524 B): the debate glossary admin file `debate-<id>-glossary.json`: one helper by (dir, id) shared by the
 * user-dir functions and Community's community-dir variant; versioned writes (a stale version is a 409); validation;
 * who/when stamped server-side and stripped from non-admin reads; a regenerated debate never touches the file;
 * anonymous parity. Real debateStore over an in-memory StorageBackend and a real AnonymousSessionStore in an mkdtemp dir.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as userContext from '../security/userContext.js';
import {
  loadDebateGlossary, saveDebateGlossary, readGlossaryFile, writeGlossaryFile, saveDebateSession, deleteDebateSession,
} from '../storage/debateStore.js';
import { initAnonymousSessionStore, type AnonymousSessionStore } from '../storage/anonymousSessionStore.js';
import type { DebateGlossary, DebateGlossaryEntry, GlossaryFile } from '../storage/glossaryFile.js';

class MemoryBackend implements StorageBackend {
  files = new Map<string, string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> { return this.files.get(this.norm(p)) ?? null; }
  async writeFile(p: string, c: string): Promise<{ version: string }> { this.files.set(this.norm(p), c); return { version: 'v' }; }
  async listDirectory(d: string): Promise<string[]> {
    const prefix = this.norm(d) + '/';
    const out = new Set<string>();
    for (const k of this.files.keys()) if (k.startsWith(prefix)) out.add(k.slice(prefix.length).split('/')[0]);
    return [...out];
  }
  async deleteFile(p: string): Promise<void> { this.files.delete(this.norm(p)); }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(): Promise<Buffer | null> { return null; }
  async writeBinaryFile(): Promise<void> { /* stub */ }
  glossaryKey(): string { return [...this.files.keys()].find(k => k.endsWith('-glossary.json')) ?? ''; }
}

const USER = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const entry = (id: string, over: Partial<DebateGlossaryEntry> = {}): DebateGlossaryEntry => ({
  id, term: id.slice(2), aliases: [], kind: 'text', definition: `What ${id} means here.`, origin: 'admin', source_turns: [1], updated_at: '2026-12-07T12:00:00.000Z', ...over,
});
const glossary = (debateId: string, entries: DebateGlossaryEntry[]): DebateGlossary => ({ schema_version: 1, debate_id: debateId, entries });
const asUser = <T>(fn: () => Promise<T>) => userContext.runWithUser(USER, fn);

describe('glossary admin file, signed-in user dir (t/1528)', () => {
  let uc: MemoryBackend;
  beforeEach(() => { uc = new MemoryBackend(); fileIO.setUserContentBackend(uc); });

  it('a missing file reads as an empty glossary at version 0', async () => {
    const g = await asUser(() => loadDebateGlossary('d1', { forAdmin: true }));
    expect(g).toEqual({ schema_version: 1, debate_id: 'd1', entries: [], _saveVersion: 0 });
  });

  it('a write is versioned, stamped with who and when, and stored beside the debate as debate-<id>-glossary.json', async () => {
    const { newVersion } = await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-gizmo', { approved_by: 'forged', updated_at: '2001-01-01T00:00:00.000Z' })]), { expectedVersion: 0, actor: 'github:42' }));
    expect(newVersion).toBe(1);
    expect(uc.glossaryKey()).toMatch(/users\/alice\/debates\/debate-d1-glossary\.json$/);
    const stored = JSON.parse(uc.files.get(uc.glossaryKey()) as string) as GlossaryFile;
    expect(stored._saveVersion).toBe(1);
    expect(stored.updated_by).toBe('github:42');
    expect(stored.entries[0].approved_by).toBe('github:42'); // the client's value is overwritten, never trusted
    expect(stored.entries[0].updated_at).not.toBe('2001-01-01T00:00:00.000Z');
    expect(Number.isNaN(Date.parse(stored.entries[0].updated_at))).toBe(false);
  });

  it('an entry sent without updated_at is accepted (the server stamps it); a malformed one is rejected', async () => {
    const { updated_at: _drop, ...bare } = entry('g-a');
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [bare as DebateGlossaryEntry]), { expectedVersion: 0, actor: 'github:42' }));
    expect((await asUser(() => loadDebateGlossary('d1', { forAdmin: true }))).entries[0].updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    await expect(asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-b', { updated_at: 'yesterday' })]), { expectedVersion: 1, actor: 'github:42' }))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('saveDebateGlossary returns the stamped file it wrote: the same content a read-back gives, with the new version (t/1606)', async () => {
    const res = await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'github:42' }));
    expect(res.newVersion).toBe(1);
    expect(res.glossary._saveVersion).toBe(1);
    expect(res.glossary.updated_by).toBe('github:42');
    expect(res.glossary.entries[0].approved_by).toBe('github:42');
    expect(res.glossary).toEqual(await asUser(() => loadDebateGlossary('d1', { forAdmin: true })));
    expect(res.glossary).toEqual(JSON.parse(uc.files.get(uc.glossaryKey()) as string));
  });

  it('a non-admin read never carries approved_by or the file-level updated_by; an admin read does', async () => {
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-gizmo')]), { expectedVersion: 0, actor: 'github:42' }));
    const pub = await asUser(() => loadDebateGlossary('d1', { forAdmin: false }));
    expect(JSON.stringify(pub)).not.toContain('github:42');
    expect(pub.entries[0]).not.toHaveProperty('approved_by');
    expect(pub).not.toHaveProperty('updated_by');
    expect(pub.entries[0].term).toBe('gizmo'); // the public fields are still there
    const admin = await asUser(() => loadDebateGlossary('d1', { forAdmin: true }));
    expect(admin.entries[0].approved_by).toBe('github:42');
  });

  it('a stale expectedVersion is a 409 version_conflict carrying the current version, and nothing is written', async () => {
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'github:42' }));
    const before = uc.files.get(uc.glossaryKey());
    const err = await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-b')]), { expectedVersion: 0, actor: 'github:7' })).catch(e => e);
    expect(err).toMatchObject({ statusCode: 409, code: 'version_conflict', currentVersion: 1 });
    expect(uc.files.get(uc.glossaryKey())).toBe(before);
  });

  it('an unchanged entry keeps its earlier stamp; a changed one is restamped with the new actor', async () => {
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a'), entry('g-b')]), { expectedVersion: 0, actor: 'github:42' }));
    const first = await asUser(() => loadDebateGlossary('d1', { forAdmin: true }));
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a'), entry('g-b', { definition: 'Reworded.' })]), { expectedVersion: 1, actor: 'github:7' }));
    const second = await asUser(() => loadDebateGlossary('d1', { forAdmin: true }));
    expect(second._saveVersion).toBe(2);
    expect(second.entries[0].approved_by).toBe('github:42');
    expect(second.entries[0].updated_at).toBe(first.entries[0].updated_at);
    expect(second.entries[1].approved_by).toBe('github:7');
    expect(second.updated_by).toBe('github:7');
  });

  it.each([
    ['a term over 80 characters', { term: 'x'.repeat(81) }],
    ['an empty term', { term: '  ' }],
    ['more than 10 aliases', { aliases: Array.from({ length: 11 }, (_, i) => `a${i}`) }],
    ['a definition over 60 words', { definition: Array.from({ length: 61 }, () => 'w').join(' ') }],
    ['a definition with HTML', { definition: 'Click <b>here</b>.' }],
    ['kind text without a definition', { definition: undefined }],
    ['kind text with an entity_ref', { entity_ref: 'ent-1' }],
    ['kind entity without an entity_ref', { kind: 'entity' as const, definition: undefined }],
    ['kind entity with a definition', { kind: 'entity' as const, entity_ref: 'ent-1' }],
    ['a bad id', { id: 'gizmo' }],
    ['source_turns past the transcript', { source_turns: [9] }],
    ['an unknown origin', { origin: 'robot' as never }],
  ])('rejects %s with a 400 and writes nothing', async (_label, over) => {
    const err = await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a', over as Partial<DebateGlossaryEntry>)]), { expectedVersion: 0, actor: 'github:42', turnCount: 3 })).catch(e => e);
    expect(err).toMatchObject({ statusCode: 400, code: 'invalid_glossary' });
    expect(uc.glossaryKey()).toBe('');
  });

  it('rejects a duplicate entry id, a wrong debate_id, and a write with no actor', async () => {
    for (const [data, actor] of [
      [glossary('d1', [entry('g-a'), entry('g-a')]), 'github:42'],
      [glossary('other', [entry('g-a')]), 'github:42'],
      [glossary('d1', [entry('g-a')]), ''],
    ] as const) {
      await expect(asUser(() => saveDebateGlossary('d1', data, { expectedVersion: 0, actor }))).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(uc.glossaryKey()).toBe('');
  });

  it('refuses an unsafe debate id before touching storage', async () => {
    await expect(asUser(() => loadDebateGlossary('../x', { forAdmin: true }))).rejects.toThrow();
    await expect(asUser(() => saveDebateGlossary('a/b', glossary('a/b', []), { expectedVersion: 0, actor: 'github:42' }))).rejects.toThrow();
    expect(uc.files.size).toBe(0);
  });

  it('saving or regenerating the debate never touches the glossary file', async () => {
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'github:42' }));
    const before = uc.files.get(uc.glossaryKey());
    await asUser(() => saveDebateSession({ id: 'd1', title: 'T', phase: 'closed', transcript: [] }, 'test'));
    await asUser(() => saveDebateSession({ id: 'd1', title: 'T', phase: 'closed', transcript: [], synthesis: { regenerated: true } } as never, 'test'));
    expect(uc.files.get(uc.glossaryKey())).toBe(before);
  });

  it('deleting the debate deletes its glossary file', async () => {
    await asUser(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'github:42' }));
    await asUser(() => deleteDebateSession('d1'));
    expect(uc.glossaryKey()).toBe('');
  });
});

describe('the helper by (dir, id), used for the community variant (t/1528, t/1534)', () => {
  it('reads and writes debate-<id>-glossary.json in any directory with the same rules', async () => {
    const b = new MemoryBackend();
    const dir = 'community/debates';
    await writeGlossaryFile(b, dir, 'c1', glossary('c1', [entry('g-a')]), { expectedVersion: 0, actor: 'github:42' });
    expect([...b.files.keys()]).toEqual(['community/debates/debate-c1-glossary.json']);
    expect((await readGlossaryFile(b, dir, 'c1', { forAdmin: false })).entries[0]).not.toHaveProperty('approved_by');
    await expect(writeGlossaryFile(b, dir, 'c1', glossary('c1', [entry('g-b')]), { expectedVersion: 0, actor: 'github:42' })).rejects.toMatchObject({ statusCode: 409 });
    expect((await readGlossaryFile(b, dir, 'c1', { forAdmin: true }))._saveVersion).toBe(1);
  });

  it('a backend write conflict (a concurrent write between read and write) is the same 409', async () => {
    const b = new MemoryBackend();
    b.writeFile = async () => { throw Object.assign(new Error('conflict'), { code: 'WRITE_CONFLICT' }); };
    await expect(writeGlossaryFile(b, 'community/debates', 'c1', glossary('c1', [entry('g-a')]), { expectedVersion: 0, actor: 'github:42' }))
      .rejects.toMatchObject({ statusCode: 409, code: 'version_conflict' });
  });
});

describe('non-entity links through the real store (t/1641, no mock)', () => {
  const orgEntry = () => entry('g-nist', { kind: 'entity', definition: undefined, link: { kind: 'organization', id: 'org-014' } });

  it('an organization link is written and read back when allowNonEntityLinks is on', async () => {
    const b = new MemoryBackend();
    const r = await writeGlossaryFile(b, 'community/debates', 'c1', glossary('c1', [orgEntry()]), { expectedVersion: 0, actor: 'github:42', allowNonEntityLinks: true });
    expect(r.glossary.entries[0].link).toEqual({ kind: 'organization', id: 'org-014' });
    expect((await readGlossaryFile(b, 'community/debates', 'c1', { forAdmin: true })).entries[0].link).toEqual({ kind: 'organization', id: 'org-014' });
  });

  it('is refused with invalid_glossary when the flag is off or omitted, and nothing is written', async () => {
    const b = new MemoryBackend();
    for (const opts of [{ expectedVersion: 0, actor: 'github:42' }, { expectedVersion: 0, actor: 'github:42', allowNonEntityLinks: false }]) {
      await expect(writeGlossaryFile(b, 'community/debates', 'c1', glossary('c1', [orgEntry()]), opts))
        .rejects.toMatchObject({ statusCode: 400, code: 'invalid_glossary', problems: ['entries[0].link: a organization link is not enabled'] });
    }
    expect(b.files.size).toBe(0);
  });

  it('saveDebateGlossary (the own-debate path) honours the same flag', async () => {
    const uc = new MemoryBackend();
    fileIO.setUserContentBackend(uc);
    await expect(asUser(() => saveDebateGlossary('d1', glossary('d1', [orgEntry()]), { expectedVersion: 0, actor: 'github:42' })))
      .rejects.toMatchObject({ code: 'invalid_glossary' });
    expect(uc.files.size).toBe(0);
    const r = await asUser(() => saveDebateGlossary('d1', glossary('d1', [orgEntry()]), { expectedVersion: 0, actor: 'github:42', allowNonEntityLinks: true }));
    expect(r.newVersion).toBe(1);
  });
});

describe('glossary admin file, anonymous session (t/1528)', () => {
  let dir: string;
  let store: AnonymousSessionStore;
  const SESSION = '11111111-2222-3333-4444-555555555555';
  const anon = <T>(fn: () => Promise<T>) => userContext.runWithUser(
    { principalName: 'anon', idp: 'anon', storageUserId: `anon-${SESSION}`, isAnonymous: true, anonymousSessionId: SESSION }, fn);

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anon-glossary-'));
    store = initAnonymousSessionStore({ baseDir: dir, sessionTtlMs: 3_600_000, cleanupIntervalMs: 3_600_000, maxSessionSizeBytes: 1_000_000 });
  });
  afterEach(() => { store.stop(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('round trips, versions, 409s on a stale version, and strips approved_by for non-admins', async () => {
    expect(await anon(() => loadDebateGlossary('d1', { forAdmin: true }))).toMatchObject({ entries: [], _saveVersion: 0 });
    expect((await anon(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'anon-admin' }))).newVersion).toBe(1);
    expect((await anon(() => loadDebateGlossary('d1', { forAdmin: false }))).entries[0]).not.toHaveProperty('approved_by');
    expect((await anon(() => loadDebateGlossary('d1', { forAdmin: true }))).entries[0].approved_by).toBe('anon-admin');
    await expect(anon(() => saveDebateGlossary('d1', glossary('d1', [entry('g-b')]), { expectedVersion: 0, actor: 'anon-admin' }))).rejects.toMatchObject({ statusCode: 409 });
    await expect(anon(() => saveDebateGlossary('d1', glossary('d1', [entry('g-b', { term: '' })]), { expectedVersion: 1, actor: 'anon-admin' }))).rejects.toMatchObject({ statusCode: 400 });
  });

  it('the anonymous save also returns the stamped file it wrote (t/1606)', async () => {
    const res = await anon(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'anon-admin' }));
    expect(res.newVersion).toBe(1);
    expect(res.glossary).toEqual(await anon(() => loadDebateGlossary('d1', { forAdmin: true })));
    expect(res.glossary.entries[0].approved_by).toBe('anon-admin');
  });

  it('deleting the debate removes the glossary file too', async () => {
    await anon(() => saveDebateGlossary('d1', glossary('d1', [entry('g-a')]), { expectedVersion: 0, actor: 'anon-admin' }));
    await anon(() => deleteDebateSession('d1'));
    expect(await anon(() => loadDebateGlossary('d1', { forAdmin: true }))).toMatchObject({ entries: [], _saveVersion: 0 });
  });
});
