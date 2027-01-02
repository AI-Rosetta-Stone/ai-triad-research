// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Prints the wording call's prompt for saved parts, and sends nothing (t/4030).
//   npx tsx lib/debate/draftTest/printWording.ts --session <session.json> [--list <part.json>] --out <dir>
// The session gives the transcript; --list gives the part's list when it is not the session's own (a joined list).

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import { draftWordingPrompt } from '../prompts/draftTest.js';
import type { TranscriptEntry } from '../types/session.js';
import type { DraftPart, DraftTest } from './types.js';
import { wordingRequest } from './wording.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}

function needed(name: string): string {
  const value = arg(name);
  if (value) return value;
  throw new ActionableError({ goal: 'Print the wording prompt', problem: `No --${name} was given.`, location: 'lib/debate/draftTest/printWording.ts', nextSteps: ['--session <session.json> [--list <part.json>] --out <dir>'] });
}

function main(): void {
  const saved = JSON.parse(fs.readFileSync(needed('session'), 'utf8')) as { draft_test: DraftTest; transcript: TranscriptEntry[] };
  const list = arg('list');
  const parts = list ? [JSON.parse(fs.readFileSync(list, 'utf8')) as DraftPart] : saved.draft_test.parts.filter(p => p.problems);
  const out = needed('out');
  fs.mkdirSync(out, { recursive: true });
  for (const part of parts) {
    const { changes, leftOut } = wordingRequest(part, saved.transcript);
    if (changes.length > 0) fs.writeFileSync(path.join(out, `wording-${part.id}.prompt.txt`), draftWordingPrompt(part.id, part.text, changes));
    fs.writeFileSync(path.join(out, `wording-${part.id}.asked.json`), JSON.stringify({ changes, leftOut }, null, 2));
    console.log(`${part.id}: ${changes.length} changes asked, ${leftOut.length} left out`);
  }
}

try { main(); } catch (err) { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; }
