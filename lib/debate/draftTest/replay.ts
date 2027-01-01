// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Prints, from a saved debated part, what the summary and the second reader would be sent. No call is made (t/3940).
//   npx tsx lib/debate/draftTest/replay.ts --session session.json --part P1 --out <dir> [--summary-reply reply.txt]
// Without --summary-reply it writes summary.prompt.txt. With it, the reply goes through the shipped checks: list.json
// is what would be saved and check.prompt.txt what the second reader would be sent.

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import type { TranscriptEntry } from '../types/session.js';
import { checkPart } from './check.js';
import { summarizePart } from './summary.js';
import type { DraftPart, DraftTest } from './types.js';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : process.argv[i + 1];
}

function need(name: string): string {
  const value = arg(name);
  if (value) return value;
  throw new ActionableError({
    goal: 'Print the prompts for a saved part', problem: `--${name} is missing.`, location: 'lib/debate/draftTest/replay.ts',
    nextSteps: ['Give --session, --part and --out.'],
  });
}

/** The part as it was before it had a list. */
function unlisted(part: DraftPart): DraftPart {
  const bare = { ...part };
  delete bare.problems;
  delete bare.checked_by;
  delete bare.earlier;
  delete bare.unlisted_opposition;
  return bare;
}

async function main(): Promise<void> {
  const [file, partId, out] = [need('session'), need('part'), need('out')];
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { draft_test: DraftTest; transcript: TranscriptEntry[] };
  const replyFile = arg('summary-reply');
  const reply = replyFile ? fs.readFileSync(replyFile, 'utf8') : undefined;
  const test: DraftTest = { ...saved.draft_test, ai_companies: { run: 'claude' }, parts: saved.draft_test.parts.map(p => (p.id === partId ? unlisted(p) : p)) };
  fs.mkdirSync(out, { recursive: true });
  const write = (name: string, text: string): void => fs.writeFileSync(path.join(out, name), text);

  // The stand-in answers below are refused on purpose; only warnings about the list itself are worth showing.
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { if (reply !== undefined && !/attempt \d/.test(String(a[0]))) warn(...a); };
  const stop = new AbortController();
  let asked = false;
  const listed = await summarizePart(test, partId, saved.transcript, {
    signal: stop.signal,
    save: async () => {},
    ask: async prompt => {
      asked = true;
      write('summary.prompt.txt', prompt);
      if (reply === undefined) stop.abort();
      return reply ?? '';
    },
  });
  const problems = listed.parts.find(p => p.id === partId)!.problems;
  if (!asked) console.log(`${partId}: nobody opposed the part, so no summary is asked for`);
  if (reply === undefined) return;
  if (!problems) { console.log(`${partId}: the reply gives no list that would be saved`); return; }
  write('list.json', JSON.stringify(problems, null, 2));
  await checkPart(listed, partId, saved.transcript, {
    signal: stop.signal, model: 'printed-only', backend: 'claude', sameFamily: true, save: async () => {},
    ask: async prompt => { write('check.prompt.txt', prompt); stop.abort(); return '[]'; },
  });
  console.log(`${partId}: ${problems.length} problems, ${problems.flatMap(p => p.fixes).filter(f => f.revised).length} revised wordings`);
}

await main();
