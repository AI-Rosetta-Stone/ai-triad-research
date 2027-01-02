// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/4021: a draft test's list row carries counts only, and a draft that can't be counted is still listed. */

import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const h = vi.hoisted(() => ({ root: '' }));

vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => {
    if (!h.root) h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'debateio-draft-summary-'));
    return path.join(h.root, sub);
  },
}));

vi.mock('../../../../lib/debate/calibrationLogger.js', () => ({
  extractCalibrationData: () => null,
  appendCalibrationLog: () => undefined,
}));

// Imported AFTER mocks so debateIO binds the mocked deps.
import { listDebateSessions } from '../debateIO.js';

const BASE = { created_at: '2027-01-02T10:00:00Z', updated_at: '2027-01-02T10:00:00Z', phase: 'setup', topic: { final: 'Topic' }, transcript: [] };

function writeDebate(id: string, extra: object): void {
  const dir = path.join(h.root, 'debates');
  guardedFs(h.root).mkdirSync(dir, { recursive: true });
  guardedFs(h.root).writeFileSync(path.join(dir, `debate-${id}.json`), JSON.stringify({ ...BASE, id, ...extra }), 'utf-8');
}

afterAll(() => {
  if (h.root) guardedFs(h.root).rmSync(h.root, { recursive: true, force: true });
});

describe('listDebateSessions draft counts (t/4021)', () => {
  it('rebuilds an older index, counts the draft, and writes no draft text into it', async () => {
    await listDebateSessions();
    const part = { id: 'P1', title: 'SECRET TITLE', text: 'SECRET TEXT', state: 'done', entry_ids: [], problems: [{ id: 'L1', statement: 'SECRET PROBLEM', raised_by: [] }] };
    writeDebate('d1', { active_povers: ['safetyist'], draft_test: { agenda: ['P1'], parts: [part] } });
    const index = path.join(h.root, 'debates', '.debate-index.json');
    const mtimeMs = fs.statSync(path.join(h.root, 'debates', 'debate-d1.json')).mtimeMs;
    guardedFs(h.root).writeFileSync(index, JSON.stringify({ v: 2, entries: { 'debate-d1.json': { mtimeMs, summary: { id: 'd1', title: 'cached' } } } }), 'utf-8');

    const row = (await listDebateSessions()).find(s => s.id === 'd1')!;

    expect(row.draft).toEqual({ total: 1, agenda: 1, read: 1, started: true, clear: false, problems: 1, decided: 0, untested: 0 });
    expect(fs.readFileSync(index, 'utf-8')).toContain('"v":3');
    expect(fs.readFileSync(index, 'utf-8')).not.toMatch(/SECRET/);
  });

  it('lists a debate whose draft_test is malformed, without draft counts', async () => {
    writeDebate('d2', { draft_test: { parts: 'not a list' } });
    const row = (await listDebateSessions()).find(s => s.id === 'd2')!;
    expect(row.title).toBe('Topic');
    expect(row.draft).toBeUndefined();
  });
});
