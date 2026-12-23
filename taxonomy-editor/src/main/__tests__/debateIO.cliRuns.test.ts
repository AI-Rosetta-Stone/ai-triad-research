// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2990 (incident t/2970): the cli-runs move never overwrites a debate and never moves a comments, glossary or id-less file.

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

import { listDebateSessions } from '../debateIO.js';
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

describe('cli-runs move (t/2990)', () => {
  it.each(['debate-new1.json', 'topic-slug-debate.json'])('moves a real %s up and lists it', async (name) => {
    write(path.join(cli(), name), debate('new1', 'From the CLI'));
    const sessions = await listDebateSessions();
    expect(sessions.map(s => s.id)).toEqual(['new1']);
    expect(fs.existsSync(path.join(debates(), 'debate-new1.json'))).toBe(true);
    expect(fs.existsSync(path.join(cli(), name))).toBe(false);
  });

  it('leaves both files when the debate already exists', async () => {
    write(path.join(debates(), 'debate-a1.json'), debate('a1', 'Newer'));
    write(path.join(cli(), 'debate-a1.json'), debate('a1', 'Older'));
    const sessions = await listDebateSessions();
    expect(sessions.map(s => s.title)).toEqual(['Newer']);
    expect(fs.existsSync(path.join(cli(), 'debate-a1.json'))).toBe(true);
    expect(console.warn).toHaveBeenCalled();
  });

  it.each([
    ['debate-a1-comments.json', { debateId: 'a1', comments: [] }],
    ['debate-a1-glossary.json', { id: 'a1', terms: [] }],
    ['debate-undefined.json', { id: 'a1' }],
    ['debate-noid.json', { title: 'no id' }],
    ['debate-bad.json', { id: '../escape' }],
    ['debate-num.json', { id: 7 }],
    ['debate-null.json', null],
    ['debate-corrupt.json', 'not an object'],
  ])('leaves %s in cli-runs', async (name, data) => {
    write(path.join(cli(), name), data);
    await listDebateSessions();
    expect(fs.existsSync(path.join(cli(), name))).toBe(true);
    expect(fs.readdirSync(debates()).filter(f => f.startsWith('debate-'))).toEqual([]);
  });

  it('never moves or lists a comments, glossary or debate-undefined file beside the debates', async () => {
    const names = ['debate-a1-comments.json', 'debate-a1-glossary.json', 'debate-undefined.json'];
    for (const n of names) write(path.join(debates(), n), { comments: [] });
    expect(await listDebateSessions()).toEqual([]);
    for (const n of names) expect(fs.existsSync(path.join(debates(), n))).toBe(true);
  });
});
