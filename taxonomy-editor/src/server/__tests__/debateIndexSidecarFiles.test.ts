// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.
// @vitest-environment node

/**
 * t/2970 (incident): a debate's comments and glossary files also start with `debate-`. The index rebuild took them for debates, renamed each to
 * `debate-undefined.json` (deleting the original) and listed it; the quota counted them. The scan is a read path: it may copy only a CLI `{slug}-debate.json`,
 * and never onto an existing debate. Run on the filesystem backend and on the Azure blob backend.
 * t/3008: the scan copies that CLI file and leaves it; the user's delete removes it with the debate.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../security/userContext.js', async (orig) => ({ ...(await orig<typeof import('../security/userContext.js')>()), isAnonymousUser: () => false, getStorageUserId: () => 'u1' }));

import fs from 'node:fs';
import os from 'node:os';
import { Readable } from 'node:stream';
import path from 'node:path';
import { saveDebateSession, saveDebateComments, loadDebateComments, saveDebateGlossary, loadDebateGlossary, listDebateSessions, getDebatesQuotaStatus, deleteDebateSession } from '../storage/debateStore.js';
import { setUserContentBackend, resetUserContentBackendForTests } from '../storage/fileIO.js';
import { FilesystemBackend } from '../storage/filesystemBackend.js';
import { AzureBlobBackend } from '../storage/azureBlobBackend.js';
import { RestError } from '@azure/storage-blob';
import type { StorageBackend } from '../storage/storageBackend.js';

/** An AzureBlobBackend over an in-memory container: the real backend's paths, listing and delete, without Azure. */
function memoryBlobBackend(): StorageBackend {
  const blobs = new Map<string, Buffer>();
  const notFound = (): Error => new RestError('BlobNotFound', { code: 'BlobNotFound', statusCode: 404 });
  const client = (name: string) => ({
    download: async () => { const b = blobs.get(name); if (!b) throw notFound(); return { readableStreamBody: Readable.from([b]), etag: 'e' }; },
    upload: async (body: string | Buffer, _length?: number, opts?: { conditions?: { ifNoneMatch?: string } }) => {
      if (opts?.conditions?.ifNoneMatch === '*' && blobs.has(name)) throw new RestError('BlobAlreadyExists', { code: 'BlobAlreadyExists', statusCode: 409 });
      blobs.set(name, Buffer.from(body as string)); return { etag: 'e' };
    },
    uploadData: async (body: Buffer) => { blobs.set(name, Buffer.from(body)); return { etag: 'e' }; },
    delete: async () => { if (!blobs.delete(name)) throw notFound(); },
    exists: async () => blobs.has(name),
    getProperties: async () => { const b = blobs.get(name); if (!b) throw notFound(); return { contentLength: b.length, etag: 'e' }; },
  });
  const container = {
    getBlockBlobClient: client,
    getBlobClient: client,
    listBlobsByHierarchy: (_delimiter: string, opts: { prefix: string }) => (async function* () {
      const seen = new Set<string>();
      for (const name of [...blobs.keys()]) {
        if (!name.startsWith(opts.prefix)) continue;
        const rest = name.slice(opts.prefix.length);
        const slash = rest.indexOf('/');
        const item = slash < 0 ? name : opts.prefix + rest.slice(0, slash + 1);
        if (!seen.has(item)) { seen.add(item); yield { name: item }; }
      }
    })(),
  };
  const backend = new AzureBlobBackend({ accountUrl: 'https://unused.invalid', userContentContainer: 'user-content', communityContainer: 'community' });
  (backend as unknown as { containerFor: () => unknown }).containerFor = () => container;
  return backend;
}

describe.each(['filesystem', 'blob'] as const)('the debate scan leaves comments and glossary files alone (t/2970), %s backend', (kind) => {
  let root: string;
  let store: StorageBackend;
  const at = (...parts: string[]): string => path.join(root, 'users', 'u1', 'debates', ...parts);
  const names = async (): Promise<string[]> => (await store.listDirectory(at())).filter((f) => f !== '_index.json' && f !== 'cli-runs').sort();
  const listed = async (): Promise<string[]> => (await listDebateSessions() as { id: string }[]).map((d) => d.id).sort();

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 't2970-'));
    process.env.AI_TRIAD_DATA_ROOT = root;
    store = kind === 'filesystem' ? new FilesystemBackend({ root }) : memoryBlobBackend();
    setUserContentBackend(store);
    await saveDebateSession({ id: 'd1', title: 'one', transcript: [] }, 'test');
  });
  afterEach(() => {
    delete process.env.AI_TRIAD_DATA_ROOT;
    resetUserContentBackendForTests();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); // Windows: a background index write can still be landing
  });

  const comments = (): Promise<unknown> => saveDebateComments('d1', { _schema_version: '1', debateId: 'd1', comments: [{ id: 'c1', text: 'mine' }] });
  const glossary = (): Promise<unknown> => saveDebateGlossary('d1', { schema_version: 1, debate_id: 'd1', entries: [] }, { expectedVersion: 0, actor: 'admin' });
  const commentCount = async (): Promise<number> => (await loadDebateComments('d1') as { comments: unknown[] }).comments.length;
  const glossaryVersion = async (): Promise<number | undefined> => (await loadDebateGlossary('d1', { forAdmin: true }))._saveVersion;

  it.each([['comments'], ['glossary'], ['both']] as const)('with %s: a scan moves nothing, lists only the debate and counts only the debate', async (which) => {
    if (which !== 'glossary') await comments();
    if (which !== 'comments') await glossary();
    const before = await names();
    expect(await listed()).toEqual(['d1']);
    expect(await names()).toEqual(before);
    if (which !== 'glossary') expect(await commentCount()).toBe(1);
    if (which !== 'comments') expect(await glossaryVersion()).toBe(1);
    expect((await getDebatesQuotaStatus()).current).toBe(1);
  });

  it('a file with no id, and the debate-undefined.json an earlier scan left, stay where they are', async () => {
    await store.writeFile(at('debate-zz.json'), '{"title":"no id"}');
    await store.writeFile(at('debate-undefined.json'), '{"comments":[]}');
    await store.writeFile(at('cli-runs', 'old-debate.json'), '{"title":"no id"}');
    expect(await listed()).toEqual(['d1']);
    expect(await names()).toEqual(['debate-d1.json', 'debate-undefined.json', 'debate-zz.json']);
    expect(await store.readFile(at('cli-runs', 'old-debate.json'))).toContain('no id');
  });

  it('a file the scan cannot list is not counted either, so the count matches the list (t/2993)', async () => {
    await store.writeFile(at('debate-zz.json'), '{"title":"no id"}');
    await store.writeFile(at('debate-bad.json'), 'SECRET not json');
    expect(await listed()).toEqual(['d1']);
    expect((await getDebatesQuotaStatus()).current).toBe(1);
  });

  it.each(['x-comments', 'x-glossary', 'undefined'])('refuses to save a debate under the reserved id %s (t/2992)', async (id) => {
    await expect(saveDebateSession({ id, title: 'x', transcript: [] }, 'test')).rejects.toMatchObject({ statusCode: 400 });
    expect(await names()).toEqual(['debate-d1.json']);
  });

  it('deleting a debate deletes its comments, and works when there are none (t/2993)', async () => {
    await comments();
    await glossary();
    await deleteDebateSession('d1');
    expect(await names()).toEqual([]);
    await saveDebateSession({ id: 'd2', title: 'two', transcript: [] }, 'test');
    await deleteDebateSession('d2');
    expect(await names()).toEqual([]);
  });

  it('a failed comments delete does not fail the debate delete (t/2993)', async () => {
    await comments();
    const real = store.deleteFile.bind(store);
    store.deleteFile = async (p: string) => { if (p.endsWith('-comments.json')) throw new Error('boom'); return real(p); };
    await expect(deleteDebateSession('d1')).resolves.toBeUndefined();
    expect(await names()).toEqual(['debate-d1-comments.json']);
  });

  it('a CLI file is copied to its debate and left, never onto an existing one or under an unsafe id', async () => {
    await store.writeFile(at('cli-runs', 'new-debate.json'), '{"id":"d2","title":"cli"}');
    await store.writeFile(at('cli-runs', 'stale-debate.json'), '{"id":"d1","title":"older"}');
    await store.writeFile(at('cli-runs', 'bad-debate.json'), '{"id":"../x","title":"bad"}');
    expect(await listed()).toEqual(['d1', 'd2']);
    expect(await store.readFile(at('debate-d2.json'))).toContain('cli');
    expect(await store.readFile(at('cli-runs', 'new-debate.json'))).toContain('cli');
    expect(await listed()).toEqual(['d1', 'd2']);
    expect((await getDebatesQuotaStatus()).current).toBe(2);
    expect(await store.readFile(at('debate-d1.json'))).toContain('one');
    expect(await store.readFile(at('cli-runs', 'stale-debate.json'))).toContain('older');
    expect(await store.readFile(at('cli-runs', 'bad-debate.json'))).toContain('bad');
  });

  it('the create-only write never replaces a file (t/3008)', async () => {
    const { listingStore } = await import('../storage/listingStore.js');
    const only = listingStore(store);
    expect(await only.createFile(at('debate-d1.json'), '{}')).toBe('exists');
    expect(await store.readFile(at('debate-d1.json'))).toContain('one');
    expect(Object.keys(only).sort()).toEqual(['createFile', 'fileExists', 'listDirectory', 'readFile']);
  });

  it('deleting a debate removes its CLI sources first, so it does not come back (t/3008)', async () => {
    await store.writeFile(at('cli-runs', 'new-debate.json'), '{"id":"d2","title":"cli"}');
    await store.writeFile(at('flat-debate.json'), '{"id":"d2","title":"cli flat"}');
    await store.writeFile(at('cli-runs', 'other-debate.json'), '{"id":"d3","title":"other"}');
    await store.writeFile(at('cli-runs', 'junk-debate.json'), 'not json');
    await listed();
    await deleteDebateSession('d2');
    expect(await listed()).toEqual(['d1', 'd3']);
    expect(await store.readFile(at('cli-runs', 'new-debate.json'))).toBeNull();
    expect(await store.readFile(at('flat-debate.json'))).toBeNull();
    expect(await store.readFile(at('cli-runs', 'junk-debate.json'))).toBe('not json');
  });

  it('a CLI source that cannot be removed fails the delete and the debate stays (t/3008)', async () => {
    await store.writeFile(at('cli-runs', 'new-debate.json'), '{"id":"d1","title":"cli"}');
    const real = store.deleteFile.bind(store);
    store.deleteFile = async (p: string) => { if (p.endsWith('new-debate.json')) throw new Error('boom'); return real(p); };
    await expect(deleteDebateSession('d1')).rejects.toThrow('boom');
    expect(await store.readFile(at('debate-d1.json'))).toContain('one');
  });
});
