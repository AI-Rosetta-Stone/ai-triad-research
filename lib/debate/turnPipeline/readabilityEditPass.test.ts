// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { runReadabilityEditPass } from './readabilityEditPass.js';

const HARD = 'Institutional accountability considerations necessitate comprehensive regulatory implementation, '
  + 'notwithstanding organizational characterizations regarding technological personhood determinations.';
const EASY = 'Firms must answer for harm. A named person should stay in charge. That keeps the duty clear.';

/** The note exactly as the editor was given it, copied out of its prompt. */
const noteIn = (prompt: string): string => prompt.slice(prompt.indexOf('MEASURED PROBLEMS:'), prompt.indexOf('\n\nRULES:'));
const reply = (statement: string): string => JSON.stringify({ statement, changed: true, edit_notes: 'x' });
const run = (edit: (prompt: string) => string) =>
  runReadabilityEditPass(HARD, 'policymakers', async (prompt: string) => reply(edit(prompt)), 'm', 'Skeptic');

describe('runReadabilityEditPass: the editor copies its own note into the answer (t/3608)', () => {
  it('does not count the copied note as an improvement: the draft is kept as it was', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await run(prompt => `${HARD} ${noteIn(prompt)}`);
    expect(result.statement).toBe(HARD);
    expect(result.editing_meta.edited).toBe(false);
  });

  it('keeps a real edit and takes the note off it', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await run(prompt => `${EASY} ${EASY} ${noteIn(prompt)}`);
    expect(result.statement).toBe(`${EASY} ${EASY}`);
    expect(result.editing_meta.edited).toBe(true);
  });
});
