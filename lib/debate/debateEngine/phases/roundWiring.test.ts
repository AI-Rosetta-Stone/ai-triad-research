// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2577 (t/2575): the two lib callers of runTurnPipeline put the real round on TurnPipelineInput.round, so the draft-quality check prompts show it.
// A source pin, like the renderer's: the pipeline inputs are built inline and run only inside a full engine round.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const inputBlock = (file: string, start: RegExp): string => {
  const text = fs.readFileSync(path.join(HERE, file), 'utf8');
  const at = text.search(start);
  expect(at).toBeGreaterThan(-1);
  return text.slice(at, at + 2600);
};

describe('the lib callers pass the round to the pipeline (t/2577)', () => {
  it('the cross-respond turn input carries `round`, next to `phase`', () => {
    expect(inputBlock('crossRespondInput.ts', /const pipelineInput: TurnPipelineInput = \{/)).toMatch(/\n\s+phase,\n\s+round,/);
  });
  it('the extra (diversity / difference-check) round input carries `round`, next to `phase`', () => {
    expect(inputBlock('diversityInjection.ts', /const pipelineInput: TurnPipelineInput = \{/)).toMatch(/\n\s+phase,\n\s+round,/);
  });
});
