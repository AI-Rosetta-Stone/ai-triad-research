// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { runNeutralEvaluation } from './neutralEvaluator.js';
import type { AIAdapter } from './aiAdapter.js';
import { setGlobalRecorder, type FlightRecorder } from '../flight-recorder/index.js';

/** The judge answers with each reply in turn, then repeats the last. */
const evaluate = (...replies: string[]) => runNeutralEvaluation('final', {
  adapter: { generateText: async () => (replies.length > 1 ? replies.shift()! : replies[0]) } as AIAdapter,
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

  it('keeps the first reply when the empty-cruxes retry has cruxes but no claim list', async () => {
    const record = vi.fn();
    setGlobalRecorder({ record, intern: () => 0 } as unknown as FlightRecorder);
    const evaluation = await evaluate('{"cruxes": [], "claims": []}', '{"cruxes": [{"description": "d"}]}');
    expect(evaluation.cruxes).toEqual([]);
    expect(evaluation.claims).toEqual([]);
    expect(evaluation.evaluation_invalid).toBeUndefined();
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'Neutral evaluation (final) empty-cruxes retry had cruxes but no claims list — keeping the first reply' }));
    expect(record).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('also returned 0 cruxes') }));
  });

  it('takes a retry that has both lists', async () => {
    const evaluation = await evaluate('{"cruxes": [], "claims": []}', '{"cruxes": [{"description": "d"}], "claims": []}');
    expect(evaluation.cruxes).toHaveLength(1);
  });

  it('keeps an earlier reason for the invalid mark', async () => {
    // A trailing comma fails the strict parse and is salvaged; the crux list is missing.
    const evaluation = await evaluate('{"claims": [],}');
    expect(evaluation).toMatchObject({ evaluation_invalid: true, invalid_reason: 'parse_salvaged', cruxes: [] });
  });

  it('records which list was missing', async () => {
    const record = vi.fn();
    setGlobalRecorder({ record, intern: () => 0 } as unknown as FlightRecorder);
    await evaluate('{"cruxes": []}');
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'Neutral evaluation (final) reply had no claims list — marked evaluation_invalid' }));
  });

  it('leaves a reply with both lists valid', async () => {
    const evaluation = await evaluate('{"cruxes": [], "claims": []}');
    expect(evaluation.evaluation_invalid).toBeUndefined();
  });
});
