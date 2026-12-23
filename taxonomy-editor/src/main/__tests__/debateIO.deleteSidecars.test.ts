// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2993: deleting a debate also deletes its comments and glossary files; a failed removal warns and the delete still succeeds.

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ root: '' }));

vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => {
    if (!h.root) h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'debateio-sidecars-'));
    return path.join(h.root, sub);
  },
}));
vi.mock('../../../../lib/debate/calibrationLogger.js', () => ({ extractCalibrationData: () => null, appendCalibrationLog: () => undefined }));

import { deleteDebateSession } from '../debateIO.js';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const tfs = guardedFs(h.root); // debateIO read DEBATES_DIR at import, so the temp root exists by now
const debates = (): string => path.join(h.root, 'debates');
const file = (name: string): string => path.join(debates(), name);
const write = (name: string): void => tfs.writeFileSync(file(name), '{}', 'utf-8');

beforeEach(() => {
  tfs.rmSync(debates(), { recursive: true, force: true });
  tfs.mkdirSync(debates(), { recursive: true });
});
afterAll(() => { tfs.rmSync(h.root, { recursive: true, force: true }); });

describe('deleteDebateSession sidecar files (t/2993)', () => {
  it('removes the comments and glossary files and leaves another debate’s', () => {
    for (const n of ['debate-a1.json', 'debate-a1-comments.json', 'debate-a1-glossary.json', 'debate-b2-comments.json']) write(n);
    deleteDebateSession('a1');
    expect(fs.readdirSync(debates()).filter(n => n.startsWith('debate-'))).toEqual(['debate-b2-comments.json']);
  });

  it('succeeds when there are none', () => {
    write('debate-a1.json');
    expect(() => deleteDebateSession('a1')).not.toThrow();
  });

  it('warns and still deletes the debate when a removal fails', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    write('debate-a1.json');
    tfs.mkdirSync(file('debate-a1-comments.json')); // a folder in its place: rmSync without recursive fails
    expect(() => deleteDebateSession('a1')).not.toThrow();
    expect(fs.existsSync(file('debate-a1.json'))).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('debate-a1-comments.json'));
    warn.mockRestore();
  });
});
