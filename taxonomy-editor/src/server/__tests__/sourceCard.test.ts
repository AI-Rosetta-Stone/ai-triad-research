// @vitest-environment node
/** t/2401: loadSourceCard(docId): the public card of one source document, main-pinned, one duplicate_of hop. Real files, the filesystem backend. */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { loadSourceCard, getBackend } from '../storage/fileIO.js';
import { MAX_SOURCE_ID_LENGTH } from '../storage/sourceCard.js';
import { clearDuplicateOfMemoForTests } from '../storage/sourceDuplicateOf.js';

let sourcesRoot: string;
let dataRoot: string;

function makeSource(id: string, metadata: Record<string, unknown> | string | null, extra: Record<string, string> = {}) {
  const dir = path.join(sourcesRoot, id);
  fs.mkdirSync(dir, { recursive: true });
  if (metadata !== null) fs.writeFileSync(path.join(dir, 'metadata.json'), typeof metadata === 'string' ? metadata : JSON.stringify(metadata));
  for (const [name, text] of Object.entries(extra)) fs.writeFileSync(path.join(dir, name), text);
}

describe('loadSourceCard (t/2401)', () => {
  beforeAll(() => {
    sourcesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'card-src-'));
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'card-data-'));
    process.env.AI_TRIAD_SOURCES_ROOT = sourcesRoot;
    process.env.AI_TRIAD_DATA_ROOT = dataRoot;
  });
  afterAll(() => {
    delete process.env.AI_TRIAD_SOURCES_ROOT; delete process.env.AI_TRIAD_DATA_ROOT;
    fs.rmSync(sourcesRoot, { recursive: true, force: true }); fs.rmSync(dataRoot, { recursive: true, force: true });
  });
  beforeEach(() => {
    clearDuplicateOfMemoForTests();
    for (const e of fs.readdirSync(sourcesRoot)) fs.rmSync(path.join(sourcesRoot, e), { recursive: true, force: true });
  });

  it('returns exactly the public card fields of a normal document, and nothing else (no tags, provenance, hashes or text)', async () => {
    makeSource('doc-001', {
      title: 'A Policy Paper', authors: ['A. Author', 'B. Author', 7], date_published: '2025-03-01', url: 'https://example.org/p', source_type: 'pdf', one_liner: 'What it argues.',
      topic_tags: ['x'], pov_tags: ['y'], content_sha256: 'abc', provenance: [{ a: 1 }], resolved_url: 'https://example.org/r',
    }, { 'snapshot.md': 'SECRET SNAPSHOT TEXT' });
    const card = await loadSourceCard('doc-001');
    expect(card).toEqual({ id: 'doc-001', title: 'A Policy Paper', authors: ['A. Author', 'B. Author'], date_published: '2025-03-01', url: 'https://example.org/p', source_type: 'pdf', one_liner: 'What it argues.' });
    expect(JSON.stringify(card)).not.toMatch(/SECRET|content_sha256|provenance|topic_tags|resolved_url/);
  });

  it('fills the same defaults as the node-source card: title is the folder name, date falls back to source_time, url and one_liner are null, type unknown, authors []', async () => {
    makeSource('doc-002', { source_time: '2024-01-02' });
    expect(await loadSourceCard('doc-002')).toEqual({ id: 'doc-002', title: 'doc-002', authors: [], date_published: '2024-01-02', url: null, source_type: 'unknown', one_liner: null });
  });

  it('a duplicate_of copy returns the CANONICAL document\'s card and its id', async () => {
    makeSource('canon-001', { title: 'The Canonical One', source_type: 'html' });
    makeSource('copy-001', { title: 'Old Copy Title', duplicate_of: 'canon-001' });
    const card = await loadSourceCard('copy-001');
    expect(card).toMatchObject({ id: 'canon-001', title: 'The Canonical One', source_type: 'html' });
  });

  it('is null for an absent document, a folder with no metadata.json, and a metadata.json that is not usable (without leaking its text)', async () => {
    makeSource('nometa-001', null);
    makeSource('bad-001', '{not json SECRET-IN-FILE');
    makeSource('arr-001', '[1,2,3]');
    expect(await loadSourceCard('missing-001')).toBeNull();
    expect(await loadSourceCard('nometa-001')).toBeNull();
    expect(await loadSourceCard('bad-001')).toBeNull();
    expect(await loadSourceCard('arr-001')).toBeNull();
  });

  it('refuses a path-shaped id before any read', async () => {
    for (const bad of ['../etc', 'a/b', 'a\\b', '..', '.', 'a b', 'a:b', '']) await expect(loadSourceCard(bad), bad).rejects.toThrow();
    // A plain id is safe by assertSafeId; one longer than any real id is absent WITHOUT a read, so the answer is the same on Windows and Linux (a 300-character file name is an error on Linux).
    const read = vi.spyOn(getBackend(), 'readFile');
    try {
      // The boundary is pinned both ways (Quality, #7776): exactly the limit IS read (and is simply absent); one more is NOT read.
      expect(await loadSourceCard('x'.repeat(MAX_SOURCE_ID_LENGTH))).toBeNull();
      expect(read).toHaveBeenCalled();
      read.mockClear();
      for (const n of [MAX_SOURCE_ID_LENGTH + 1, 300]) expect(await loadSourceCard('x'.repeat(n)), String(n)).toBeNull();
      expect(read).not.toHaveBeenCalled(); // no read at all, so no platform-specific file-name error
    } finally { read.mockRestore(); }
  });

  it('is null when sources are unavailable', async () => {
    const saved = process.env.AI_TRIAD_SOURCES_ROOT;
    process.env.AI_TRIAD_SOURCES_ROOT = path.join(sourcesRoot, 'does-not-exist');
    try { expect(await loadSourceCard('doc-001')).toBeNull(); } finally { process.env.AI_TRIAD_SOURCES_ROOT = saved; }
  });
});
