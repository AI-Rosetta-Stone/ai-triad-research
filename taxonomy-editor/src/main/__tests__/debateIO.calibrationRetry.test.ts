// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2821 (ElectronMain p/244#84): the calibration point's revision is computed BEFORE `calibration_log` is set on the debate, so a
// revision that cannot be computed leaves the debate saved without the field and a later save tries again.

import { afterAll, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const h = vi.hoisted(() => ({ root: '' }));
vi.mock('../fileIO.js', () => ({
  resolveDataPath: (sub: string) => {
    if (!h.root) h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'debateio-calib-'));
    return path.join(h.root, sub);
  },
}));
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

import { loadDebateSession, saveDebateSession } from '../debateIO.js';

import { BUILTIN_AI_CONTEXT } from '../../../../lib/topic/browser.js';

const session = (id: string): Record<string, unknown> => ({ id, title: 'a debate', topic: { original: 't', final: 't' }, active_povers: [], transcript: [{ id: 's1', type: 'concluding', speaker: 'system', content: 'end' }] });

const tfs = guardedFs(h.root); // debateIO read DEBATES_DIR at import, so the temp root exists by now
afterAll(() => { tfs.rmSync(h.root, { recursive: true, force: true }); });

describe('the calibration point of a concluded debate (t/2821)', () => {
  it('is set on the debate when the revision can be computed', async () => {
    await saveDebateSession(session('calib-ok'), 'renderer', BUILTIN_AI_CONTEXT);
    expect((await loadDebateSession('calib-ok') as Record<string, unknown>).calibration_log).toBeDefined();
  });

  it('is left unset, and the debate still saves, when the revision throws', async () => {
    const { id, camps, campKeys } = BUILTIN_AI_CONTEXT; // a bare camp list names no persona files, so topicRevisionFor refuses it
    await saveDebateSession(session('calib-fail'), 'renderer', { id, camps, campKeys });
    const stored = await loadDebateSession('calib-fail') as Record<string, unknown>;
    expect(stored.title).toBe('a debate');
    expect(stored.calibration_log).toBeUndefined();
  });
});
