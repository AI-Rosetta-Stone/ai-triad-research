// @vitest-environment node

// t/940 item 20: the community cleanup tool (plan, apply, verify, prune) over an in-memory store.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}` }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() } } }));

import crypto from 'crypto';
import { log } from '../logger.js';
import { planCleanup, applyCleanup, verifyCleanup, pruneVersions, cleanedBytes, type CleanupStore } from '../community/communityCleanup.js';

interface Blob { text: string; etag: number; versions: { id: string; text: string }[] }
const blobs = new Map<string, Blob>();
const writes: string[] = [];
const deletedVersions: string[] = [];
let raceOn: string | null = null;

const store: CleanupStore = {
  async list(dir) { return [...blobs.keys()].filter(k => k.startsWith(`${dir}/`)).map(k => k.slice(dir.length + 1)); },
  async read(p) { const b = blobs.get(p); return b ? { text: b.text, etag: String(b.etag) } : null; },
  async write(p, text, etag) {
    const b = blobs.get(p)!;
    if (raceOn === p) { b.text += ' '; b.etag++; } // a concurrent change after the read
    if (etag !== undefined && etag !== String(b.etag)) throw new Error('412');
    b.versions.push({ id: `v${b.versions.length}`, text: b.text }); b.text = text; b.etag++; writes.push(p);
  },
  async remove(p) { blobs.delete(p); writes.push(`rm:${p}`); },
  async listVersions(p) { const b = blobs.get(p)!; return [...b.versions.map(v => ({ versionId: v.id, isCurrent: false })), { versionId: 'cur', isCurrent: true }]; },
  async deleteVersion(p, id) { const b = blobs.get(p)!; b.versions = b.versions.filter(v => v.id !== id); deletedVersions.push(`${p}@${id}`); },
};

const put = (p: string, body: unknown) => blobs.set(p, { text: JSON.stringify(body, null, 2), etag: 1, versions: [{ id: 'v0', text: 'older' }] });
const META = { submitted_by_display: 'Contributor-abcd1234', approved_at: '2026-11-24T00:00:00Z', original_id: 'private-uuid', owner_storage_id: 'owner-1' };
const legacyDebate = (id: string) => ({
  id, title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', diagnostics: { turns: [{ prompt: 'PRIVATE_PROMPT' }] }, debate_model: 'PRIVATE_MODEL',
  transcript: [{ id: 'e1', timestamp: 't', type: 'opening', speaker: 'skeptic', content: 'Hi', taxonomy_refs: [], model: 'PRIVATE_ENTRY_MODEL' }], community_metadata: META,
});
const cleanDebate = (id: string) => ({ id, title: 'T', created_at: 'a', updated_at: 'b', phase: 'complete', transcript: [{ id: 'e1', timestamp: 't', type: 'opening', speaker: 'skeptic', content: 'Hi', taxonomy_refs: [] }], community_metadata: META });
const sha = (t: string) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

beforeEach(() => {
  blobs.clear(); writes.length = 0; deletedVersions.length = 0; raceOn = null;
  put('community/debates/debate-a.json', legacyDebate('a'));
  put('community/debates/debate-b.json', legacyDebate('b'));
  put('community/debates/debate-c.json', cleanDebate('c'));
  put('community/opeds/oped-o.json', { id: 'o', topic: 'T', opeds: [], source_mode: 'PRIVATE_MODE', community_metadata: META });
  put('community/chats/chat-k.json', { id: 'k', title: 'T', mode: 'inform', transcript: [], community_metadata: META });
  blobs.set('community/debates/_index.json', { text: '{}', etag: 1, versions: [] });
});

describe('planCleanup (t/940 item 20)', () => {
  it('freezes only the items whose stored content differs from the projection, with pre/post hashes and key names', async () => {
    const r = await planCleanup(store);
    expect(r.targets.map(t => t.blob)).toEqual(['community/debates/debate-a.json', 'community/debates/debate-b.json', 'community/opeds/oped-o.json']);
    expect(r.counts).toMatchObject({ scanned: 5, alreadyClean: 2, unreadable: 0, notIdempotent: 0, targets: 3, targets_debates: 2, targets_opeds: 1, targets_chats: 0 });
    const a = r.targets[0];
    expect(a.pre).toBe(sha(blobs.get('community/debates/debate-a.json')!.text));
    expect(a.removedTopLevelKeys).toEqual(['debate_model', 'diagnostics']);
    expect(a.nestedChange).toBe(true);
    expect(r.removedKeyCounts).toMatchObject({ diagnostics: 2, debate_model: 2, source_mode: 1 });
  });

  it('the record carries hashes, blob names and key names only: no content', async () => {
    const text = JSON.stringify(await planCleanup(store));
    expect(text).not.toMatch(/PRIVATE_|private-uuid|owner-1|Contributor-/);
  });

  it('is read-only and the hash is stable across runs', async () => {
    const a = await planCleanup(store); const b = await planCleanup(store);
    expect(a.sha256).toBe(b.sha256);
    expect(writes).toEqual([]);
  });

  it('the projected post is the stored item minus the owner-only fields, community_metadata kept exactly', () => {
    const c = cleanedBytes('debates', JSON.stringify(legacyDebate('a')))!;
    expect(JSON.parse(c.post)).toEqual(cleanDebate('a'));
    expect(c.idempotent).toBe(true);
  });
});

describe('applyCleanup / verifyCleanup / pruneVersions (t/940 item 20)', () => {
  it('refuses a go that is not the record hash, and an edited record', async () => {
    const r = await planCleanup(store);
    await expect(applyCleanup(store, r, { go: 'nope', apply: true })).rejects.toThrow();
    const edited = { ...r, targets: r.targets.slice(1) };
    await expect(applyCleanup(store, edited, { go: r.sha256, apply: true })).rejects.toThrow();
    expect(writes).toEqual([]);
  });

  it('without apply it is a dry run: counts what it would write and writes nothing', async () => {
    const r = await planCleanup(store);
    expect(await applyCleanup(store, r, { go: r.sha256, apply: false })).toMatchObject({ targets: 3, wouldWrite: 3, written: 0, applied: false });
    expect(writes).toEqual([]);
  });

  it('apply writes exactly the frozen targets, then removes the listing indexes; verify then matches; re-apply writes nothing', async () => {
    const r = await planCleanup(store);
    const res = await applyCleanup(store, r, { go: r.sha256, apply: true });
    expect(res).toMatchObject({ written: 3, preMismatch: 0, postMismatch: 0, conflict: 0, applied: true });
    expect(writes.filter(w => !w.startsWith('rm:')).sort()).toEqual(r.targets.map(t => t.blob));
    expect(blobs.has('community/debates/_index.json')).toBe(false);
    expect(blobs.has('community/debates/debate-c.json')).toBe(true); // the clean item is untouched
    expect(await verifyCleanup(store, r)).toEqual({ targets: 3, matchPost: 3, notPost: 0, missing: 0 });
    expect(JSON.stringify([...blobs.values()].map(b => b.text))).not.toMatch(/PRIVATE_/);
    writes.length = 0;
    const again = await applyCleanup(store, r, { go: r.sha256, apply: true });
    expect(again).toMatchObject({ written: 0, preMismatch: 3 }); // the stored bytes no longer match the frozen pre
    expect(writes).toEqual([]);
  });

  it('a blob that changed since the freeze is skipped, not overwritten', async () => {
    const r = await planCleanup(store);
    blobs.get('community/debates/debate-a.json')!.text += '\n';
    const res = await applyCleanup(store, r, { go: r.sha256, apply: true });
    expect(res).toMatchObject({ written: 2, preMismatch: 1 });
    expect(writes).not.toContain('community/debates/debate-a.json');
  });

  it('a change between the read and the write is a conflict (ETag condition), counted and not overwritten', async () => {
    const r = await planCleanup(store);
    raceOn = 'community/opeds/oped-o.json';
    const res = await applyCleanup(store, r, { go: r.sha256, apply: true });
    expect(res).toMatchObject({ written: 2, conflict: 1 });
    expect(writes).not.toContain('community/opeds/oped-o.json');
  });

  it('prune refuses until every current blob matches the cleaned content', async () => {
    const r = await planCleanup(store);
    await expect(pruneVersions(store, r, { go: r.sha256, apply: true })).rejects.toThrow();
    expect(deletedVersions).toEqual([]);
  });

  it('prune deletes only non-current versions of exactly the targets, after a clean read-back; dry run deletes nothing', async () => {
    const r = await planCleanup(store);
    await applyCleanup(store, r, { go: r.sha256, apply: true });
    const dry = await pruneVersions(store, r, { go: r.sha256, apply: false });
    expect(dry).toMatchObject({ targets: 3, nonCurrentBefore: 6, deleted: 0, applied: false });
    expect(deletedVersions).toEqual([]);
    const res = await pruneVersions(store, r, { go: r.sha256, apply: true });
    expect(res).toMatchObject({ targets: 3, nonCurrentBefore: 6, deleted: 6, applied: true });
    expect(deletedVersions.every(d => r.targets.some(t => d.startsWith(`${t.blob}@`)))).toBe(true);
    expect(deletedVersions.some(d => d.includes('debate-c'))).toBe(false); // the clean, untouched item keeps its history
  });

  it('prune skips (WARN, counted) a blob whose listing has no current version or two, and deletes nothing for it (SO guard)', async () => {
    const r = await planCleanup(store);
    await applyCleanup(store, r, { go: r.sha256, apply: true });
    const real = store.listVersions;
    const bad = r.targets[1].blob;
    for (const current of [[], [true, true]] as boolean[][]) {
      deletedVersions.length = 0;
      vi.mocked(log.server.warn).mockClear();
      store.listVersions = async (p) => p === bad
        ? [{ versionId: 'x0', isCurrent: false }, ...current.map((c, i) => ({ versionId: `c${i}`, isCurrent: c }))]
        : real(p);
      const dry = await pruneVersions(store, r, { go: r.sha256, apply: false });
      expect(dry).toMatchObject({ skippedBadListing: 1, nonCurrentBefore: 4, deleted: 0 });
      const res = await pruneVersions(store, r, { go: r.sha256, apply: true });
      expect(res).toMatchObject({ skippedBadListing: 1, deleted: 4 });
      expect(deletedVersions.some(d => d.startsWith(`${bad}@`))).toBe(false);
      expect(vi.mocked(log.server.warn).mock.calls.some(c => String(c[0]).includes('exactly one current'))).toBe(true);
      // restore the other targets' old versions for the next round
      for (const t of r.targets.filter(x => x.blob !== bad)) blobs.get(t.blob)!.versions.push({ id: 'v0', text: 'older' }, { id: 'v1', text: 'older' });
    }
    store.listVersions = real;
  });

  it('prune never deletes the current version id, and stops if the current version changes during the prune', async () => {
    const r = await planCleanup(store);
    await applyCleanup(store, r, { go: r.sha256, apply: true });
    const real = store.listVersions;
    let calls = 0;
    const first = r.targets[0].blob;
    store.listVersions = async (p) => {
      const v = await real(p);
      if (p !== first) return v;
      calls++;
      return calls === 1 ? v : v.map(x => ({ ...x, versionId: x.isCurrent ? 'swapped' : x.versionId })); // the listing after deletes shows a different current id
    };
    await expect(pruneVersions(store, r, { go: r.sha256, apply: true })).rejects.toThrow();
    expect(deletedVersions.some(d => d.endsWith('@cur'))).toBe(false);
    store.listVersions = real;
  });
});
