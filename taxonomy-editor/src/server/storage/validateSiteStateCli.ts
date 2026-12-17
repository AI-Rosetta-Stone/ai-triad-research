// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2456 (t/2428, DeployAzure's write gate): the operator validator for the three operator-written site-state files. It runs the SERVER'S OWN pure parsers
 * (`parseAuthorizedUsers`, `parseProxyTiers`, `parseRoleRecords`, t/2457) on a file's text and prints exactly ONE line, never any of the file's content:
 *
 *   OK entries=<n>        exit 0
 *   REFUSED <code>        exit 1
 *
 *   tsx src/server/storage/validateSiteStateCli.ts --store <authorized-users|role-records|proxy-tiers> --file <path>
 *
 * Security's three conditions (p/382#13, t/2456#3) sit on top of the parsers, which accept what the loader accepts:
 *   1. a stricter layer: authorized-users `users` must be an array of objects each with a non-empty string `name`; proxy-tiers must be a JSON object (the loader accepts
 *      `{"users":"abc"}` and `5`, so the parsers do too, and the gate must not);                                   -> REFUSED shape
 *   2. role-records: any dropped record or any duplicate is a refusal (the loader drops it and only logs a count); -> REFUSED role-dropped / role-duplicate
 *   3. role-records are always checked against the registry's topic ids (`SITE_TOPICS` of the environment, the setting the server reads) and a result with
 *      `topicChecked: false` is refused; a registry that cannot be built is                                      -> REFUSED registry
 * Other refusals: `not-json`, `shape`, `too-large`, `too-many` (the parsers' own codes), `usage` (bad arguments), `unreadable` (the file cannot be read).
 */

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { parseAuthorizedUsers } from '../authorizedUsers.js';
import { parseProxyTiers } from '../ai/proxyTiers.js';
import { parseRoleRecords } from '../roleRecords.js';
import { createTopicRegistry } from '../topicRegistry.js';
import { BUILTIN_AI_MANIFEST } from '../../../../lib/topic/builtinAi.js';

export const SITE_STATE_VALIDATOR_STORES = ['authorized-users', 'role-records', 'proxy-tiers'] as const;
export type ValidatorStore = typeof SITE_STATE_VALIDATOR_STORES[number];

export type ValidatorVerdict = { ok: true; entries: number } | { ok: false; code: string };

/** The one printed line of a verdict. */
export function verdictLine(v: ValidatorVerdict): string { return v.ok ? `OK entries=${v.entries}` : `REFUSED ${v.code}`; }

function isPlainObject(v: unknown): v is Record<string, unknown> { return v !== null && typeof v === 'object' && !Array.isArray(v); }

/** Parses `text` again for the stricter layer; the parsers have already accepted it as JSON, so this cannot throw for those stores. */
function reparse(text: string): unknown { return JSON.parse(text) as unknown; }

function checkAuthorizedUsers(text: string): ValidatorVerdict {
  const base = parseAuthorizedUsers(text);
  if (!base.ok) return base;
  const data = reparse(text);
  const users = isPlainObject(data) ? data.users : undefined;
  if (!Array.isArray(users)) return { ok: false, code: 'shape' };
  for (const u of users) if (!isPlainObject(u) || typeof u.name !== 'string' || u.name.trim() === '') return { ok: false, code: 'shape' };
  return base;
}

function checkProxyTiers(text: string): ValidatorVerdict {
  const base = parseProxyTiers(text);
  if (!base.ok) return base;
  return isPlainObject(reparse(text)) ? base : { ok: false, code: 'shape' };
}

function checkRoleRecords(text: string, topicIds: readonly string[] | null): ValidatorVerdict {
  if (topicIds === null || topicIds.length === 0) return { ok: false, code: 'registry' };
  const r = parseRoleRecords(text, { topicIds });
  if (!r.ok) return r;
  if (!r.topicChecked) return { ok: false, code: 'registry' };
  const dropped = Object.values(r.dropped).reduce((a, b) => a + b, 0);
  if (dropped > 0) return { ok: false, code: 'role-dropped' };
  if (r.duplicates > 0) return { ok: false, code: 'role-duplicate' };
  return { ok: true, entries: r.entries };
}

/** The pure verdict for one store's text. `topicIds` is the registry's ids for role-records (null = the registry could not be built). Never throws. */
export function validateSiteState(store: ValidatorStore, text: string, topicIds: readonly string[] | null): ValidatorVerdict {
  try {
    if (store === 'authorized-users') return checkAuthorizedUsers(text);
    if (store === 'proxy-tiers') return checkProxyTiers(text);
    return checkRoleRecords(text, topicIds);
  } catch (err) {
    /* telemetry — silent by design: this CLI prints one fixed word and never a message or content; a parser that threw is a refusal */
    void err;
    return { ok: false, code: 'shape' };
  }
}

/** The registry's topic ids from the environment the server reads (`SITE_TOPICS`, `SITE_TOPICS_REQUIRED`), or null when it cannot be built. */
export function registryTopicIds(env: NodeJS.ProcessEnv): string[] | null {
  try {
    return createTopicRegistry({
      settingText: env.SITE_TOPICS, requiredText: env.SITE_TOPICS_REQUIRED,
      derived: () => ({ dataRoot: process.cwd(), stateRoot: process.cwd() }),
      builtinTopicId: BUILTIN_AI_MANIFEST.topic.id,
      warn: () => { /* the validator prints one line only */ },
    }).ids();
  } catch (err) {
    /* telemetry — silent by design: a registry that cannot be built is the fixed refusal `registry`; no message is printed */
    void err;
    return null;
  }
}

/** The whole command for `argv`: reads the file, returns the printed line and the exit code. Never throws, never prints content. */
export function runValidator(argv: readonly string[], env: NodeJS.ProcessEnv, readFile: (p: string) => string = (p) => fs.readFileSync(p, 'utf8')): { line: string; code: 0 | 1 } {
  const arg = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined; };
  const refuse = (code: string): { line: string; code: 1 } => ({ line: `REFUSED ${code}`, code: 1 });
  const store = arg('store'); const file = arg('file');
  if (argv.length !== 4 || !store || !file || !(SITE_STATE_VALIDATOR_STORES as readonly string[]).includes(store)) return refuse('usage');
  let text: string;
  try { text = readFile(file); } catch (err) { /* telemetry — silent by design: the fixed refusal `unreadable`; an fs message can hold a path */ void err; return refuse('unreadable'); }
  const verdict = validateSiteState(store as ValidatorStore, text, store === 'role-records' ? registryTopicIds(env) : null);
  return { line: verdictLine(verdict), code: verdict.ok ? 0 : 1 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const r = runValidator(process.argv.slice(2), process.env);
  process.stdout.write(`${r.line}\n`);
  process.exitCode = r.code;
}
