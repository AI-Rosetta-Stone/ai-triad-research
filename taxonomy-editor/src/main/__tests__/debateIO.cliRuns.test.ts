// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3011 (t/2990, incident t/2970): listing copies a CLI debate into place and leaves every cli-runs file as it was; delete removes the CLI source too.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ root: '' }));

vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => {
    if (!h.root) h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'debateio-cliruns-'));
    return path.join(h.root, sub);
  },
}));
vi.mock('../../../../lib/debate/calibrationLogger.js', () => ({ extractCalibrationData: () => null, appendCalibrationLog: () => undefined }));

import { listDebateSessions, deleteDebateSession } from '../debateIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const tfs = guardedFs(h.root); // debateIO read DEBATES_DIR at import, so the temp root exists by now

const debates = (): string => path.join(h.root, 'debates');
const cli = (): string => path.join(debates(), 'cli-runs');
const write = (file: string, data: unknown): void => tfs.writeFileSync(file, JSON.stringify(data), 'utf-8');
const debate = (id: string, title: string) => ({ id, title, transcript: [] });

beforeEach(() => {
  tfs.rmSync(debates(), { recursive: true, force: true });
  tfs.mkdirSync(cli(), { recursive: true });
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterAll(() => { tfs.rmSync(h.root, { recursive: true, force: true }); });

describe('cli-runs copy (t/3011)', () => {
  const read = (file: string): string => fs.readFileSync(file, 'utf-8');
  const debateFiles = (): string[] => fs.readdirSync(debates()).filter(f => f.startsWith('debate-'));
  const unusable: [string, unknown][] = [
    ['debate-a1-comments.json', { debateId: 'a1', comments: [] }],
    ['debate-a1-glossary.json', { id: 'a1', terms: [] }],
    ['debate-undefined.json', { id: 'a1' }],
    ['debate-a1-diagnostics.json', { id: 'a1' }],
    ['debate-noid.json', { title: 'no id' }],
    ['debate-bad.json', { id: '../escape' }],
    ['debate-num.json', { id: 7 }],
    ['debate-null.json', null],
    ['debate-corrupt.json', 'not an object'],
    ['notes.json', { id: 'n1' }],
  ];

  it('keeps every original byte for byte over two listings, and lists each debate once', async () => {
    write(path.join(cli(), 'debate-new1.json'), debate('new1', 'One'));
    write(path.join(cli(), 'topic-slug-debate.json'), debate('new2', 'Two'));
    for (const [name, data] of unusable) write(path.join(cli(), name), data);
    tfs.writeFileSync(path.join(cli(), 'broken-debate.json'), '{ not json', 'utf-8');
    const before = fs.readdirSync(cli()).map(f => [f, read(path.join(cli(), f))]);

    await listDebateSessions();
    const sessions = await listDebateSessions();

    expect(sessions.map(s => s.id).sort()).toEqual(['new1', 'new2']);
    expect(debateFiles().sort()).toEqual(['debate-new1.json', 'debate-new2.json']);
    expect(fs.readdirSync(cli()).map(f => [f, read(path.join(cli(), f))])).toEqual(before);
  });

  it('never overwrites an existing debate with a CLI file of the same id', async () => {
    write(path.join(debates(), 'debate-a1.json'), debate('a1', 'Newer'));
    write(path.join(cli(), 'debate-a1.json'), debate('a1', 'Older'));
    expect((await listDebateSessions()).map(s => s.title)).toEqual(['Newer']);
    expect(read(path.join(debates(), 'debate-a1.json'))).toContain('Newer');
  });

  it('a deleted debate stays gone: its CLI sources go with it, and only those', async () => {
    write(path.join(cli(), 'topic-slug-debate.json'), debate('new1', 'One'));
    write(path.join(cli(), 'debate-new1.json'), debate('new1', 'One again'));
    write(path.join(cli(), 'debate-keep.json'), debate('keep', 'Keep'));
    await listDebateSessions();
    deleteDebateSession('new1');
    expect((await listDebateSessions()).map(s => s.id)).toEqual(['keep']);
    expect(fs.readdirSync(cli())).toEqual(['debate-keep.json']);
  });

  it('delete also removes a top-level {slug}-debate.json with that id, and keeps one with another id', async () => {
    write(path.join(debates(), 'debate-new1.json'), debate('new1', 'One'));
    write(path.join(debates(), 'topic-slug-debate.json'), debate('new1', 'CLI output'));
    write(path.join(debates(), 'other-slug-debate.json'), debate('keep', 'Mentions new1'));
    tfs.writeFileSync(path.join(debates(), 'broken-debate.json'), '{ new1', 'utf-8');
    deleteDebateSession('new1');
    expect(fs.readdirSync(debates()).filter(f => f.endsWith('-debate.json')).sort()).toEqual(['broken-debate.json', 'other-slug-debate.json']);
  });

  it('never lists a diagnostics file beside the debates (t/2996)', async () => {
    write(path.join(debates(), 'debate-a1-diagnostics.json'), { id: 'a1' });
    expect(await listDebateSessions()).toEqual([]);
  });

  it('never moves or lists a comments, glossary or debate-undefined file beside the debates', async () => {
    const names = ['debate-a1-comments.json', 'debate-a1-glossary.json', 'debate-undefined.json'];
    for (const n of names) write(path.join(debates(), n), { comments: [] });
    expect(await listDebateSessions()).toEqual([]);
    for (const n of names) expect(fs.existsSync(path.join(debates(), n))).toBe(true);
  });
});
