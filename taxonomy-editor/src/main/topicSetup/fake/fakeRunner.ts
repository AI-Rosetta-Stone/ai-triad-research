// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3191: a stand-in for the setup commands, so the screens can be built before the commands exist. FOR
// DEVELOPMENT ONLY: electron-builder.yml leaves this folder out of the packed app. It calls no model, reads no key
// and writes nothing. The data is made up.
//
// Start the dev app with AITRIAD_FAKE_TOPIC_SETUP set to a case:
//   completed | partial | cancelled | budgetStop | crash | failed:<error code>
// or to @<file>, whose text is the case, read again on every run (change the file, no restart).

import fs from 'fs';
import { TOPIC_ERROR_CODES } from '../../../shared/topicSetupContract.js';
import type {
  TopicCommandName, TopicCommandRequest, TopicErrorCode, TopicStepResult, TopicStatus,
} from '../../../shared/topicSetupContract.js';
import { internalFailure, type TopicSetupRunner } from '../runner.js';
import type { StageId } from '../../../../../lib/topic/setupSchema.js';

export type FakeCase = 'completed' | 'partial' | 'cancelled' | 'budgetStop' | 'crash' | `failed:${TopicErrorCode}`;

export const FAKE_CASES: FakeCase[] = [
  'completed', 'partial', 'cancelled', 'budgetStop', 'crash', ...TOPIC_ERROR_CODES.map((code): FakeCase => `failed:${code}`),
];

const MODEL_COMMANDS: Partial<Record<TopicCommandName, { stage: StageId; parts: string[] }>> = {
  'Test-TopicIssue': { stage: '1', parts: ['wording checks'] },
  'Find-TopicSubtopic': { stage: '2', parts: ['sub-topics'] },
  'Find-TopicCamp': { stage: '3', parts: ['camps', 'comparison'] },
  'New-TopicSeed': { stage: '4', parts: ['perspective 1', 'perspective 2', 'perspective 3'] },
  'New-CampPersona': { stage: '5', parts: ['voice 1', 'voice 2', 'voice 3'] },
  'Test-CampPersona': { stage: '5', parts: ['test debate'] },
};

const PROBLEMS: Record<TopicErrorCode, string> = {
  NoKey: 'There is no API key for the model this step uses.',
  Offline: 'The AI provider could not be reached.',
  BadReply: 'The AI provider answered in a form the app could not use.',
  InvalidInput: 'One of the entries is too long or empty.',
  ProviderRefused: 'The AI provider refused the request.',
  InvalidPack: 'The topic folder is missing a file it needs.',
  GitRefused: 'The topic folder has a Git setting the app does not allow.',
  Busy: 'This step is already running somewhere else.',
  Changed: 'This draft was changed somewhere else since you opened it.',
  MissingTool: 'Node or Python was not found on this machine.',
  Internal: 'The command stopped without a result.',
};

const CALL_COST = 0.02;
const AT = '2026-01-01T12:00:00.000Z';

const STATUS: TopicStatus = {
  state: 'InSetup', topicId: 'energy-policy', name: 'Energy policy', issue: 'How should a country change where its energy comes from?',
  budgetUsd: 5, spentUsd: 0.06,
  stages: [
    { stage: '1', state: 'approved', approvedBy: 'A. Person', approvedAt: AT, calls: 1, costUsd: 0.02, running: false },
    { stage: '2', state: 'in_progress', calls: 2, costUsd: 0.04, running: false, lastRun: { outcome: 'failed', message: PROBLEMS.BadReply, at: AT } },
  ],
  flagged: [],
  measures: { evidenced: 0, citedNotEvidenced: 0, noSource: 0, nodesNotIndexed: 0, indexCurrent: null, documents: 0, awaitingReview: 0 },
  nextAction: { command: 'Find-TopicSubtopic', stage: '2', reason: 'The sub-topics are not approved yet.' },
};

/** Made-up results with the field names the contract lists. A command not named here answers with an empty object. */
const RESULTS: Partial<Record<TopicCommandName, unknown>> = {
  'Get-TopicStatus': STATUS,
  'Approve-TaxonomyProposal': { applied: 1, rejected: 0, failed: 0, skipped: 0, pending: 0, failures: [] },
  'Test-TopicIssue': {
    issue: STATUS.issue, rewrites: [],
    checks: {
      single_issue: { pass: true, reason: 'It asks one question.' }, two_sided: { pass: true, reason: 'Reasonable people disagree.' },
      neutral_wording: { pass: true, reason: 'No side is favoured.' }, clear_scope: { pass: true, reason: 'It says what is in question.' },
    },
    topicId: 'energy-policy', domainPhrase: 'energy policy',
    coreProposition: 'The energy mix should change faster than it is changing now.', tensions: ['Cost against speed', 'Security against openness'],
  },
  'Find-TopicSubtopic': {
    subtopics: [
      { label: 'Grid and storage', description: 'What the network needs to carry a new mix.', tensions: ['Who pays for the lines'] },
      { label: 'Nuclear power', description: 'Whether to build, keep or close reactors.', tensions: ['Cost against reliability'] },
    ],
  },
};

export function createFakeRunner(source: string, options: { stepMs?: number } = {}): TopicSetupRunner {
  const stepMs = options.stepMs ?? 800;
  const current = (): FakeCase => {
    const text = (source.startsWith('@') ? fs.readFileSync(source.slice(1), 'utf-8') : source).trim();
    const found = FAKE_CASES.find((c) => c === text);
    if (found) return found;
    console.warn(`[topicSetup fake] WARN: unknown case "${text}"; using "completed". Cases: ${FAKE_CASES.join(', ')}`);
    return 'completed';
  };
  const wait = () => new Promise<void>((resolve) => setTimeout(resolve, stepMs));

  const failed = (request: TopicCommandRequest, code: TopicErrorCode): TopicStepResult => ({
    ...internalFailure(request, PROBLEMS[code]),
    stage: MODEL_COMMANDS[request.command]?.stage,
    error: { code, goal: 'Set up a new topic', problem: PROBLEMS[code], location: request.command, nextSteps: ['Try the step again.'] },
  });

  return {
    async plan(request) {
      const chosen = current();
      // -WhatIf needs no key and makes no call, so only refusals about the pack or the input reach it.
      if (chosen === 'failed:InvalidPack' || chosen === 'failed:InvalidInput') return { ok: false, failure: failed(request, chosen.slice(7) as TopicErrorCode) };
      const parts = MODEL_COMMANDS[request.command]?.parts ?? [];
      return {
        ok: true,
        plan: {
          calls: parts.length,
          parts: parts.map((part) => ({ part, model: 'example-model', inputTokens: 3000, expectedOutputTokens: 800, maxOutputTokens: 4000 })),
          costUsdLow: parts.length * CALL_COST, costUsdHigh: parts.length * CALL_COST * 3, budgetUsd: 5, spentUsd: 0.06, withinBudget: true,
        },
      };
    },

    async run(request, onProgress, cancel) {
      const chosen = current();
      await wait();
      if (chosen.startsWith('failed:')) return failed(request, chosen.slice(7) as TopicErrorCode);
      const result = RESULTS[request.command] ?? {};
      const model = MODEL_COMMANDS[request.command];
      if (!model) return { command: request.command, status: 'Completed', calls: 0, costUsd: 0, done: [], remaining: [], result };

      const { stage, parts } = model;
      // The call each stopping case stops before: the second, or the only one.
      const stopAt = Math.min(1, parts.length - 1);
      const done: string[] = [];
      const ended = (status: TopicStepResult['status']): TopicStepResult => ({
        command: request.command, stage, status, calls: done.length, costUsd: done.length * CALL_COST,
        done: [...done], remaining: parts.slice(done.length),
      });
      onProgress({ event: 'start', command: request.command, stage, totalCalls: parts.length });
      for (const [index, part] of parts.entries()) {
        if (cancel.aborted || (chosen === 'cancelled' && index === stopAt)) {
          onProgress({ event: 'end', status: 'Cancelled' });
          return ended('Cancelled');
        }
        if (chosen === 'budgetStop' && index === stopAt) {
          onProgress({ event: 'end', status: 'BudgetStop' });
          return { ...ended('BudgetStop'), budgetUsd: 5, spentUsd: 4.99, projectedUsd: 5 + parts.length * CALL_COST };
        }
        onProgress({ event: 'call', n: index + 1, of: parts.length, part });
        await wait();
        // A crash sends no `end` and no result line; the real bridge reports it as Internal.
        if (chosen === 'crash') return internalFailure(request, PROBLEMS.Internal);
        if (chosen === 'partial' && index === parts.length - 1) {
          onProgress({ event: 'end', status: 'Partial' });
          return { ...ended('Partial'), result, error: failed(request, 'BadReply').error };
        }
        done.push(part);
        onProgress({ event: 'callDone', n: index + 1, costUsd: CALL_COST });
      }
      onProgress({ event: 'end', status: 'Completed' });
      return { ...ended('Completed'), result };
    },

    async readScope() {
      if (current() === 'failed:InvalidPack') return { state: 'invalid', problem: PROBLEMS.InvalidPack };
      return { state: 'ok', scope: { schemaVersion: 1, in: ['Electricity and heat'], out: ['Transport fuels'], coreProposition: 'The energy mix should change faster than it is changing now.', tensions: ['Cost against speed'] } };
    },

    async readSubtopics() {
      if (current() === 'failed:InvalidPack') return { state: 'invalid', problem: PROBLEMS.InvalidPack };
      return { state: 'ok', subtopics: { schemaVersion: 1, subtopics: [{ id: 'grid-and-storage', label: 'Grid and storage', description: 'What the network needs to carry a new mix.', tensions: ['Who pays for the lines'] }] } };
    },

    async readSeeds() {
      return { state: 'ok', files: [{ file: 'seed-20260101-000000000.json', proposals: [{ index: 0, pov: 'builders', category: 'Beliefs', suggested_id: 'bld-beliefs-001', label: 'Demand is rising', description: 'Electricity demand grows faster than supply.', status: 'pending' }] }] };
    },

    async readVoices() {
      return { state: 'ok', voices: ['builders', 'stewards'].map((camp) => ({ camp, persona: camp === 'builders' ? { personality: 'Plain and practical.' } : null })) };
    },

    async readTestDebate() {
      return { state: 'ok', file: 'persona-test-20260101-000000-debate.json', transcript: [{ speaker: 'builders', type: 'statement', content: 'Build it now.' }] };
    },

    async readCamps() {
      if (current() === 'failed:InvalidPack') return { state: 'invalid', problem: PROBLEMS.InvalidPack };
      const camp = (key: string, prefix: string, label: string, role: string, slot: string) => ({
        key, prefix, label, role, slot, description: `What ${label.toLowerCase()} argue about the energy mix.`,
        proponents: [`People who argue as ${label.toLowerCase()} do`], keyTexts: [{ title: `The case of the ${label.toLowerCase()}`, year: 2025 }],
      });
      return {
        state: 'ok', policyActions: true, empiricalFactCheck: true,
        camps: [camp('builders', 'bld', 'Builders', 'for', 'orange'), camp('stewards', 'stw', 'Stewards', 'against', 'blue')],
      };
    },

    async readFlow() {
      if (current() === 'failed:InvalidPack') return { state: 'invalid', problem: PROBLEMS.InvalidPack };
      return {
        state: 'ok',
        flow: {
          schemaVersion: 1, revision: 3, updatedAt: AT, budgetUsd: 5,
          pending: { topicId: 'energy-policy', name: 'Energy policy', issue: STATUS.issue, domainPhrase: 'energy policy' },
          stages: {
            '1': { state: 'approved', approved: { by: 'A. Person', at: AT }, calls: 1, costUsd: 0.02 },
            '2': { state: 'in_progress', calls: 2, costUsd: 0.04, draft: { schemaVersion: 1 }, draftUpdatedAt: AT },
          },
          flagged: [],
        },
      };
    },
  };
}
