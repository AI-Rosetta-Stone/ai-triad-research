// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1838: argument handling shared by the public-additions dry-run CLI and the apply CLI, with argv passed in so a test can drive it. */

import fs from 'fs';
import { ActionableError } from '../../../../lib/debate/errors.js';

/** The ids of the environment's PUBLISHED taxonomy: a JSON array or one id per line. An empty list is refused (it would drop every reference). */
export function readPublishedIds(file: string): Set<string> {
  const text = fs.readFileSync(file, 'utf8').trim();
  const list = text.startsWith('[') ? (JSON.parse(text) as unknown[]) : text.split(/\r?\n/);
  const ids = new Set(list.map(v => String(v).trim()).filter(v => v !== ''));
  if (ids.size === 0) {
    throw new ActionableError({ goal: 'Load the published taxonomy ids', problem: 'The ids file is empty', location: 'communityPublicAdditionsCliArgs', nextSteps: ["Pass the ids of the environment's published taxonomy"] });
  }
  return ids;
}

/**
 * Refuses any argument the mode does not know (a misspelled `--dry-run` must not run a real apply). `values` take the next token,
 * `bools` stand alone; anything else is refused before any storage client exists.
 */
export function assertKnownFlags(argv: string[], values: readonly string[], bools: readonly string[]): void {
  const rest = argv.slice(3); // [node, script, mode, ...flags]
  for (let i = 0; i < rest.length; i++) {
    const tok = rest[i];
    if (bools.includes(tok.replace(/^--/, '')) && tok.startsWith('--')) continue;
    if (tok.startsWith('--') && values.includes(tok.slice(2)) && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) { i++; continue; }
    throw new ActionableError({
      goal: 'Run the public-additions backfill CLI', problem: `Unknown or malformed argument "${tok.slice(0, 40)}" for mode ${argv[2]}`, location: 'communityPublicAdditionsCliArgs',
      nextSteps: [`Allowed: ${[...values.map(v => `--${v} <value>`), ...bools.map(b => `--${b}`)].join(', ')}`],
    });
  }
}
