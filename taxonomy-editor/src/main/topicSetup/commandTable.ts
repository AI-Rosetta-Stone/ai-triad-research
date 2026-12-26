// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3192: the commands the app may run and the parameters a page may give each, from the contract (t/3149#9). Anything
// not listed is refused. No parameter here names a file or folder (Security, t/3192#4 condition 3). A switch a screen
// may turn on is listed as a boolean, and main builds it (t/3192#6). -WhatIf, -ProgressJson, -CancelFile, -Path,
// -Confirm are main's alone, and -Force waits until the command exists.

import type { TopicCommandName } from '../../shared/topicSetupContract.js';

type Param =
  | { type: 'text'; max: number; pattern?: RegExp }
  | { type: 'texts'; max: number }
  | { type: 'integer'; min: number; max: number }
  | { type: 'money' }
  | { type: 'object' }
  | { type: 'objects'; max?: number }
  | { type: 'switch' };

export interface CommandSpec {
  callsModel: boolean;
  /** How long the command may print nothing before it is stopped. */
  silenceMs: number;
  /** A command that takes its folder from a dialog; every other one works in the open pack. */
  choosesFolder?: true;
  /** `File` names one of the topic's seed files; main turns it into `-Path`. */
  takesSeedFile?: true;
  /**
   * Changes nothing (t/3465): it runs beside another step on the same topic, is not work a restart would lose, and runs over
   * the AI data folder too, which has no pack to open.
   */
  readOnly?: true;
  /** Turns the command's own object into the contract's, where the two differ. */
  shapeResult?: (value: unknown) => unknown;
  params: Record<string, Param>;
}

const MINUTE = 60_000;
const MAX_ITEMS = 50;
const MAX_JSON = 200_000;
/** A new topic drafts about 55 ideas, and each further batch adds to them. */
const MAX_DECISIONS = 2_000;
const SEED_FILE = /^seed-[0-9-]+\.json$/;

const text = (max = 2_000): Param => ({ type: 'text', max });
const texts: Param = { type: 'texts', max: 2_000 };
const camp = text(64);
const flag: Param = { type: 'switch' };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const lowerFirst = (v: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(v).map(([key, entry]) => [key.charAt(0).toLowerCase() + key.slice(1), entry]));

/** `State`, `Measures.Documents` as `state`, `measures.documents`: the names the contract's `TopicStatus` gives. */
function statusShape(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const status = lowerFirst(value);
  if (status.nextAction === null) delete status.nextAction;
  return isRecord(status.measures) ? { ...status, measures: lowerFirst(status.measures) } : status;
}
function applyShape(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const result = lowerFirst(value);
  const failures = Array.isArray(result.failures) ? result.failures : [];
  return { ...result, failures: failures.map((f) => (isRecord(f) ? lowerFirst(f) : f)) };
}
const model = (params: CommandSpec['params'], silenceMs = 10 * MINUTE): CommandSpec => ({ callsModel: true, silenceMs, params });
const local = (params: CommandSpec['params'], choosesFolder?: true): CommandSpec => ({ callsModel: false, silenceMs: 2 * MINUTE, params, choosesFolder });

export const COMMANDS: Record<TopicCommandName, CommandSpec> = {
  'Test-TopicIssue': model({ Issue: text(), ScopeIn: texts, ScopeOut: texts }),
  'Find-TopicSubtopic': model({}),
  'Find-TopicCamp': model({ ContrastSubtopic: texts }),
  'New-TopicSeed': model({ Camp: camp, Situations: flag }),
  'New-CampPersona': model({ Camp: camp }),
  'Test-CampPersona': model({ SubTopic: text(200) }, 30 * MINUTE),
  'New-TopicPack': local({ Name: text(200) }, true),
  'Use-TopicPack': local({}, true),
  'Get-TopicStatus': { ...local({ CheckIndex: flag }), readOnly: true, shapeResult: statusShape },
  'Set-TopicIssue': local({
    Issue: text(), TopicId: text(64), DomainPhrase: text(200), ScopeIn: texts, ScopeOut: texts, CoreProposition: text(), Tension: texts, BudgetUsd: { type: 'money' },
  }),
  'Set-TopicSubtopic': local({ Subtopic: { type: 'objects' } }),
  'Set-TopicCamp': local({ Camp: { type: 'objects' }, PolicyActions: flag, FactCheck: flag }),
  'Set-CampPersona': local({ Camp: camp, Persona: { type: 'object' } }),
  'Save-TopicDraft': local({ Stage: { type: 'integer', min: 1, max: 9 }, Draft: { type: 'object' }, DraftUpdatedAt: text(64) }),
  'Resolve-TopicFlag': local({ Kind: text(32), Id: text(200), Camp: camp }),
  'Get-TopicCoverage': { ...local({}), readOnly: true },
  'Test-TopicPack': local({}),
  // Rebuilds the embeddings after the last decision, which can take minutes and prints nothing.
  'Approve-TaxonomyProposal': {
    ...local({ File: { type: 'text', max: 64, pattern: SEED_FILE }, Decision: { type: 'objects', max: MAX_DECISIONS } }),
    silenceMs: 10 * MINUTE, takesSeedFile: true, shapeResult: applyShape,
  },
};

const isText = (v: unknown, max: number): boolean => typeof v === 'string' && v.length <= max && !v.includes('\0');
const isList = (v: unknown, each: (item: unknown) => boolean, max = MAX_ITEMS): boolean => Array.isArray(v) && v.length <= max && v.every(each);
const isSmall = (v: unknown): boolean => JSON.stringify(v).length <= MAX_JSON;

const matches = (v: string, pattern?: RegExp): boolean => !pattern || pattern.test(v);

function fits(spec: Param, v: unknown): boolean {
  switch (spec.type) {
    case 'text': return isText(v, spec.max) && matches(v as string, spec.pattern);
    case 'texts': return isList(v, (item) => isText(item, spec.max));
    case 'integer': return Number.isInteger(v) && (v as number) >= spec.min && (v as number) <= spec.max;
    case 'money': return typeof v === 'number' && Number.isFinite(v) && v >= 0;
    case 'object': return isRecord(v) && isSmall(v);
    case 'objects': return isList(v, isRecord, spec.max) && isSmall(v);
    case 'switch': return typeof v === 'boolean';
  }
}

export const isReadOnly = (command: string): boolean => Object.hasOwn(COMMANDS, command) && COMMANDS[command as TopicCommandName].readOnly === true;

export type Checked = { ok: true; spec: CommandSpec; params: Record<string, unknown> } | { ok: false; problem: string };

export function checkRequest(command: unknown, params: unknown): Checked {
  if (typeof command !== 'string' || !Object.hasOwn(COMMANDS, command)) return { ok: false, problem: 'The app does not run that command.' };
  const spec = COMMANDS[command as TopicCommandName];
  if (!isRecord(params)) return { ok: false, problem: 'The command was sent without its entries.' };
  const built: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(params)) {
    if (!Object.hasOwn(spec.params, name)) return { ok: false, problem: `${command} does not take '${name.slice(0, 40)}' here.` };
    if (!fits(spec.params[name], value)) return { ok: false, problem: `The entry for '${name}' is too long or not in the expected form.` };
    if (spec.params[name].type !== 'switch') built[name] = value;
    else if (value) built[name] = true;
  }
  return { ok: true, spec, params: built };
}
