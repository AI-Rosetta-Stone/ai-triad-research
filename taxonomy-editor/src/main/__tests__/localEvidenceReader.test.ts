// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1426: the desktop EvidenceReader: text for a present file, null for a missing one, a refusal for any path
// that leaves the data root, and a thrown error (not null) for a real I/O error.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createLocalEvidenceReader } from '../localEvidenceReader.js';

let root: string;
let outside: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 't1426-root-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 't1426-out-'));
  fs.mkdirSync(path.join(root, 'claims', 'v2', 'doc-a'), { recursive: true });
  fs.writeFileSync(path.join(root, 'claims', 'v2', 'doc-a', 'current.json'), '{"run":"r1"}');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'SECRET');
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

describe('createLocalEvidenceReader (t/1426)', () => {
  it('returns the text of a file under the root', async () => {
    expect(await createLocalEvidenceReader(root).readText('claims/v2/doc-a/current.json')).toBe('{"run":"r1"}');
  });

  it('returns null for a file or folder that does not exist', async () => {
    const r = createLocalEvidenceReader(root);
    expect(await r.readText('claims/v2/doc-b/current.json')).toBeNull();
    expect(await r.readText('claims/v2/doc-a/current.json/deeper')).toBeNull();
  });

  it('refuses a path that leaves the root (dot-dot, absolute, empty, NUL), without reading it', async () => {
    const r = createLocalEvidenceReader(root);
    const abs = path.join(outside, 'secret.txt');
    const nul = String.fromCharCode(0);
    for (const bad of ['../x', 'claims/../../x', abs, '', 'a//b', `a${nul}b`, '..\\x']) {
      await expect(r.readText(bad)).rejects.toThrow(/refusing path/);
    }
  });

  it('refuses a symlink that points outside the root', async () => {
    try { fs.symlinkSync(outside, path.join(root, 'link'), 'junction'); } catch { return; } // no symlink right: skip
    await expect(createLocalEvidenceReader(root).readText('link/secret.txt')).rejects.toThrow(/outside the data root/);
  });

  it('throws on a real I/O error instead of returning null (a directory is not a file)', async () => {
    await expect(createLocalEvidenceReader(root).readText('claims/v2/doc-a')).rejects.toThrow();
  });
});
