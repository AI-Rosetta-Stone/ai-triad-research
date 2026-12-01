// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/966 (t/428): the shared document reader. Real files in a temp dir, no mocks. */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { readDocumentBytes, countWords, MAX_DOCUMENT_BYTES } from '../documentFileReader.js';

let dir = '';
beforeAll(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't966-reader-')); });
afterAll(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('readDocumentBytes (t/966)', () => {
  it('reads a small document as bytes and returns the bare file name', () => {
    const p = path.join(dir, 'a.md');
    fs.writeFileSync(p, 'hello world');
    const r = readDocumentBytes(p, { restrictExtensions: true });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.fileName).toBe('a.md');
      expect(Buffer.from(r.bytes).toString('utf8')).toBe('hello world');
    }
  });

  it('refuses a missing, empty or non-string path as no-path', () => {
    for (const bad of [undefined, null, '', '   ', 42]) expect(readDocumentBytes(bad)).toEqual({ ok: false, reason: 'no-path' });
  });

  it('refuses an extension outside md/txt/pdf/docx/html when restricted, not when unrestricted', () => {
    const p = path.join(dir, 'tool.exe');
    fs.writeFileSync(p, 'x');
    expect(readDocumentBytes(p, { restrictExtensions: true })).toEqual({ ok: false, reason: 'unsupported-type' });
    expect(readDocumentBytes(p).ok).toBe(true);
    const noExt = path.join(dir, 'README');
    fs.writeFileSync(noExt, 'x');
    expect(readDocumentBytes(noExt, { restrictExtensions: true })).toEqual({ ok: false, reason: 'unsupported-type' });
  });

  it('matches the extension case-insensitively', () => {
    const p = path.join(dir, 'UP.PDF');
    fs.writeFileSync(p, 'x');
    expect(readDocumentBytes(p, { restrictExtensions: true }).ok).toBe(true);
  });

  it('refuses a directory (even one named like a document) as not-a-file or unreadable', () => {
    const d = path.join(dir, 'folder.txt');
    fs.mkdirSync(d);
    const r = readDocumentBytes(d, { restrictExtensions: true });
    expect(r.ok).toBe(false);
  });

  it('refuses a file over the cap as too-large, and accepts one exactly at the cap', () => {
    const big = path.join(dir, 'big.txt');
    fs.writeFileSync(big, Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 97));
    expect(readDocumentBytes(big, { restrictExtensions: true })).toEqual({ ok: false, reason: 'too-large' });
    const edge = path.join(dir, 'edge.txt');
    fs.writeFileSync(edge, Buffer.alloc(MAX_DOCUMENT_BYTES, 97));
    const r = readDocumentBytes(edge, { restrictExtensions: true });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.bytes.length).toBe(MAX_DOCUMENT_BYTES);
  });

  // Security (t/966#3): the extension is checked on the RESOLVED path. Creating a symlink can need
  // a privilege on Windows; if the OS refuses, the symlink cases are skipped, not failed.
  const symlinkOrNull = (target: string, link: string): boolean => {
    try { fs.symlinkSync(target, link); return true; } catch { /* telemetry — silent by design; test helper, falls back to skip */ return false; }
  };

  it('refuses a link named x.txt that points at y.exe (the allowed name must not launder the target)', (ctx) => {
    const target = path.join(dir, 'secret.exe');
    fs.writeFileSync(target, 'TOPSECRET');
    const link = path.join(dir, 'x.txt');
    if (!symlinkOrNull(target, link)) return ctx.skip();
    expect(readDocumentBytes(link, { restrictExtensions: true })).toEqual({ ok: false, reason: 'unsupported-type' });
  });

  it('reads through a link whose target is an allowed type, and keeps the dropped file name', (ctx) => {
    const target = path.join(dir, 'real-notes.txt');
    fs.writeFileSync(target, 'visible');
    const link = path.join(dir, 'alias.md');
    if (!symlinkOrNull(target, link)) return ctx.skip();
    const r = readDocumentBytes(link, { restrictExtensions: true });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.fileName).toBe('alias.md'); // as dropped
      expect(Buffer.from(r.bytes).toString('utf8')).toBe('visible'); // the target's bytes
    }
  });

  // The OS may not let a test create symlinks (Windows without the privilege), which skips the two
  // cases above. This one always runs: realpath is stubbed to resolve x.txt to a .exe, and the
  // reader must refuse on the RESOLVED name and must open the resolved path, never the link.
  it('checks the extension on the resolved path and opens the resolved path (stubbed realpath, always runs)', () => {
    const link = path.join(dir, 'looks-fine.txt');
    const target = path.join(dir, 'resolved-secret.exe');
    fs.writeFileSync(link, 'LINK-CONTENT');
    fs.writeFileSync(target, 'TOPSECRET');
    const real = vi.spyOn(fs, 'realpathSync').mockReturnValue(target);
    try {
      expect(readDocumentBytes(link, { restrictExtensions: true })).toEqual({ ok: false, reason: 'unsupported-type' });
      const open = vi.spyOn(fs, 'openSync');
      readDocumentBytes(link, { restrictExtensions: false });
      expect(open.mock.calls[0][0]).toBe(target); // the resolved path, not the dropped one
      open.mockRestore();
    } finally {
      real.mockRestore();
    }
  });

  it('a missing file is unreadable and logs a WARN naming the code only, never the path', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const missing = path.join(dir, 'gone-secret-name.txt');
    expect(readDocumentBytes(missing, { restrictExtensions: true })).toEqual({ ok: false, reason: 'unreadable' });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('ENOENT');
    expect(String(warn.mock.calls[0][0])).not.toContain('gone-secret-name');
    warn.mockRestore();
  });
});

describe('countWords', () => {
  it('counts whitespace-separated words and treats blank text as 0', () => {
    expect(countWords('one two  three\nfour')).toBe(4);
    expect(countWords('   \n ')).toBe(0);
    expect(countWords('')).toBe(0);
  });
});
