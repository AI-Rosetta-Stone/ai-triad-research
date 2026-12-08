// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1641 (Community p/82#102): the route's store adapter against the REAL debate store (in-memory backend), not a mock. A mocked store
// cannot see the flag being dropped between the route and the store: with glossary.linkKinds on, a non-entity link must be written;
// with it off (or unset), the store must refuse it as invalid_glossary.
import { describe, it, expect, beforeEach } from 'vitest';
import type { StorageBackend } from '../storage/storageBackend.js';
import * as fileIO from '../storage/fileIO.js';
import * as userContext from '../security/userContext.js';
import { debateStoreGlossary } from '../routes/glossaryStoreAdapter.js';
import type { DebateGlossary } from '../routes/glossaryValidation.js';

class MemoryBackend implements StorageBackend {
  files = new Map<string, string>();
  private norm(p: string) { return p.replace(/\\/g, '/'); }
  async readFile(p: string): Promise<string | null> { return this.files.get(this.norm(p)) ?? null; }
  async writeFile(p: string, c: string): Promise<{ version: string }> { this.files.set(this.norm(p), c); return { version: 'v' }; }
  async listDirectory(): Promise<string[]> { return []; }
  async deleteFile(p: string): Promise<void> { this.files.delete(this.norm(p)); }
  async fileExists(p: string): Promise<boolean> { return this.files.has(this.norm(p)); }
  async readBinaryFile(): Promise<Buffer | null> { return null; }
  async writeBinaryFile(): Promise<void> { /* stub */ }
}

const USER = { principalName: 'alice', idp: 'github', storageUserId: 'alice', isAnonymous: false };
const orgGlossary = (): DebateGlossary => ({
  schema_version: 1, debate_id: 'd1',
  entries: [{ id: 'g-nist', term: 'NIST', aliases: [], kind: 'entity', origin: 'admin', source_turns: [1], updated_at: '2026-12-08T12:00:00.000Z', link: { kind: 'organization', id: 'org-014' } } as never],
});

describe('GlossaryStore adapter over the real debate store (t/1641)', () => {
  let backend: MemoryBackend;
  beforeEach(() => { backend = new MemoryBackend(); fileIO.setUserContentBackend(backend); });
  const asUser = <T>(fn: () => Promise<T>) => userContext.runWithUser(USER, fn);

  it('flag on: an organization link is written and read back', async () => {
    const r = await asUser(() => debateStoreGlossary.write('d1', orgGlossary(), null, undefined, true));
    expect(r.ok).toBe(true);
    const read = await asUser(() => debateStoreGlossary.read('d1', true));
    expect(read?.glossary.entries[0]).toMatchObject({ link: { kind: 'organization', id: 'org-014' } });
  });

  it('flag off, and flag unset: the same write is refused by the store as invalid_glossary and nothing is stored', async () => {
    for (const flag of [false, undefined] as const) {
      await expect(asUser(() => debateStoreGlossary.write('d1', orgGlossary(), null, undefined, flag))).rejects.toMatchObject({ code: 'invalid_glossary' });
    }
    expect([...backend.files.keys()].some((k) => k.endsWith('-glossary.json'))).toBe(false);
  });
});
