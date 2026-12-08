// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1530: debateIO's glossary wrappers against a real temp debates dir (same pattern as
// debateIO.inquiryOrigin.test.ts): source_turns are bounded by the saved debate's transcript, and
// the sidecar files never appear as debates in the list.

import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ debatesRoot: '' }));

vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => {
    if (!h.debatesRoot) h.debatesRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'debateio-glossary-'));
    return path.join(h.debatesRoot, sub);
  },
}));
vi.mock('../../../../lib/debate/calibrationLogger.js', () => ({
  extractCalibrationData: () => null,
  appendCalibrationLog: () => undefined,
}));

import { listDebateSessions, loadDebateGlossary, saveDebateGlossary } from '../debateIO.js';
import type { DebateGlossary } from '../debateGlossaryTypes.js';

afterAll(() => {
  if (h.debatesRoot) fs.rmSync(h.debatesRoot, { recursive: true, force: true });
});

const DEBATE = {
  id: 'g1', created_at: '2026-12-07T10:00:00Z', updated_at: '2026-12-07T10:00:00Z', phase: 'closed',
  topic: { final: 'Topic' }, transcript: [{ type: 'statement' }, { type: 'statement' }, { type: 'concluding' }],
};
const glossary = (turns: number[]): DebateGlossary => ({
  schema_version: 1, debate_id: 'g1',
  entries: [{ id: 'g-x', term: 'x', aliases: [], kind: 'text', definition: 'An x.', origin: 'admin', source_turns: turns, updated_at: '2026-12-07T10:00:00Z' }],
});

describe('debateIO glossary (t/1530)', () => {
  it('saves beside the debate, bounds source_turns by its transcript, and keeps sidecars out of the list', async () => {
    const dir = path.join(h.debatesRoot || (loadDebateGlossary('g1'), h.debatesRoot), 'debates');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'debate-g1.json'), JSON.stringify(DEBATE));
    fs.writeFileSync(path.join(dir, 'debate-g1-comments.json'), JSON.stringify({ comments: [] }));

    expect(loadDebateGlossary('g1').version).toBe('');
    await expect(saveDebateGlossary('g1', glossary([3]), '')).rejects.toThrow(/source_turns\[0\] must be an integer in 0\.\.2/);
    const forged = glossary([0, 2]);
    forged.entries[0].approved_by = 'forged-admin';
    const saved = await saveDebateGlossary('g1', forged, '');

    expect(fs.existsSync(path.join(dir, 'debate-g1-glossary.json'))).toBe(true);
    expect(loadDebateGlossary('g1')).toMatchObject({ version: saved.version, glossary: { entries: [{ term: 'x' }] } });
    // The real save path (what the IPC handler calls) stamps in main and drops the renderer's approved_by.
    expect(loadDebateGlossary('g1').glossary.entries[0].approved_by).toBe('desktop-admin');
    expect((await listDebateSessions()).map((s) => s.id)).toEqual(['g1']);
  });

  it('refuses to save a glossary for a debate that does not exist', async () => {
    await expect(saveDebateGlossary('nope', { ...glossary([0]), debate_id: 'nope' }, '')).rejects.toThrow(/not found/);
  });
});
