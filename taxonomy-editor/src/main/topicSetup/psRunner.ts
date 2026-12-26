// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: the real setup runner. It runs one command from its table through ps/invoke-topic-command.ps1. A command
// that calls a model is planned first with no key; the plan names the models, and only their keys are set for the run.
// The app runs no git and writes nothing in a pack. Design t/3192#3, Security's conditions t/3192#4. No Electron import.

import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import type { ChildProcess } from 'child_process';
import { readPackFileSync } from '../../../../lib/topic/packFiles.js';
import { parseTopicManifestResult } from '../../../../lib/topic/parse.js';
import { dropUnknownCompatRecords } from '../../../../lib/topic/compatRead.js';
import { TOPIC_MANIFEST_FILE } from '../../../../lib/topic/loader.js';
import { z } from 'zod';
import { CampProfileSchema, campProfilePath, SETUP_FILES, SetupFlowSchema, SetupScopeSchema, SetupSubtopicsSchema } from '../../../../lib/topic/setupSchema.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type {
  TopicCampsRead, TopicSetupCamp, TopicCommandName, TopicCommandRequest, TopicErrorCode, TopicFlowRead, TopicScopeRead, TopicSubtopicsRead, TopicPlanOutcome, TopicProgressEvent, TopicStepResult,
} from '../../shared/topicSetupContract.js';
import { createSetupReads } from './setupReads.js';
import { internalFailure, type TopicSetupRunner } from './runner.js';
import { checkRequest, type CommandSpec } from './commandTable.js';
import { baseEnv, findPwsh, keysForModels, type KeyDeps } from './psEnv.js';
import { killTree, redactValue, runScript } from './psProcess.js';
import { readPlan, readProgress, readStep } from './psSchemas.js';

export interface PsRunnerDeps extends KeyDeps {
  /** The command script, by absolute path. */
  script: string;
  /** The manifests of the two modules that hold the commands. */
  modules: string[];
  /** An app-owned folder, one subfolder per run. Also the command's working folder. */
  runRoot: string;
  /** The folder of the topic pack the app has open, or null. */
  openPack: () => string | null;
  /** The AI data folder when the AI topic is open, else null: only a read-only command runs there. */
  aiFolder?: () => string | null;
  /** Asks the person for a folder; null when they close the dialog. */
  chooseFolder: (command: TopicCommandName) => Promise<string | null>;
  pwsh?: () => string | null;
}

export interface PsRunner extends TopicSetupRunner {
  /** Stops every running command, with everything it started. */
  dispose(): void;
}

function failure(request: TopicCommandRequest, code: TopicErrorCode, problem: string, nextSteps: string[] = []): TopicStepResult {
  return {
    command: request.command, status: 'Failed', calls: 0, costUsd: 0, done: [], remaining: [],
    error: { code, goal: 'Set up a new topic', problem, location: 'topicSetup', nextSteps },
  };
}

const cancelled = (request: TopicCommandRequest): TopicStepResult =>
  ({ command: request.command, status: 'Cancelled', calls: 0, costUsd: 0, done: [], remaining: [] });

function record(command: string, message: string, detail: string): void {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'topicSetup', level: 'warn', message: `${command}: ${message}`,
    error: { name: 'TopicCommandError', message: detail },
  });
}

interface Invocation {
  request: TopicCommandRequest;
  spec: CommandSpec;
  pwsh: string;
  /** The open pack, the chosen folder, or the AI data folder. */
  folder: string;
  /** The folder is opened as a topic pack before the command runs. */
  opensPack: boolean;
  params: Record<string, unknown>;
}

interface Launch {
  whatIf: boolean;
  env: Record<string, string>;
  secrets: string[];
  onProgress: (event: TopicProgressEvent) => void;
  cancel?: AbortSignal;
}

/** A run folder older than this belongs to no live run, whichever copy of the app made it. */
const STALE_MS = 24 * 3_600_000;

/** Removes the run folders a crash left behind: nothing needs what a person typed after its run. */
function sweep(runRoot: string): void {
  try {
    if (!fs.existsSync(runRoot)) return;
    for (const name of fs.readdirSync(runRoot)) {
      const dir = path.join(runRoot, name);
      if (Date.now() - fs.statSync(dir).mtimeMs > STALE_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicSetup', level: 'warn', message: 'left-over run folders could not be removed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
  }
}

/** A folder Windows will not delete yet is left for the sweep: it must never replace a finished step's result. */
function removeRunFolder(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'topicSetup', level: 'warn', message: 'a run folder could not be removed',
      error: { name: (err as Error).name ?? 'Error', message: String(err) },
    });
  }
}

type Answer = { ok: true; value: unknown } | { ok: false; failure: TopicStepResult };

export function createPsRunner(deps: PsRunnerDeps): PsRunner {
  const children = new Set<ChildProcess>();
  const busy = new Set<string>();
  /** A pack made or opened here; it stands in for the app's own until a restart serves it. */
  let chosen: string | null = null;
  const pack = () => chosen ?? deps.openPack();

  /** One of the topic's setup files, read through the safe path and checked. `what` names it in the problem shown to the person. */
  function readSetup<S extends z.ZodType>(file: string, schema: S, what: string): { state: 'ok'; value: z.output<S> } | { state: 'absent' } | { state: 'invalid'; problem: string } {
    const folder = pack();
    if (!folder) return { state: 'absent' };
    try {
      const bytes = readPackFileSync(folder, file);
      if (!bytes) return { state: 'absent' };
      const read = schema.safeParse(JSON.parse(bytes.toString('utf8')));
      if (read.success) return { state: 'ok', value: redactValue(read.data, []) as z.output<S> };
      return { state: 'invalid', problem: `The topic's ${what} file is not in the expected form.` };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'topicSetup', level: 'warn', message: `the ${what} file could not be read`,
        error: { name: (err as Error).name ?? 'Error', message: String(err) },
      });
      return { state: 'invalid', problem: `The topic's ${what} file could not be read.` };
    }
  }

  /** t/3341: approving stage 3 removes the draft, so approved camps are read from the manifest and the profile files. */
  function readApprovedCamps(): TopicCampsRead {
    const file = readSetup(TOPIC_MANIFEST_FILE, z.unknown(), 'topic');
    if (file.state !== 'ok') return file;
    const parsed = parseTopicManifestResult(dropUnknownCompatRecords(file.value).raw);
    if (!parsed.ok) return { state: 'invalid', problem: 'The topic\'s topic file is not in the expected form.' };
    const camps: TopicSetupCamp[] = [];
    for (const { key, prefix, label, role, description, slot } of parsed.manifest.camps) {
      const profile = readSetup(campProfilePath(key), CampProfileSchema, `${key} camp profile`);
      if (profile.state === 'invalid') return profile;
      if (profile.state === 'ok' && profile.value.key !== key) return { state: 'invalid', problem: `The topic's ${key} camp profile file is for another camp.` };
      const { proponents, keyTexts } = profile.state === 'ok' ? profile.value : { proponents: [], keyTexts: [] };
      camps.push({ key, prefix, label, role, description, ...(slot ? { slot } : {}), proponents, keyTexts });
    }
    const { policyActions, empiricalFactCheck } = parsed.manifest.modules;
    return { state: 'ok', camps, policyActions: policyActions.enabled, empiricalFactCheck: empiricalFactCheck.enabled };
  }

  sweep(deps.runRoot);
  const { seedPath, ...reads } = createSetupReads(pack);

  /**
   * What the run loads and opens. A read over a pack that keeps its own documents needs the small module alone (t/3477):
   * the large one takes seconds to load, and the read is given the pack by path, so there is nothing to open.
   */
  function loading(run: Invocation): { modules: string[]; pack: string; alone: boolean } {
    const alone = run.opensPack && run.spec.readOnly === true && fs.existsSync(path.join(run.folder, 'sources'));
    return alone
      ? { modules: deps.modules.filter((m) => path.basename(m) === 'RosettaStone.psd1'), pack: '', alone }
      : { modules: deps.modules, pack: run.opensPack ? run.folder : '', alone };
  }

  /** One process: the request file, the run, and the folder gone again whatever happened. */
  async function launch(run: Invocation, how: Launch): Promise<Answer> {
    const dir = path.join(deps.runRoot, randomUUID());
    const requestFile = path.join(dir, 'request.json');
    const cancelFile = path.join(dir, 'cancel');
    // An abort listener: a throw here would reach uncaughtException.
    const askToStop = () => {
      try {
        fs.writeFileSync(cancelFile, '');
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'topicSetup', level: 'warn', message: 'the cancel file could not be written',
          error: { name: (err as Error).name ?? 'Error', message: String(err) },
        });
      }
    };
    try {
      fs.mkdirSync(dir, { recursive: true });
      const params = { ...run.params };
      if (how.whatIf) params.WhatIf = true;
      else if (run.spec.callsModel) Object.assign(params, { ProgressJson: true, CancelFile: cancelFile });
      fs.writeFileSync(requestFile, JSON.stringify({
        command: run.request.command, callsModel: run.spec.callsModel, ...loading(run), params,
      }), { encoding: 'utf8', mode: 0o600 });
      how.cancel?.addEventListener('abort', askToStop);
      let spawned: ChildProcess | undefined;
      const outcome = await runScript({
        pwsh: run.pwsh, args: ['-NoProfile', '-NonInteractive', '-File', deps.script, '-Request', requestFile], cwd: dir,
        env: how.env, secrets: how.secrets, silenceMs: run.spec.silenceMs,
        onSpawn: (child) => { spawned = child; children.add(child); },
        onProgress: (value) => {
          const event = readProgress(value);
          if (event) how.onProgress(event);
          else record(run.request.command, 'a progress line was not in the expected form', '');
        },
      });
      if (spawned) children.delete(spawned);
      if (outcome.ok) return { ok: true, value: outcome.result };
      record(run.request.command, outcome.problem, outcome.notes);
      const unknownCost = run.spec.callsModel && !how.whatIf ? ' What it cost is not known.' : '';
      return { ok: false, failure: internalFailure(run.request, outcome.problem + unknownCost) };
    } finally {
      how.cancel?.removeEventListener('abort', askToStop);
      removeRunFolder(dir);
    }
  }

  /** The command's `File` becomes the `-Path` of that seed file in the open pack. */
  function onSeedFile(request: TopicCommandRequest, spec: CommandSpec, pwsh: string, folder: string | null, params: Record<string, unknown>): Invocation | TopicStepResult {
    const { File: name, ...rest } = params;
    const file = typeof name === 'string' ? seedPath(name) : null;
    if (!folder || !file) return failure(request, 'InvalidInput', 'That file of drafted ideas is not in the open topic.');
    return { request, spec, pwsh, folder, opensPack: true, params: { ...rest, Path: path.join(folder, file) } };
  }

  /** Checks the request and finds what it runs on. A closed dialog is a cancel. */
  async function prepare(request: TopicCommandRequest, chosenFolder?: string): Promise<Invocation | TopicStepResult> {
    const checked = checkRequest(request.command, request.params);
    if (!checked.ok) return failure(request, 'InvalidInput', checked.problem);
    const pwsh = (deps.pwsh ?? findPwsh)();
    if (!pwsh) return failure(request, 'MissingTool', 'PowerShell 7 was not found on this machine.', ['Install PowerShell 7, then try again.']);
    if (![deps.script, ...deps.modules].every((file) => fs.existsSync(file))) {
      return failure(request, 'MissingTool', 'This copy of the app does not include the topic setup commands.');
    }
    const { spec, params } = checked;
    if (spec.choosesFolder) {
      const folder = chosenFolder ?? await deps.chooseFolder(request.command);
      return folder ? { request, spec, pwsh, folder, opensPack: false, params: { ...params, Path: folder } } : cancelled(request);
    }
    const folder = pack();
    if (spec.takesSeedFile) return onSeedFile(request, spec, pwsh, folder, params);
    // A status is asked for by path: opening a pack still in setup leaves no session topic for it to fall back on (t/3465).
    if (folder) return { request, spec, pwsh, folder, opensPack: true, params: spec.readOnly ? { ...params, Path: folder } : params };
    const ai = spec.readOnly ? deps.aiFolder?.() : null;
    if (ai) return { request, spec, pwsh, folder: ai, opensPack: false, params: { ...params, Path: ai } };
    return failure(request, 'InvalidPack', 'No topic folder is open.', ['Open or create a topic first.']);
  }

  async function planFor(run: Invocation): Promise<TopicPlanOutcome> {
    const answer = await launch(run, { whatIf: true, env: baseEnv(deps.source), secrets: [], onProgress: () => {} });
    if (!answer.ok) return answer;
    const plan = readPlan(answer.value);
    if (plan) return { ok: true, plan };
    // A refusal under -WhatIf is a step result with its reason.
    const refused = readStep(answer.value, run.request.command);
    return { ok: false, failure: refused?.status === 'Failed' ? refused : internalFailure(run.request, 'The command\'s estimate could not be read.') };
  }

  async function execute(run: Invocation, onProgress: (event: TopicProgressEvent) => void, cancel: AbortSignal): Promise<TopicStepResult> {
    let env = baseEnv(deps.source);
    let secrets: string[] = [];
    if (run.spec.callsModel) {
      const planned = await planFor(run);
      if (!planned.ok) return planned.failure;
      const keys = keysForModels(planned.plan.parts.map((p) => p.model), deps);
      if (!keys.ok) return failure(run.request, keys.code, keys.problem, keys.code === 'NoKey' ? ['Add the key in Settings.'] : []);
      env = { ...env, ...keys.env };
      secrets = keys.secrets;
    }
    if (cancel.aborted) return cancelled(run.request);
    const answer = await launch(run, { whatIf: false, env, secrets, onProgress, cancel });
    if (!answer.ok) return answer.failure;
    const result = readStep(answer.value, run.request.command);
    if (!result) return internalFailure(run.request, 'The command\'s result could not be read.');
    if (run.spec.choosesFolder && result.status === 'Completed') chosen = run.folder;
    return run.spec.shapeResult && result.result !== undefined ? { ...result, result: run.spec.shapeResult(result.result) } : result;
  }

  return {
    async plan(request) {
      const run = await prepare(request);
      if ('status' in run) return { ok: false, failure: run };
      if (!run.spec.callsModel) return { ok: false, failure: failure(request, 'InvalidInput', 'This step calls no model, so it has no estimate.') };
      return planFor(run);
    },

    async run(request, onProgress, cancel, chosenFolder) {
      const run = await prepare(request, chosenFolder);
      if ('status' in run) return run;
      if (run.spec.readOnly) return execute(run, onProgress, cancel);
      if (busy.has(run.folder)) return failure(request, 'Busy', 'Another step is already running for this topic.', ['Wait for it to finish.']);
      busy.add(run.folder);
      try {
        return await execute(run, onProgress, cancel);
      } finally {
        busy.delete(run.folder);
      }
    },

    async readFlow(): Promise<TopicFlowRead> {
      const read = readSetup(SETUP_FILES.flow, SetupFlowSchema, 'progress');
      return read.state === 'ok' ? { state: 'ok', flow: read.value } : read;
    },

    async readScope(): Promise<TopicScopeRead> {
      const read = readSetup(SETUP_FILES.scope, SetupScopeSchema, 'scope');
      return read.state === 'ok' ? { state: 'ok', scope: read.value } : read;
    },

    async readSubtopics(): Promise<TopicSubtopicsRead> {
      const read = readSetup(SETUP_FILES.subtopics, SetupSubtopicsSchema, 'sub-topics');
      return read.state === 'ok' ? { state: 'ok', subtopics: read.value } : read;
    },

    async readCamps(): Promise<TopicCampsRead> {
      return readApprovedCamps();
    },

    ...reads,

    dispose() { for (const child of children) killTree(child); },
  };
}
