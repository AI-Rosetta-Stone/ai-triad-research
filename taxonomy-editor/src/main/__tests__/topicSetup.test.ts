// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3191: every situation a new-topic screen must show can be produced by the stand-in, the channels carry it,
// and the packed app does not get the stand-in.

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
vi.mock('electron', () => ({ app: { isPackaged: false } }));
vi.mock('../ipc/trustedHandle.js', () => ({
  trustedHandle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, fn); },
}));

import { TOPIC_ERROR_CODES, type TopicProgressEvent, type TopicStepResult } from '../../shared/topicSetupContract.js';
import { createFakeRunner, FAKE_CASES } from '../topicSetup/fake/fakeRunner.js';
import { chooseTopicSetupRunner, registerTopicSetupHandlers } from '../ipc/topicSetupHandlers.js';
import { workAtRisk } from '../runningWork.js';
import type { TopicSetupRunner } from '../topicSetup/runner.js';
import { findPwsh } from '../topicSetup/psEnv.js';

const stand = {} as TopicSetupRunner;
import { CAMP_ROLES, CAMP_SLOTS } from '../../../../lib/topic/schema.js';
import { CampProfileSchema, SetupFlowSchema, SetupScopeSchema, SetupSubtopicsSchema } from '../../../../lib/topic/setupSchema.js';

const request = { runId: 'r1', command: 'New-TopicSeed' as const, params: {} };

async function run(fakeCase: string, cancel = new AbortController().signal) {
  const events: TopicProgressEvent[] = [];
  const result = await createFakeRunner(fakeCase, { stepMs: 0 }).run(request, (e) => events.push(e), cancel);
  return { events, result, kinds: events.map((e) => e.event) };
}

describe('the stand-in produces each case', () => {
  it('completed: each call is reported, then end', async () => {
    const { kinds, result } = await run('completed');
    expect(kinds).toEqual(['start', 'call', 'callDone', 'call', 'callDone', 'call', 'callDone', 'end']);
    expect(result).toMatchObject({ status: 'Completed', calls: 3, remaining: [] });
  });

  it('partial, cancelled and budget stop keep what was done and name what is left', async () => {
    for (const [name, status, calls] of [['partial', 'Partial', 2], ['cancelled', 'Cancelled', 1], ['budgetStop', 'BudgetStop', 1]] as const) {
      const { result, events } = await run(name);
      expect(result).toMatchObject({ status, calls });
      expect(result.done.length + result.remaining.length).toBe(3);
      expect(events.at(-1)).toEqual({ event: 'end', status });
    }
    expect((await run('budgetStop')).result).toMatchObject({ budgetUsd: 5, spentUsd: 4.99 });
  });

  it('a cancel from the screen stops before the next call', async () => {
    const cancel = new AbortController();
    cancel.abort();
    expect((await run('completed', cancel.signal)).result).toMatchObject({ status: 'Cancelled', calls: 0 });
  });

  it('failed with every error code, Busy and Changed among them', async () => {
    for (const code of TOPIC_ERROR_CODES) {
      const { result } = await run(`failed:${code}`);
      expect(result).toMatchObject({ status: 'Failed', error: { code } });
      expect(result.error?.problem.length).toBeGreaterThan(0);
    }
  });

  it('a crash sends no end and reads as Internal', async () => {
    const { kinds, result } = await run('crash');
    expect(kinds).not.toContain('end');
    expect(result).toMatchObject({ status: 'Failed', error: { code: 'Internal' } });
  });

  it('gives a flow file the shared schema accepts, or says it is invalid', async () => {
    const read = await createFakeRunner('completed').readFlow();
    expect(read.state).toBe('ok');
    if (read.state === 'ok') expect(SetupFlowSchema.safeParse(read.flow).success).toBe(true);
    expect((await createFakeRunner('failed:InvalidPack').readFlow()).state).toBe('invalid');
  });

  it('gives saved scope and sub-topics the shared schemas accept (t/3332)', async () => {
    const fake = createFakeRunner('completed');
    const scope = await fake.readScope();
    const subtopics = await fake.readSubtopics();
    expect(scope.state === 'ok' && SetupScopeSchema.safeParse(scope.scope).success).toBe(true);
    expect(subtopics.state === 'ok' && SetupSubtopicsSchema.safeParse(subtopics.subtopics).success).toBe(true);
  });

  it('gives approved camps whose profiles the shared schema accepts (t/3341)', async () => {
    const read = await createFakeRunner('completed').readCamps();
    expect(read.state === 'ok' && read.camps.map((c) => c.slot)).toEqual(['orange', 'blue']);
    if (read.state !== 'ok') return;
    // The screen draws only the manifest's slots and roles.
    for (const c of read.camps) { expect(CAMP_SLOTS).toContain(c.slot); expect(CAMP_ROLES).toContain(c.role); }
    for (const { key, proponents, keyTexts } of read.camps) expect(CampProfileSchema.safeParse({ schemaVersion: 1, key, proponents, keyTexts }).success).toBe(true);
  });

  it('gives a plan without running, and status for Get-TopicStatus', async () => {
    const fake = createFakeRunner('completed', { stepMs: 0 });
    const plan = await fake.plan(request);
    expect(plan).toMatchObject({ ok: true, plan: { calls: 3 } });
    const status = await fake.run({ runId: 'r2', command: 'Get-TopicStatus', params: {} }, () => {}, new AbortController().signal);
    expect(status).toMatchObject({ status: 'Completed', calls: 0, result: { topicId: 'energy-policy' } });
    expect(FAKE_CASES).toHaveLength(5 + TOPIC_ERROR_CODES.length);
  });
});

describe('the channels', () => {
  const sent: unknown[] = [];
  const event = { sender: { isDestroyed: () => false, send: (channel: string, data: unknown) => sent.push([channel, data]) } };

  it('sends progress with the run id and resolves with the result', async () => {
    registerTopicSetupHandlers(Promise.resolve(createFakeRunner('completed', { stepMs: 0 })));
    const result = (await handlers.get('topic-setup-run')!(event, request)) as TopicStepResult;
    expect(result.status).toBe('Completed');
    expect(sent[0]).toEqual(['topic-setup-progress', { runId: 'r1', progress: expect.objectContaining({ event: 'start' }) }]);
  });

  it('counts a running command that changes something as work a restart would stop, and not a read (t/3504)', async () => {
    registerTopicSetupHandlers(Promise.resolve(createFakeRunner('completed', { stepMs: 20 })));
    const step = 'A topic setup step is still running.';
    expect(workAtRisk([])).not.toContain(step);
    const changing = handlers.get('topic-setup-run')!(event, request) as Promise<TopicStepResult>;
    expect(workAtRisk([])).toContain(step);
    await changing;
    expect(workAtRisk([])).not.toContain(step);
    const reading = handlers.get('topic-setup-run')!(event, { runId: 'r9', command: 'Get-TopicStatus', params: {} }) as Promise<TopicStepResult>;
    expect(workAtRisk([])).not.toContain(step);
    await reading;
  });

  it('cancels the named run, and a runner that throws reads as Internal', async () => {
    registerTopicSetupHandlers(Promise.resolve(createFakeRunner('completed', { stepMs: 5 })));
    const going = handlers.get('topic-setup-run')!(event, request) as Promise<TopicStepResult>;
    await handlers.get('topic-setup-cancel')!(event, 'r1');
    expect((await going).status).toBe('Cancelled');

    registerTopicSetupHandlers(Promise.resolve({ ...stand, run: async () => { throw new Error('boom'); } }));
    expect(await handlers.get('topic-setup-run')!(event, request)).toMatchObject({ error: { code: 'Internal' } });
  });
});

describe('whether PowerShell 7 is there (t/3456)', () => {
  const failed = (code: string): Error => Object.assign(new Error(code), { code });
  const ask = (): unknown => {
    registerTopicSetupHandlers(Promise.resolve(stand));
    return handlers.get('topic-setup-powershell-present')!({});
  };

  it('answers yes where findPwsh finds it, and no where it finds nothing', () => {
    expect(ask()).toBe(findPwsh() !== null);
    const found = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
    const entry = vi.spyOn(fs, 'lstatSync').mockImplementation(() => { throw failed('ENOENT'); });
    try {
      expect(ask()).toBe(false);
      found.mockReturnValue(true);
      expect(ask()).toBe(true);
    } finally {
      found.mockRestore();
      entry.mockRestore();
    }
  });

  // A Store install is an app alias: existsSync denies it, lstat sees it, and following it is refused.
  const find = (platform: NodeJS.Platform, followed: string): string | null => {
    const spies = [
      vi.spyOn(fs, 'existsSync').mockReturnValue(false),
      vi.spyOn(fs, 'lstatSync').mockReturnValue({} as never),
      vi.spyOn(fs, 'statSync').mockImplementation(() => { throw failed(followed); }),
    ];
    try {
      return findPwsh({ PATH: path.resolve('WindowsApps') }, platform);
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
  };

  it('finds an app alias that existsSync denies', () => {
    expect(find('win32', 'EACCES')).toBe(path.join(path.resolve('WindowsApps'), 'pwsh.exe'));
  });

  it('does not count a link to something that is gone, or look for aliases off Windows', () => {
    expect(find('win32', 'ENOENT')).toBeNull();
    expect(find('linux', 'EACCES')).toBeNull();
  });
});

describe('the packed app does not get the stand-in', () => {
  const editor = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

  it('a packed app uses the real runner even with the variable set', async () => {
    expect(await chooseTopicSetupRunner(true, 'completed', async () => stand)).toBe(stand);
    expect(await chooseTopicSetupRunner(false, undefined, async () => stand)).toBe(stand);
    expect(await chooseTopicSetupRunner(false, 'completed', async () => stand)).not.toBe(stand);
  });

  it('electron-builder leaves its compiled folder out', () => {
    const yml = fs.readFileSync(path.join(editor, 'electron-builder.yml'), 'utf-8');
    const excluded = /- "!(dist\/main\/\*\*\/topicSetup\/fake\/\*\*)"/.exec(yml)?.[1];
    expect(excluded).toBeDefined();
    expect(path.posix.matchesGlob('dist/main/taxonomy-editor/src/main/topicSetup/fake/fakeRunner.js', excluded!)).toBe(true);
  });
});
