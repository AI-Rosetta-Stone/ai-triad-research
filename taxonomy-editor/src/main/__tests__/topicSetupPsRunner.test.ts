// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: the real runner against the real command script and a real PowerShell, with stand-in command modules.
// These tests FAIL, never skip, on a machine without PowerShell 7.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { guardedFs } from '../../../../lib/electron-shared/__tests__/tempRootGuard.js';
import { createPsRunner, type PsRunnerDeps } from '../topicSetup/psRunner.js';
import { findPwsh } from '../topicSetup/psEnv.js';
import { killLeftBehind } from '../topicSetup/psProcess.js';
import { checkRequest } from '../topicSetup/commandTable.js';
import type { TopicCommandRequest, TopicProgressEvent } from '../../shared/topicSetupContract.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'topic-runner-'));
const tfs = guardedFs(root);
const script = path.resolve(__dirname, '../ps/invoke-topic-command.ps1');
const moduleDir = path.join(root, 'modules', 'AITriad');
const pack = path.join(root, 'pack');
const SECRET = 'sk-test-0123456789abcdefghij';

// The stand-in commands. Each does one thing a test needs to see.
const MODULE = String.raw`
# A look-up the script's clean-up makes, failing on request.
function Get-CimInstance { if ($global:BreakLookup) { throw 'the management service is down' }; CimCmdlets\Get-CimInstance @args }
function Get-Process { if ($global:BreakLookup) { throw 'the process list is unavailable' }; Microsoft.PowerShell.Management\Get-Process @args }
function Use-TopicPack { param([string]$Path) $env:AI_TRIAD_DATA_ROOT = $Path; $global:Opened = $Path; [pscustomobject]@{ Path = $Path } }
function Get-TopicStatus {
  [pscustomobject]@{ opened = $global:Opened; keys = @(Get-ChildItem env: | Where-Object Name -match 'KEY|TOKEN' | ForEach-Object Name); cwd = (Get-Location).Path }
}
function Set-TopicIssue { param([string]$Issue, [string]$TopicId, [string]$DomainPhrase, [string[]]$Tension) if ($Issue -eq 'break the look-up') { $global:BreakLookup = $true }; [pscustomobject]@{ issue = $Issue; type = $Issue.GetType().Name; tension = @($Tension) } }
function Get-TopicCoverage { [Console]::Out.WriteLine('##result {"command":"Get-TopicCoverage","status":"Completed","calls":0,"costUsd":0,"done":[],"remaining":[]}'); 'x' }
function Test-TopicPack { exit 3 }
function Find-TopicSubtopic {
  param([switch]$WhatIf, [switch]$ProgressJson, [string]$CancelFile)
  if ($WhatIf) {
    if ($env:GEMINI_API_KEY) { throw 'a key reached the estimate' }
    return [pscustomobject]@{ calls = 1; parts = @([pscustomobject]@{ part = 'p'; model = 'm-gemini'; inputTokens = 1; expectedOutputTokens = 1; maxOutputTokens = 1 }); costUsdLow = 0; costUsdHigh = 1; budgetUsd = 5; spentUsd = 0; withinBudget = $true }
  }
  [Console]::Error.WriteLine('##topic {"event":"start","command":"Find-TopicSubtopic","stage":2,"totalCalls":1}')
  [Console]::Error.WriteLine("##topic {""event"":""call"",""n"":1,""of"":1,""part"":""$env:GEMINI_API_KEY""}")
  [Console]::Error.WriteLine("provider said $env:GEMINI_API_KEY")
  [pscustomobject]@{ command = 'Find-TopicSubtopic'; stage = 2; status = 'Completed'; calls = 1; costUsd = 0.02; done = @("echo $env:GEMINI_API_KEY"); remaining = @(); result = $null; error = $null }
}
function Find-TopicCamp {
  param([switch]$WhatIf, [switch]$ProgressJson, [string]$CancelFile)
  if ($WhatIf) { return [pscustomobject]@{ calls = 0; parts = @(); costUsdLow = 0; costUsdHigh = 0; budgetUsd = 5; spentUsd = 0; withinBudget = $true } }
  [Console]::Error.WriteLine('##topic {"event":"call","n":1,"of":1,"part":"waiting"}')
  while (-not [System.IO.File]::Exists($CancelFile)) { Start-Sleep -Milliseconds 50 }
  [pscustomobject]@{ command = 'Find-TopicCamp'; stage = 3; status = 'Cancelled'; calls = 0; costUsd = 0; done = @(); remaining = @(); result = $null; error = $null }
}
function Start-Holder {
  $child = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 120' -PassThru -NoNewWindow
  [System.IO.File]::WriteAllText((Join-Path $env:AI_TRIAD_DATA_ROOT 'holder.pid'), [string]$child.Id)
}
function Set-CampPersona { Start-Holder; 'done' }
function Set-TopicSubtopic { Start-Holder; [Environment]::Exit(0) }
function Resolve-TopicFlag {
  $child = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 120' -PassThru -NoNewWindow
  [System.IO.File]::WriteAllText((Join-Path $env:AI_TRIAD_DATA_ROOT 'grandchild.pid'), [string]$child.Id)
  Start-Sleep 120
}
`;

const registry = { models: [{ id: 'm-gemini', apiModelId: 'x', backend: 'gemini' }] } as unknown as ReturnType<PsRunnerDeps['registry']>;

function runner(over: Partial<PsRunnerDeps> = {}) {
  return createPsRunner({
    script,
    modules: [path.join(moduleDir, 'AITriad.psd1')],
    runRoot: path.join(root, 'runs'),
    openPack: () => pack,
    chooseFolder: async () => null,
    registry: () => registry,
    loadKey: () => SECRET,
    source: { ...process.env, ANTHROPIC_API_KEY: 'sk-other-0123456789abcdefghij', GH_TOKEN: 'x', AI_API_KEY: 'y' },
    ...over,
  });
}

const request = (command: string, params: Record<string, unknown> = {}) => ({ runId: 'r', command, params }) as TopicCommandRequest;
const run = (command: string, params: Record<string, unknown> = {}, onProgress: (e: TopicProgressEvent) => void = () => {}) =>
  runner().run(request(command, params), onProgress, new AbortController().signal);

beforeAll(() => {
  expect(findPwsh(), 'PowerShell 7 is required for these tests').toBeTruthy();
  tfs.mkdirSync(moduleDir, { recursive: true });
  tfs.mkdirSync(pack, { recursive: true });
  tfs.writeFileSync(path.join(moduleDir, 'AITriad.psm1'), MODULE);
  tfs.writeFileSync(path.join(moduleDir, 'AITriad.psd1'), "@{ RootModule = 'AITriad.psm1'; ModuleVersion = '1.0'; FunctionsToExport = '*' }");
});
afterAll(() => { tfs.rmSync(root, { recursive: true, force: true }); });

describe('the real setup runner', { timeout: 60_000 }, () => {
  it('opens the pack through Use-TopicPack and hands the process no key', async () => {
    const result = await run('Get-TopicStatus');
    expect(result).toMatchObject({ status: 'Completed', result: { opened: pack, keys: [] } });
    expect((result.result as { cwd: string }).cwd).toContain('runs');
  });

  it('delivers hostile text exactly as typed, and leaves no run folder behind', async () => {
    const issue = '-Force "quoted" \'single\' $(Get-Date) `n ; & | \n 2026-01-02T03:04:05Z é';
    const result = await run('Set-TopicIssue', { Issue: issue, Tension: ['$env:PATH'] });
    expect(result.result).toEqual({ issue, type: 'String', tension: ['$env:PATH'] });
    expect(fs.readdirSync(path.join(root, 'runs'))).toEqual([]);
  });

  it('plans without a key, then sets only that model\'s key and keeps it off every output', async () => {
    const events: TopicProgressEvent[] = [];
    const result = await run('Find-TopicSubtopic', {}, (e) => events.push(e));
    expect(result).toMatchObject({ status: 'Completed', stage: '2', done: ['echo [REDACTED]'] });
    expect(events).toEqual([
      { event: 'start', command: 'Find-TopicSubtopic', stage: '2', totalCalls: 1 },
      { event: 'call', n: 1, of: 1, part: '[REDACTED]' },
    ]);
  });

  it('refuses a model the app\'s registry does not list, and a missing key', async () => {
    const signal = new AbortController().signal;
    const unknown = await runner({ registry: () => ({ models: [] }) as never }).run(request('Find-TopicSubtopic'), () => {}, signal);
    expect(unknown.error?.code).toBe('InvalidInput');
    const noKey = await runner({ loadKey: () => null }).run(request('Find-TopicSubtopic'), () => {}, signal);
    expect(noKey.error?.code).toBe('NoKey');
  });

  it('builds a listed switch from a boolean, and only from a boolean', () => {
    expect(checkRequest('Set-TopicCamp', { PolicyActions: true, FactCheck: false })).toMatchObject({ ok: true, params: { PolicyActions: true } });
    expect(checkRequest('New-TopicSeed', { Situations: 'yes' })).toMatchObject({ ok: false });
    expect(checkRequest('New-TopicSeed', { Force: true })).toMatchObject({ ok: false });
  });

  it.each([
    ['a command not in the table', 'Remove-Item', {}],
    ['a parameter not in the table', 'Get-TopicStatus', { Path: 'C:/elsewhere' }],
    ['a switch from the page', 'Find-TopicSubtopic', { WhatIf: true }],
  ])('refuses %s', async (_what, command, params) => {
    expect((await run(command, params)).error?.code).toBe('InvalidInput');
  });

  it('calls a second result line, or a failed exit, Internal', async () => {
    expect((await run('Get-TopicCoverage')).error?.code).toBe('Internal');
    expect((await run('Test-TopicPack')).error?.code).toBe('Internal');
  });

  it('says MissingTool for a command the modules do not have, and for a copy without the scripts', async () => {
    expect((await run('Set-TopicCamp', { Camp: [] })).error?.code).toBe('MissingTool');
    const bare = runner({ modules: [path.join(root, 'absent.psd1')] });
    expect((await bare.run(request('Get-TopicStatus'), () => {}, new AbortController().signal)).error?.code).toBe('MissingTool');
  });

  it('runs one step at a time for a topic, and cancels nothing it has not started', async () => {
    const one = runner();
    const cancel = new AbortController();
    const first = one.run(request('Set-TopicIssue'), () => {}, cancel.signal);
    await vi.waitFor(async () => expect((await one.run(request('Set-TopicIssue'), () => {}, cancel.signal)).error?.code).toBe('Busy'));
    // A status changes nothing, so it is not made to wait (t/3465).
    expect((await one.run(request('Get-TopicStatus'), () => {}, cancel.signal)).status).toBe('Completed');
    await first;
    const stopped = new AbortController();
    stopped.abort();
    expect((await one.run(request('Set-TopicIssue'), () => {}, stopped.signal)).status).toBe('Cancelled');
  });

  it('asks a running step to stop through the cancel file', async () => {
    const cancel = new AbortController();
    const result = await runner().run(request('Find-TopicCamp'), () => cancel.abort(), cancel.signal);
    expect(result.status).toBe('Cancelled');
  });

  it('ends the process and everything it started when the app quits', async () => {
    const one = runner();
    const pidFile = path.join(pack, 'grandchild.pid');
    const going = one.run(request('Resolve-TopicFlag'), () => {}, new AbortController().signal);
    await vi.waitFor(() => expect(Number(fs.readFileSync(pidFile, 'utf8'))).toBeGreaterThan(0), { timeout: 30_000, interval: 200 });
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
    one.dispose();
    expect((await going).error?.code).toBe('Internal');
    await vi.waitFor(() => expect(() => process.kill(grandchild, 0)).toThrow(), { timeout: 10_000 });
  });

  it.each([
    ['returns while something it started still holds the output', 'Set-CampPersona', 'Completed'],
    ['ends PowerShell while something it started still holds the output', 'Set-TopicSubtopic', 'Failed'],
  ])('finishes, and ends the process left behind, when a command %s', async (_what, command, status) => {
    const result = await run(command);
    expect(result.status).toBe(status);
    const holder = Number(fs.readFileSync(path.join(pack, 'holder.pid'), 'utf8'));
    await vi.waitFor(() => expect(() => process.kill(holder, 0)).toThrow(), { timeout: 10_000 });
  });

  it.skipIf(process.platform !== 'win32')('ends by parent id only a child created while that PowerShell ran', async () => {
    const before = Date.now();
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
    await new Promise((done) => setTimeout(done, 1_500));
    const after = Date.now();
    const alive = () => { try { return process.kill(other.pid as number, 0); } catch { return false; } };
    // It is older than the run that is said to have had this parent's id, so it is not ours.
    await killLeftBehind(findPwsh() as string, process.pid, { from: after, to: after }, root);
    expect(alive()).toBe(true);
    await killLeftBehind(findPwsh() as string, process.pid, { from: before - 1_000, to: after }, root);
    await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 10_000 });
  });

  it('sweeps only old run folders, so a second copy of the app leaves a live run alone', () => {
    const runs = path.join(root, 'runs');
    const [live, stale] = [path.join(runs, 'live'), path.join(runs, 'stale')];
    for (const dir of [live, stale]) tfs.mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 48 * 3_600_000);
    fs.utimesSync(stale, old, old);
    runner();
    expect([fs.existsSync(live), fs.existsSync(stale)]).toEqual([true, false]);
    tfs.rmSync(live, { recursive: true, force: true });
  });

  it('returns a finished step whose run folder cannot be deleted', async () => {
    const one = runner();
    const spy = vi.spyOn(fs, 'rmSync').mockImplementation(() => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); });
    const result = await one.run(request('Get-TopicStatus'), () => {}, new AbortController().signal);
    spy.mockRestore();
    expect(result.status).toBe('Completed');
  });

  it('does not throw when the cancel file cannot be written', async () => {
    const one = runner();
    const real = fs.writeFileSync;
    const spy = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith('cancel')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return real(file, ...(rest as [string]));
    });
    const cancel = new AbortController();
    const result = await one.run(request('Find-TopicCamp'), () => { expect(() => cancel.abort()).not.toThrow(); one.dispose(); }, cancel.signal);
    spy.mockRestore();
    expect(result.error?.problem).toContain('What it cost is not known.');
  });

  it('keeps a finished step\'s result when the clean-up cannot list processes', async () => {
    const result = await run('Set-TopicIssue', { Issue: 'break the look-up' });
    expect(result).toMatchObject({ status: 'Completed', result: { issue: 'break the look-up' } });
  });

  it('reads approved camps from topic.json and the profiles, or says why not (t/3341)', async () => {
    const manifestFile = path.join(pack, 'topic.json');
    tfs.rmSync(manifestFile, { force: true });
    tfs.rmSync(path.join(pack, 'camps'), { recursive: true, force: true });
    expect(await runner().readCamps()).toEqual({ state: 'absent' });

    const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../lib/topic/__fixtures__/two-pack/pack-a/topic.json'), 'utf8'));
    tfs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const [first, second] = manifest.camps;
    tfs.mkdirSync(path.join(pack, 'camps'), { recursive: true });
    const profile = { schemaVersion: 1, key: first.key, proponents: ['Grid engineers'], keyTexts: [{ title: 'A text' }] };
    tfs.writeFileSync(path.join(pack, 'camps', `${first.key}.profile.json`), JSON.stringify(profile));
    const read = await runner().readCamps();
    expect(read).toMatchObject({ state: 'ok', policyActions: expect.any(Boolean), empiricalFactCheck: expect.any(Boolean) });
    expect(read.state === 'ok' && read.camps[0]).toMatchObject({ key: first.key, label: first.label, proponents: ['Grid engineers'], keyTexts: [{ title: 'A text' }] });
    expect(read.state === 'ok' && read.camps[1]).toMatchObject({ key: second.key, proponents: [], keyTexts: [] });

    tfs.writeFileSync(path.join(pack, 'camps', `${second.key}.profile.json`), JSON.stringify(profile));
    expect((await runner().readCamps()).state).toBe('invalid');
    tfs.writeFileSync(manifestFile, '{}');
    expect((await runner().readCamps()).state).toBe('invalid');
    tfs.rmSync(manifestFile, { force: true });
    tfs.rmSync(path.join(pack, 'camps'), { recursive: true, force: true });
  });

  it('reads the progress file from the open pack', async () => {
    expect(await runner().readFlow()).toEqual({ state: 'absent' });
    tfs.mkdirSync(path.join(pack, 'setup'), { recursive: true });
    tfs.writeFileSync(path.join(pack, 'setup', 'flow.json'), '{"nonsense": true}');
    expect((await runner().readFlow()).state).toBe('invalid');
  });

  it('reads the saved scope and sub-topics from the open pack, or says why not (t/3332)', async () => {
    const setup = path.join(pack, 'setup');
    tfs.rmSync(setup, { recursive: true, force: true });
    expect(await runner().readScope()).toEqual({ state: 'absent' });
    expect(await runner().readSubtopics()).toEqual({ state: 'absent' });
    const scope = { schemaVersion: 1, in: ['a'], out: [], tensions: [] };
    const subtopics = { schemaVersion: 1, subtopics: [{ id: 'grid', label: 'Grid', description: 'The network.', tensions: ['cost'] }] };
    tfs.mkdirSync(setup, { recursive: true });
    tfs.writeFileSync(path.join(setup, 'scope.json'), JSON.stringify(scope));
    tfs.writeFileSync(path.join(setup, 'subtopics.json'), JSON.stringify(subtopics));
    expect(await runner().readScope()).toEqual({ state: 'ok', scope });
    expect(await runner().readSubtopics()).toEqual({ state: 'ok', subtopics });
    tfs.writeFileSync(path.join(setup, 'scope.json'), '{');
    tfs.writeFileSync(path.join(setup, 'subtopics.json'), '{}');
    expect((await runner().readScope()).state).toBe('invalid');
    expect((await runner().readSubtopics()).state).toBe('invalid');
  });
});
