// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { runNeutralEvaluation } from './neutralEvaluator.js';
import type { AIAdapter } from './aiAdapter.js';

const evaluate = (reply: string) => runNeutralEvaluation('final', {
  adapter: { generateText: async () => reply } as AIAdapter,
  topic: 'A topic', transcript: [], activePovers: ['accelerationist', 'safetyist', 'skeptic'], model: 'a-model',
});

describe('a judge reply that parses but leaves out a list (t/3901)', () => {
  it.each(['{}', 'null', '[]', '{"claims": []}', '{"cruxes": []}', '{"cruxes": "none", "claims": []}'])(
    'gives empty lists and marks the evaluation invalid: %s', async reply => {
      const evaluation = await evaluate(reply);
      expect(evaluation.cruxes).toEqual([]);
      expect(evaluation.claims).toEqual([]);
      expect(evaluation).toMatchObject({ checkpoint: 'final', evaluation_invalid: true, invalid_reason: 'missing_lists' });
    });

  it('leaves a reply with both lists valid', async () => {
    const evaluation = await evaluate('{"cruxes": [], "claims": []}');
    expect(evaluation.evaluation_invalid).toBeUndefined();
  });
});
