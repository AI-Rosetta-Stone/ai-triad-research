// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3894: the command runs each part from a fresh draft, so its prompts never carried the app's EARLIER PARTS block.
// This puts the lists saved by earlier runs back on the draft; `runPart` then writes the block with its own code.

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../errors.js';
import type { DraftPart, DraftTest } from './types.js';

/** A part with its list of problems, as a run saved it. */
export type ListedPart = Pick<DraftPart, 'text' | 'title' | 'problems'>;

function refuse(problem: string): never {
  throw new ActionableError({
    goal: 'Fill EARLIER PARTS from saved runs', problem, location: 'lib/debate/draftTest/earlier.ts',
    nextSteps: ['--earlier <dir>[,<dir>]: the --out folders of earlier runs of other parts of this draft.'],
  });
}

/** Every part with a list in the session.json of each run folder under `dirs`, in folder-name order. */
export function readSavedLists(dirs: readonly string[]): ListedPart[] {
  return dirs.flatMap(dir => {
    if (!fs.existsSync(dir)) refuse(`There is no folder ${dir}.`);
    return fs.readdirSync(dir).sort().flatMap(run => {
      const file = path.join(dir, run, 'session.json');
      if (!fs.existsSync(file)) return [];
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { draft_test?: DraftTest };
      return (saved.draft_test?.parts ?? []).filter(p => (p.problems?.length ?? 0) > 0);
    });
  });
}

/**
 * The draft as the app would hold it when it reaches `partId`: every part with a saved list comes before it on the
 * agenda, in the draft's order. Parts are matched by their exact text; the first list found for a part is used.
 * `title` gives the heading the app would show for a part.
 */
export function withEarlierLists(
  test: DraftTest, partId: string, saved: readonly ListedPart[], title: (part: DraftPart) => string,
): { test: DraftTest; used: string[] } {
  const listFor = (p: DraftPart) => (p.id === partId ? undefined : saved.find(s => s.text === p.text)?.problems);
  const used = test.parts.filter(p => listFor(p)).map(p => p.id);
  // Never a silent run without the block: the folders were given so that it would be there.
  if (used.length === 0) refuse(`No saved list is for another part of the draft ${partId} is in.`);
  const parts = test.parts.map(p => (used.includes(p.id) ? { ...p, title: title(p), problems: listFor(p) } : p));
  const rest = test.agenda.filter(id => id !== partId && !used.includes(id));
  return { test: { ...test, parts, agenda: [...used, partId, ...rest] }, used };
}
