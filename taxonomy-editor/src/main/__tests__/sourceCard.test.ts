// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2403 (t/2400): the desktop source card read. The real readSourceCard and followDuplicateOf run over a guarded temp sources folder.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ recorded: [] as { level?: string; message?: string }[] }));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: (e: { level?: string; message?: string }) => { h.recorded.push(e); } }) }));

import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { readSourceCard } from '../sourceCard.js';

let base: string; let src: string; let tfs: ReturnType<typeof guardedFs>;
const put = (id: string, meta: unknown): void => { tfs.mkdirSync(path.join(src, id), { recursive: true }); tfs.writeFileSync(path.join(src, id, 'metadata.json'), typeof meta === 'string' ? meta : JSON.stringify(meta)); };

beforeAll(() => { base = fs.mkdtempSync(path.join(os.tmpdir(), 'srccard-')); tfs = guardedFs(base); src = path.join(base, 'sources'); });
afterAll(() => { tfs.rmSync(base, { recursive: true, force: true }); });
beforeEach(() => { tfs.rmSync(src, { recursive: true, force: true }); tfs.mkdirSync(src, { recursive: true }); h.recorded = []; });

describe('readSourceCard', () => {
  it('answers the public fields of a source', () => {
    put('doc-1', { title: 'A Paper', authors: ['Ada', 'Bo'], date_published: '2025-03-01', url: 'https://x.example/p', source_type: 'paper', one_liner: 'It says things.', topic_tags: ['x'], secret_path: 'C:/hidden' });
    expect(readSourceCard(src, 'doc-1')).toEqual({ available: true, id: 'doc-1', title: 'A Paper', authors: ['Ada', 'Bo'], date_published: '2025-03-01', url: 'https://x.example/p', source_type: 'paper', one_liner: 'It says things.' });
  });

  it('uses the card defaults of the corpus index: id as title, no authors, source_time as the date, unknown type, null url and one-liner', () => {
    put('doc-2', { source_time: '2024-01-02', authors: 'not a list' });
    expect(readSourceCard(src, 'doc-2')).toEqual({ available: true, id: 'doc-2', title: 'doc-2', authors: [], date_published: '2024-01-02', url: null, source_type: 'unknown', one_liner: null });
  });

  it('follows one duplicate_of hop and answers the canonical id', () => {
    put('canon', { title: 'Canonical' });
    put('copy', { title: 'Copy', duplicate_of: 'canon' });
    expect(readSourceCard(src, 'copy')).toMatchObject({ available: true, id: 'canon', title: 'Canonical' });
  });

  it('answers available:false for an unknown id, a missing sources folder, and a folder without metadata', () => {
    tfs.mkdirSync(path.join(src, 'empty'), { recursive: true });
    expect(readSourceCard(src, 'nope')).toEqual({ available: false });
    expect(readSourceCard(src, 'empty')).toEqual({ available: false });
    expect(readSourceCard(null, 'doc-1')).toEqual({ available: false });
  });

  it.each(['../secret', '..', '.', '', 'a/b', 'a\\b', '..\\x', 'C:evil', 'x\u0000y', 42, null, undefined])('answers available:false for the unsafe id %j without reading anything', (id) => {
    // targets that EXIST where a path-joining reader would look, so only the id check can answer available:false
    put('secret', { title: 'No' });
    put(path.join('a', 'b'), { title: 'Nested' });
    tfs.mkdirSync(path.join(base, 'x'), { recursive: true }); tfs.writeFileSync(path.join(base, 'x', 'metadata.json'), '{"title":"Outside"}');
    expect(readSourceCard(src, id)).toEqual({ available: false });
  });

  it('answers available:false and records a WARN for unreadable metadata, never throwing', () => {
    put('bad', '{ not json');
    expect(readSourceCard(src, 'bad')).toEqual({ available: false });
    expect(h.recorded.some(r => r.level === 'warn' && /unreadable/.test(r.message ?? ''))).toBe(true);
  });
});
