// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3265: the debate list names the camps of the served topic, not only the AI topic's.

import { describe, it, expect, vi, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const h = vi.hoisted(() => ({ root: '', ctx: undefined as unknown }));

vi.mock('../fileIO.js', () => ({ resolveDataPath: (sub: string) => `${h.root}/${sub}` }));
vi.mock('../servedTopic.js', () => ({ servedTopic: () => ({ kind: 'pack', ctx: h.ctx }), assertTopicServed: () => {} }));
vi.mock('../../../../lib/debate/calibrationLogger.js', () => ({ extractCalibrationData: () => null, appendCalibrationLog: () => undefined }));

h.root = fs.mkdtempSync(path.join(os.tmpdir(), 'debate-camps-'));
const tfs = guardedFs(h.root);
afterAll(() => { tfs.rmSync(h.root, { recursive: true, force: true }); });

describe('debate list camps (t/3265)', () => {
  it('lists the camps of a topic with other camp keys', async () => {
    const { createTopicContext } = await import('../../../../lib/topic/context.js');
    const manifest = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-b/topic.json'), 'utf-8'));
    const ctx = createTopicContext(manifest, { packRoot: h.root });
    h.ctx = ctx;
    tfs.mkdirSync(path.join(h.root, 'debates'), { recursive: true });
    tfs.writeFileSync(path.join(h.root, 'debates', 'debate-b1.json'), JSON.stringify({
      id: 'b1', created_at: '2026-12-24T00:00:00Z', updated_at: '2026-12-24T00:00:00Z', phase: 'opening', topic: { original: 'T' },
      transcript: ctx.camps.map((c) => ({ type: 'opening', speaker: c.key })),
    }), 'utf-8');

    const { listDebateSessions } = await import('../debateIO.js');
    const sessions = await listDebateSessions();
    expect(sessions[0]?.camps).toEqual(ctx.camps.map((c) => c.prefix));
  });
});
