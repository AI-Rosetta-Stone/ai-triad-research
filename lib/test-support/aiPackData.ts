// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The one way a vitest file asks for the AI pack's data (t/2803, rules 1 and 2 of t/2800; setting agreed with PowerShell on t/2800#2 and p/95#164).
 *
 * A vitest file that needs the AI data (`ai-triad-data`) is named `*.aipack.test.ts` and opens its suite with `describeAiPack(name, (root) => { ... })`. The platform run
 * excludes the pattern; the compatibility run includes only it. What happens when the data is absent is decided here, never by an early return that passes quietly:
 *
 *   AI_TRIAD_REQUIRE_DATA unset or '0'  the suite is SKIPPED, and the skip reason names the mark and the root looked in
 *   AI_TRIAD_REQUIRE_DATA='1'           the suite FAILS: one test that throws an ActionableError naming the root, the setting and `.aitriad.json`
 *   anything else                       an ActionableError at collection, so a typo cannot read as off
 *
 * "Has data" is the same in both runtimes (the Pester half uses the same test): the resolved data root holds `taxonomy/Origin/accelerationist.json`. The root is
 * `AI_TRIAD_DATA_ROOT`, else `.aitriad.json` `data_root`, else the monorepo sibling `../ai-triad-data`, with the worktree fallback of `dataRootResolver`.
 * Test support only; never imported by an app.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'vitest';
import { ActionableError } from '../debate/errors.js';
import { resolveDataRoot } from '../electron-shared/dataRootResolver.js';

/** The strict setting. */
export const REQUIRE_DATA_ENV = 'AI_TRIAD_REQUIRE_DATA';
/** The file whose presence means the AI data is there. */
export const AI_PACK_MARKER = path.join('taxonomy', 'Origin', 'accelerationist.json');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');

export type AiDataRoot = { available: true; root: string } | { available: false; root: string; reason: string };

function configuredDataRoot(repoRoot: string): string {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, '.aitriad.json'), 'utf8')) as { data_root?: unknown };
    if (typeof cfg.data_root === 'string' && cfg.data_root !== '') return cfg.data_root;
  } catch { /* no readable .aitriad.json: the monorepo sibling is the documented default */ }
  return '../ai-triad-data';
}

/** True when AI_TRIAD_REQUIRE_DATA is '1'; false when unset, empty or '0'; throws for any other value. */
export function requireAiData(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env[REQUIRE_DATA_ENV];
  if (v === undefined || v === '' || v === '0') return false;
  if (v === '1') return true;
  throw new ActionableError({
    goal: 'Read the strict-data setting of the test run',
    problem: `${REQUIRE_DATA_ENV} is "${v.slice(0, 20)}"; only "1" (fail when the AI data is absent) and "0" or unset (skip) are meant`,
    location: 'lib/test-support/aiPackData.ts',
    nextSteps: [`Set ${REQUIRE_DATA_ENV}=1 in the compatibility run, or leave it unset.`],
    code: 'ai_data_setting_invalid',
  });
}

/** Where the AI data is, and whether it is there. Pure of vitest; the tests of this file call it with a fake environment. */
export function findAiData(opts: { env?: NodeJS.ProcessEnv; repoRoot?: string } = {}): AiDataRoot {
  const env = opts.env ?? process.env;
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const resolved = resolveDataRoot({ env: env.AI_TRIAD_DATA_ROOT, configDataRoot: configuredDataRoot(repoRoot), projectRoot: repoRoot, isPackaged: false });
  const root = resolved.dataRoot;
  if (fs.existsSync(path.join(root, AI_PACK_MARKER))) return { available: true, root };
  return { available: false, root, reason: `no ${AI_PACK_MARKER.replaceAll('\\', '/')} under ${root} (the AI data repository is not checked out there)` };
}

/**
 * Opens a suite that needs the AI data. With data, `body(root)` registers the tests. Without: skipped with a reason, or, under AI_TRIAD_REQUIRE_DATA=1, a single
 * failing test says why. The body never runs without data, so it may read files while registering tests.
 */
/** The part of vitest the helper uses, injectable so its three arms can be tested without a nested run. */
export interface SuiteApi { describe: ((name: string, fn: () => void) => void) & { skip: (name: string, fn: () => void) => void }; it: (name: string, fn: () => void) => void }

export function describeAiPack(name: string, body: (root: string) => void, opts: { env?: NodeJS.ProcessEnv; repoRoot?: string; api?: SuiteApi } = {}): void {
  const api: SuiteApi = opts.api ?? { describe, it };
  const found = findAiData(opts);
  if (found.available) { api.describe(name, () => body(found.root)); return; }
  if (requireAiData(opts.env)) {
    api.describe(name, () => {
      api.it(`the AI data is required (${REQUIRE_DATA_ENV}=1)`, () => {
        throw new ActionableError({
          goal: `Run "${name}", a *.aipack.test.ts suite, against the AI data`,
          problem: found.reason,
          location: 'lib/test-support/aiPackData.ts',
          nextSteps: ['Check out ai-triad-data beside this repository, or set AI_TRIAD_DATA_ROOT to it (or data_root in .aitriad.json).', `Unset ${REQUIRE_DATA_ENV} to skip these suites where the data is absent.`],
          code: 'ai_data_required',
        });
      });
    });
    return;
  }
  api.describe.skip(`${name} [*.aipack.test.ts skipped: ${found.reason}]`, () => { api.it('needs the AI data', () => undefined); });
}
