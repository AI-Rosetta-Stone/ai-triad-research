// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: the real topic commands, through the real runner and command script, give what the app's types say. Only the
// commands that call no model and are on main run here. These tests FAIL, never skip, on a machine without PowerShell 7 and git.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { afterAll, describe, expect, it } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { COMMANDS } from '../topicSetup/commandTable.js';
import { findPwsh } from '../topicSetup/psEnv.js';
import { createPsRunner, type PsRunnerDeps } from '../topicSetup/psRunner.js';
import type { TopicCommandName, TopicCommandRequest } from '../../shared/topicSetupContract.js';

const repo = path.resolve(__dirname, '../../../..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-real-'));
const tfs = guardedFs(root);
const pack = path.join(root, 'pack');
tfs.mkdirSync(pack);

const deps: PsRunnerDeps = {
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
};
const runner = createPsRunner(deps);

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

  // t/3465: the home page's two read-only commands, at once, in a pack and over the AI data folder.
  it('Get-TopicStatus and Get-TopicCoverage run side by side, in the pack and over the AI data folder', async () => {
    const [status, coverage] = await Promise.all([run('Get-TopicStatus', { CheckIndex: true }), run('Get-TopicCoverage')]);
    expect(status).toMatchObject({ status: 'Completed', result: { state: 'InSetup', measures: { documents: expect.any(Number) } } });
    expect(coverage).toMatchObject({ status: 'Completed' });

    const data = path.join(root, 'ai-data');
    tfs.mkdirSync(path.join(data, 'taxonomy', 'Origin'), { recursive: true });
    const ai = createPsRunner({ ...deps, openPack: () => null, aiFolder: () => data });
    const answer = await ai.run({ runId: 'a', command: 'Get-TopicStatus', params: {} } as TopicCommandRequest, () => {}, new AbortController().signal);
    expect(answer).toMatchObject({ status: 'Completed', result: { topicId: 'ai-policy', state: 'Ready' } });
    expect(await ai.run({ runId: 'b', command: 'Test-TopicPack', params: {} } as TopicCommandRequest, () => {}, new AbortController().signal))
      .toMatchObject({ status: 'Failed', error: { code: 'InvalidPack' } });
    ai.dispose();
  }, 600_000);

  // t/3477: over a pack with its own documents, a read loads the small module alone. It must say what the full load says.
  it('a status and a coverage read over a pack say the same with the small module alone as with both', async () => {
    tfs.mkdirSync(path.join(pack, 'sources'), { recursive: true });
    // The command script itself, as the runner ran it before: both modules, and the pack opened.
    const withBoth = (command: TopicCommandName, params: Record<string, unknown>) => {
      const request = path.join(root, 'request.json');
      tfs.writeFileSync(request, JSON.stringify({ command, callsModel: false, modules: deps.modules, pack, params }));
      const done = spawnSync(findPwsh()!, ['-NoProfile', '-NonInteractive', '-File', deps.script, '-Request', request], { env: deps.source as NodeJS.ProcessEnv, encoding: 'utf8', windowsHide: true });
      return JSON.parse(done.stdout.split('##result ')[1]) as { status: string; result: unknown };
    };
    const [status, coverage] = await Promise.all([run('Get-TopicStatus', { CheckIndex: true }), run('Get-TopicCoverage')]);
    const bothStatus = withBoth('Get-TopicStatus', { CheckIndex: true, Path: pack });
    const bothCoverage = withBoth('Get-TopicCoverage', { Path: pack });
    expect(bothStatus.status).toBe('Completed');
    expect(status).toMatchObject({ status: 'Completed', result: COMMANDS['Get-TopicStatus'].shapeResult!(bothStatus.result) as object });
    // An empty pack has no cells, which the runner leaves out and the script writes as null.
    expect(coverage.status).toBe('Completed');
    expect(coverage.result ?? null).toEqual(bothCoverage.result ?? null);
  }, 600_000);

  // t/3475: the app's apply command against the real script. One idea stays waiting, so no embeddings are built (no Python).
  it('Approve-TaxonomyProposal applies and rejects the choices sent, reports a refused one, and skips them when sent again', async () => {
    const folder = path.join(root, 'seeded');
    tfs.mkdirSync(folder);
    let open: string | null = null;
    const seeded = createPsRunner({ ...deps, openPack: () => open, chooseFolder: async () => folder });
    const step = (command: TopicCommandName, params: Record<string, unknown>) =>
      seeded.run({ runId: 's', command, params } as TopicCommandRequest, () => {}, new AbortController().signal);
    const done = { status: 'Completed' };
    expect(await step('New-TopicPack', { Name: 'Tidal power' })).toMatchObject(done);
    open = folder;
    expect(await step('Set-TopicIssue', { Issue: 'Should we?', TopicId: 'tidal-power', DomainPhrase: 'tidal' })).toMatchObject(done);
    expect(await step('Set-TopicSubtopic', { Subtopic: [{ label: 'Cost', description: 'a', tensions: ['t'] }, { label: 'Wildlife', description: 'b', tensions: ['t'] }] })).toMatchObject(done);
    const camp = (key: string, prefix: string, role: string) => ({ key, prefix, label: key, role, description: 'd', proponents: [] });
    expect(await step('Set-TopicCamp', { Camp: [camp('builder', 'bld', 'for'), camp('guardian', 'grd', 'against'), camp('doubter', 'dbt', 'skeptic')] })).toMatchObject(done);

    const idea = (n: number) => ({
      action: 'NEW', pov: 'builder', category: 'Beliefs', suggested_id: `bld-beliefs-00${n}`, label: `Idea ${n}`, description: 'd', rationale: 'r',
      subtopics: ['cost'], origin: 'seed', target_node_id: null, evidence_doc_ids: [], evidence_count: 0,
    });
    const file = 'seed-2026-12-26.json';
    tfs.mkdirSync(path.join(folder, 'taxonomy', 'proposals'), { recursive: true });
    tfs.writeFileSync(path.join(folder, 'taxonomy', 'proposals', file), JSON.stringify({ topic_id: 'tidal-power', proposals: [1, 2, 3, 4].map(idea) }));
    for (const pov of ['builder', 'guardian', 'doubter']) tfs.writeFileSync(path.join(folder, 'taxonomy', `${pov}.json`), JSON.stringify({ _schema_version: '1.0.0', _doc: 'd', pov, color_hex: '#000000', last_modified: '2026-12-26', nodes: [] }));

    const Decision = [{ index: 0, approve: true, label: 'A better title' }, { index: 1, approve: false }, { index: 2, approve: true, label: 'A better title' }];
    const first = await step('Approve-TaxonomyProposal', { File: file, Decision });
    expect(first).toMatchObject({ status: 'Completed', result: { applied: 1, rejected: 1, failed: 1, skipped: 0, pending: 2, failures: [{ index: 2, reason: expect.stringContaining('already used') }] } });
    expect(await step('Approve-TaxonomyProposal', { File: file, Decision: Decision.slice(0, 2) }))
      .toMatchObject({ status: 'Completed', result: { applied: 0, rejected: 0, failed: 0, skipped: 2, pending: 2, failures: [] } });
    const nodes = (JSON.parse(fs.readFileSync(path.join(folder, 'taxonomy', 'builder.json'), 'utf8')) as { nodes: { label: string }[] }).nodes;
    expect(nodes.map((n) => n.label)).toEqual(['A better title']);
    seeded.dispose();
  }, 600_000);
});
