// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: the real topic commands, through the real runner and command script, give what the app's types say. Only the
// commands that call no model and are on main run here. These tests FAIL, never skip, on a machine without PowerShell 7 and git.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, describe, expect, it } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { createPsRunner } from '../topicSetup/psRunner.js';
import type { TopicCommandName, TopicCommandRequest } from '../../shared/topicSetupContract.js';

const repo = path.resolve(__dirname, '../../../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-real-'));
const tfs = guardedFs(root);
const pack = path.join(root, 'pack');
tfs.mkdirSync(pack);

const runner = createPsRunner({
  script: path.resolve(__dirname, '../ps/invoke-topic-command.ps1'),
  modules: [path.join(repo, 'scripts', 'AITriad', 'AITriad.psd1'), path.join(repo, 'scripts', 'RosettaStone', 'RosettaStone.psd1')],
  runRoot: path.join(root, 'runs'),
  openPack: () => null, // New-TopicPack leaves the new folder open for the runs after it
  chooseFolder: async () => pack,
  registry: () => ({ models: [] }) as never,
  loadKey: () => null,
  source: {
    ...process.env, AI_TRIAD_DATA_ROOT: undefined,
    GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  },
});

const run = (command: TopicCommandName, params: Record<string, unknown> = {}) =>
  runner.run({ runId: 'r', command, params } as TopicCommandRequest, () => {}, new AbortController().signal);

afterAll(() => {
  runner.dispose();
  tfs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
});

describe('the real topic commands through the app runner (t/3192)', () => {
  it('New-TopicPack, Use-TopicPack and Save-TopicDraft give step results and a flow the app reads, refusals included', async () => {
    expect(await run('New-TopicPack', { Name: 'Energy policy' })).toMatchObject({ status: 'Completed', result: { Name: 'Energy policy' } });
    expect(await run('Use-TopicPack')).toMatchObject({ status: 'Completed', result: { State: 'InSetup' } });

    // One next step: PowerShell sends it as bare text.
    expect(await run('Save-TopicDraft', { Stage: 1, Draft: {} })).toMatchObject({
      status: 'Failed', error: { code: 'InvalidInput', problem: 'The draft has no schemaVersion.', nextSteps: [expect.any(String)] },
    });
    expect(await run('Save-TopicDraft', { Stage: 1, Draft: { schemaVersion: 1, issue: 'Should grids be public?' } }))
      .toMatchObject({ status: 'Completed', result: { Stage: 1, Revision: 1 } });
    expect(await run('Save-TopicDraft', { Stage: 1, Draft: { schemaVersion: 1 }, DraftUpdatedAt: '2000-01-01T00:00:00Z' }))
      .toMatchObject({ status: 'Failed', error: { code: 'Changed' } });

    expect(await runner.readFlow()).toMatchObject({ state: 'ok', flow: { stages: { 1: { draft: { issue: 'Should grids be public?' } } } } });
  }, 600_000);
});
