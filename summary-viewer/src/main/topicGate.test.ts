// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3368 (first half): the states a topic folder can be in when the app opens it (t/3364), and the IPC refusals they produce
// (t/3366). The classification cases mirror the table Platform Architect posted as t/3364#3: another topic's pack, an unreadable
// topic.json, a topic still in setup (only setup/flow.json), the AI topic, and no topic.json at all.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST } from '../../../lib/topic/index.js';
import { guardedFs } from '../../../lib/electron-shared/__tests__/tempRootGuard';
import { readTopicGate, type TopicGateState } from './topicGate.js';
import { registerIpcHandlers } from './ipcHandlers.js';

// The IPC tests below capture every handler registration instead of going through Electron; the classification tests above never
// touch Electron at all.
const captured = vi.hoisted(() => new Map<string, (event: unknown, ...args: unknown[]) => unknown>());

vi.mock('electron', () => ({
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => { captured.set(channel, handler); } },
  clipboard: { writeText: vi.fn() },
  app: { isPackaged: false, getPath: () => '/tmp', getAppPath: () => process.cwd() },
}));
vi.mock('./fileIO.js', () => ({ PROJECT_ROOT: process.cwd(), addTaxonomyNode: vi.fn(() => ({ success: true })) }));
vi.mock('./embeddings.js', () => ({}));
vi.mock('./generateContent.js', () => ({}));
vi.mock('./apiKeyStore.js', () => ({}));
vi.mock('./modelDiscovery.js', () => ({}));
vi.mock('./ollamaSettings.js', () => ({ SETTINGS_FILE_NAME: 'ollama-settings.json', readOllamaBaseUrl: () => 'http://127.0.0.1:11434', writeOllamaBaseUrl: vi.fn() }));
vi.mock('./ollamaModels.js', () => ({}));
vi.mock('./diagnosePython.js', () => ({}));
vi.mock('../../../lib/electron-shared/promptLoader.js', () => ({}));

describe('readTopicGate classifies the topic folder (t/3364, t/3366)', () => {
  let root: string;
  let gfs: ReturnType<typeof guardedFs>;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-t3366-'));
    gfs = guardedFs(root);
  });

  afterEach(() => {
    gfs.rmSync(root, { recursive: true, force: true });
  });

  it('opens a folder that is not a topic folder at all', async () => {
    expect(await readTopicGate(root)).toEqual({ open: true });
  });

  it('opens the AI topic pack', async () => {
    gfs.writeFileSync(path.join(root, 'topic.json'), JSON.stringify(BUILTIN_AI_MANIFEST));
    expect(await readTopicGate(root)).toEqual({ open: true });
  });

  it('blocks another topic pack and names it', async () => {
    const other = { ...BUILTIN_AI_MANIFEST, topic: { ...BUILTIN_AI_MANIFEST.topic, id: 'energy-policy', name: 'Energy Policy' } };
    gfs.writeFileSync(path.join(root, 'topic.json'), JSON.stringify(other));
    expect(await readTopicGate(root)).toEqual({ open: false, reason: 'other_topic', topicId: 'energy-policy', topicName: 'Energy Policy' });
  });

  it('blocks a topic that is still being set up', async () => {
    gfs.mkdirSync(path.join(root, 'setup'));
    gfs.writeFileSync(path.join(root, 'setup', 'flow.json'), JSON.stringify({ schemaVersion: 1, revision: 0, stages: {} }));
    expect(await readTopicGate(root)).toEqual({ open: false, reason: 'in_setup' });
  });

  it('blocks an unreadable topic.json', async () => {
    gfs.writeFileSync(path.join(root, 'topic.json'), '{ not json');
    expect(await readTopicGate(root)).toMatchObject({ open: false, reason: 'broken' });
  });

  it('blocks a broken setup flow with no topic.json', async () => {
    gfs.mkdirSync(path.join(root, 'setup'));
    gfs.writeFileSync(path.join(root, 'setup', 'flow.json'), '{ not json');
    expect(await readTopicGate(root)).toMatchObject({ open: false, reason: 'broken' });
  });

  it('blocks a flow whose stage 3 is approved but has no topic.json', async () => {
    gfs.mkdirSync(path.join(root, 'setup'));
    const flow = { schemaVersion: 1, revision: 0, stages: { '3': { state: 'approved', approved: { by: 'Someone', at: '2026-12-25T00:00:00Z' }, calls: 0, costUsd: 0 } } };
    gfs.writeFileSync(path.join(root, 'setup', 'flow.json'), JSON.stringify(flow));
    expect(await readTopicGate(root)).toMatchObject({ open: false, reason: 'broken' });
  });
});

describe('the IPC gate refuses pack writes and AI calls while blocked (t/3366)', () => {
  const blocked: TopicGateState = { open: false, reason: 'other_topic', topicId: 'energy-policy', topicName: 'Energy Policy' };

  afterEach(() => {
    captured.clear();
  });

  const invoke = (channel: string, ...args: unknown[]): unknown => {
    const handler = captured.get(channel);
    if (!handler) throw new Error(`channel not registered: ${channel}`);
    return handler(null, ...args);
  };

  const validReq = { pov: 'accelerationist', category: 'beliefs', label: 'Test node', description: 'A test node description' };

  it('refuses every pack-writing and AI-spending channel with an ActionableError', async () => {
    registerIpcHandlers(BUILTIN_AI_CONTEXT, blocked);

    const calls: Array<[string, unknown[]]> = [
      ['set-taxonomy-dir', ['Origin']],
      ['add-taxonomy-node', [validReq]],
      ['update-node-fields', ['node-1', { label: 'x' }]],
      ['persist-edges', [[]]],
      ['generate-content', ['system', 'user']],
      ['compute-embeddings', [['text']]],
      ['compute-query-embedding', ['text']],
      ['refresh-ai-models', []],
      ['list-ollama-models', []],
    ];
    for (const [channel, args] of calls) {
      await expect(Promise.resolve().then(() => invoke(channel, ...args))).rejects.toThrow(/cannot be opened/);
    }

    // The renderer can ask what was decided (t/3367 shows it).
    expect(invoke('get-topic-gate')).toEqual(blocked);
  });

  it('does not refuse while the gate is open', async () => {
    registerIpcHandlers(BUILTIN_AI_CONTEXT, { open: true });
    expect(invoke('get-topic-gate')).toEqual({ open: true });
    await expect(Promise.resolve().then(() => invoke('add-taxonomy-node', validReq))).resolves.toEqual({ success: true });
  });
});
