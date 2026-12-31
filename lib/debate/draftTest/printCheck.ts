// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Prints the second reader's prompt for a saved part, as this code builds it now, and sends nothing (t/3867).
//   npx tsx lib/debate/draftTest/printCheck.ts --from <a run's part folder> --out <dir>
// The list is rebuilt from the folder's saved summary replies, so it is the one the reader was first asked about.

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import type { TranscriptEntry } from '../types/session.js';
import { checkPart } from './check.js';
import { summarizePart } from './summary.js';
import type { DraftTest } from './types.js';

function folder(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const value = i < 0 ? undefined : process.argv[i + 1];
  if (value) return value;
  throw new ActionableError({ goal: 'Print the second reader\'s prompt', problem: `No --${name} folder was given.`, location: 'lib/debate/draftTest/printCheck.ts', nextSteps: ['--from <part folder> --out <dir>'] });
}

async function main(): Promise<void> {
  const from = folder('from');
  const dir = path.join(folder('out'), path.basename(from));
  const saved = JSON.parse(fs.readFileSync(path.join(from, 'session.json'), 'utf8')) as { draft_test: DraftTest; transcript: TranscriptEntry[] };
  const part = saved.draft_test.parts.find(p => p.entry_ids.length > 0 && p.problems);
  if (!part) throw new ActionableError({ goal: 'Print the second reader\'s prompt', problem: `No summarised part in ${from}.`, location: 'lib/debate/draftTest/printCheck.ts', nextSteps: ['Give the folder of a part that was debated and summarised.'] });
  const { problems: _listed, checked_by: _checked, ...debated } = part;
  const test = { ...saved.draft_test, parts: saved.draft_test.parts.map(p => (p.id === part.id ? debated : p)) };
  const nothing = async (): Promise<void> => {};

  let reply = 0;
  const rebuilt = await summarizePart(test, part.id, saved.transcript, {
    save: nothing,
    ask: async () => fs.readFileSync(path.join(from, `summary-${++reply}.reply.txt`), 'utf8'),
  });
  if (!rebuilt.parts.find(p => p.id === part.id)!.problems) return console.log(`${path.basename(from)}: the saved summary replies give no list`);

  let prompt: string | undefined;
  const run = rebuilt.ai_companies?.run ?? 'gemini';
  // No verdict comes back, so the check asks twice with one prompt and changes nothing.
  await checkPart(rebuilt, part.id, saved.transcript, {
    save: nothing, model: 'print', backend: run, sameFamily: true,
    ask: async asked => { prompt = asked; return '[]'; },
  });
  if (prompt === undefined) return console.log(`${path.basename(from)}: nothing to check`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'check-1.prompt.txt'), prompt);
  console.log(`${path.basename(from)}: ${prompt.length} characters in ${dir}`);
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exitCode = 1; });
