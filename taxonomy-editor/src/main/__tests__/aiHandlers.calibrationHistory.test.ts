// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1262: get-calibration-history returns lib's captureSnapshot() read from calibration-config.json
// (not the missing provisional-weights.json, not the constant relevance threshold 0.45).

vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { ipcMain } from 'electron';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';

const hoisted = vi.hoisted(() => {
  const base = process.env.TEMP || process.env.TMPDIR || '/tmp';
  return { root: `${base}/t1262-calib-${process.pid}-${Date.now()}` };
});

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp'), getVersion: vi.fn(() => '1.0.0') },
  safeStorage: { isEncryptionAvailable: vi.fn(() => false), encryptString: vi.fn(), decryptString: vi.fn() },
}));
vi.mock('../fileIO.js', async () => ({
  dataFiles: (await import('../packDataFiles.js')).createDataFiles({ root: () => hoisted.root, isPack: () => false }),
  PROJECT_ROOT: hoisted.root,
  getDataRootPath: vi.fn(() => hoisted.root),
  resolveDataPath: vi.fn((p: string) => p),
}));
vi.mock('../embeddings.js', () => ({ ensureModelListed: vi.fn(),
  generateText: vi.fn(), generateChatStream: vi.fn(), generateTextWithSearch: vi.fn(), computeEmbeddings: vi.fn(),
  computeQueryEmbedding: vi.fn(), updateNodeEmbeddings: vi.fn(), classifyNli: vi.fn(), setDebateTemperature: vi.fn(),
  getEmbeddingInfo: vi.fn(), resolveAiCallLogContext: vi.fn(() => ({ model: 'm', backend: 'gemini', keySource: 'store' })),
}));
vi.mock('../modelDiscovery.js', () => ({ refreshAIModels: vi.fn() }));
const record = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record }) }));

import { registerAiHandlers } from '../ipc/aiHandlers.js';

function handler(): () => Promise<{ current: Record<string, unknown> | null; history: unknown[] }> {
  const entry = (ipcMain.handle as ReturnType<typeof vi.fn>).mock.calls.find((c: unknown[]) => c[0] === 'get-calibration-history');
  if (!entry) throw new Error('get-calibration-history not registered');
  return entry[1];
}

beforeEach(() => {
  fs.mkdirSync(path.join(hoisted.root, 'lib', 'debate'), { recursive: true });
  fs.writeFileSync(path.join(hoisted.root, 'lib', 'debate', 'calibration-config.json'), JSON.stringify({
    thresholds: { argumentation_exit: 0.72 },
    network: { gc_trigger: 111 },
    relevance: { embedding_threshold: 0.48 },
  }));
  (ipcMain.handle as ReturnType<typeof vi.fn>).mockClear();
  registerAiHandlers();
});

afterEach(() => { fs.rmSync(hoisted.root, { recursive: true, force: true }); });

describe('get-calibration-history (t/1262)', () => {
  it('returns the live relevance threshold and config values, under the lib snapshot key names', async () => {
    const { current, history } = await handler()();
    expect(current).toMatchObject({ relevance_threshold: 0.48, argumentation_exit: 0.72, gc_trigger: 111 });
    expect(current).not.toHaveProperty('exploration_exit');
    expect(history).toEqual([]);
  });

  it('still returns the stored history', async () => {
    fs.mkdirSync(path.join(hoisted.root, 'calibration'), { recursive: true });
    fs.writeFileSync(path.join(hoisted.root, 'calibration', 'parameter-history.json'), JSON.stringify([{ timestamp: 't' }]));
    expect((await handler()()).history).toEqual([{ timestamp: 't' }]);
  });

  it('records a WARN for a history it cannot read, and still answers the current values (t/3217)', async () => {
    const tfs = guardedFs(hoisted.root);
    tfs.mkdirSync(path.join(hoisted.root, 'calibration'), { recursive: true });
    tfs.writeFileSync(path.join(hoisted.root, 'calibration', 'parameter-history.json'), 'not json');
    record.mockClear();
    const { current, history } = await handler()();
    expect(history).toEqual([]);
    expect(current).not.toBeNull();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: expect.stringContaining('parameter-history.json') }));
  });
});
