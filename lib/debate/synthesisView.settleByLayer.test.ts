// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1758 (t/1757 item 4): bottomLine.settleByLayer groups the disputes by BDI layer, each group with a resolution phrase.

import { describe, it, expect } from 'vitest';
import { buildSynthesisView, settleSentence, settleSentenceParts, type SettleByLayerRow } from './synthesisView.js';

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';   // t/2778: the synthesis view takes the topic's camps (condition 1)
const CAMPS = ['accelerationist', 'safetyist', 'skeptic'];
const dis = (point: string, extra: Record<string, unknown> = {}) => ({ point, positions: [{ pover: 'safetyist', stance: 'yes' }], ...extra });
const view = (disagreements: unknown[]) => buildSynthesisView({ camps: BUILTIN_AI_CONTEXT, debaters: CAMPS, synthesis: { areas_of_disagreement: disagreements } });
const rows = (disagreements: unknown[]) => view(disagreements).bottomLine.settleByLayer.map(r => [r.layer, r.resolution, r.ids]);

describe('bottomLine.settleByLayer', () => {
  it('groups one dispute per layer and gives each group its resolution phrase, in the order beliefs, desires, intentions, definitions', () => {
    expect(rows([
      dis('d-def', { type: 'DEFINITIONAL' }),
      dis('i', { bdi_layer: 'intention' }),
      dis('d', { bdi_layer: 'desire' }),
      dis('b', { bdi_layer: 'belief' }),
    ])).toEqual([
      ['beliefs', 'new evidence', ['D4']],
      ['desires', 'a judgment call or a trade-off', ['D3']],
      ['intentions', "a comparison of the plans' costs and risks", ['D2']],
      ['definitions', 'clearer terms', ['D1']],
    ]);
  });

  it('falls back to the type when there is no layer: empirical to beliefs, values to desires, definitional to definitions', () => {
    expect(rows([dis('a', { type: 'EMPIRICAL' }), dis('b', { type: 'VALUES' }), dis('c', { type: 'DEFINITIONAL' })])).toEqual([
      ['beliefs', 'new evidence', ['D1']],
      ['desires', 'a judgment call or a trade-off', ['D2']],
      ['definitions', 'clearer terms', ['D3']],
    ]);
  });

  it('the layer wins over the type: a values dispute about a belief settles under beliefs', () => {
    expect(rows([dis('a', { type: 'VALUES', bdi_layer: 'belief' })])).toEqual([['beliefs', 'new evidence', ['D1']]]);
  });

  it('an unknown layer is ignored and the type decides; an unknown layer with an unknown type is left out', () => {
    expect(rows([dis('a', { type: 'VALUES', bdi_layer: 'wish' })])).toEqual([['desires', 'a judgment call or a trade-off', ['D1']]]);
    expect(rows([dis('a', { type: 'OTHER', bdi_layer: 'wish' })])).toEqual([]);
  });

  it('a dispute with neither a layer nor a type is left out, and the ids of the others keep their D numbers', () => {
    expect(rows([dis('x'), dis('b', { bdi_layer: 'belief' })])).toEqual([['beliefs', 'new evidence', ['D2']]]);
  });

  it('puts several disputes of one group in dispute order, mixing layer and type routes', () => {
    expect(rows([
      dis('1', { bdi_layer: 'belief' }),
      dis('2', { type: 'VALUES' }),
      dis('3', { type: 'EMPIRICAL' }),
      dis('4', { bdi_layer: 'desire' }),
      dis('5', { bdi_layer: 'belief', type: 'DEFINITIONAL' }),
    ])).toEqual([
      ['beliefs', 'new evidence', ['D1', 'D3', 'D5']],
      ['desires', 'a judgment call or a trade-off', ['D2', 'D4']],
    ]);
  });

  it('is empty without disputes, and leaves settle unchanged', () => {
    expect(view([]).bottomLine.settleByLayer).toEqual([]);
    const v = view([dis('a', { type: 'EMPIRICAL', bdi_layer: 'desire' }), dis('b', { type: 'DEFINITIONAL' })]);
    expect(v.bottomLine.settle.map(r => [r.type, r.action, r.ids])).toEqual([['Definitional', 'Clearer terms', ['D2']], ['Empirical', 'New evidence', ['D1']]]);
  });

  it('is case-insensitive about the layer, as the about line is', () => {
    expect(rows([dis('a', { bdi_layer: 'Intention' })])).toEqual([['intentions', "a comparison of the plans' costs and risks", ['D1']]]);
  });
});

describe('settleSentenceParts and settleSentence (t/1768): the card and the export say the same thing', () => {
  const row = (ids: string[], layer: SettleByLayerRow['layer'] = 'beliefs', resolution = 'new evidence'): SettleByLayerRow => ({ layer, resolution, ids });

  it('one id is "is a dispute", several are "are disputes"', () => {
    expect(settleSentenceParts(row(['D1'])).verb).toBe('is a dispute');
    expect(settleSentenceParts(row(['D2', 'D3'])).verb).toBe('are disputes');
    expect(settleSentenceParts(row(['D1', 'D2', 'D3'])).verb).toBe('are disputes');
  });
  it('carries the ids in order, the layer and the resolution, and does not share the input array', () => {
    const r = row(['D2', 'D3'], 'desires', 'a judgment call or a trade-off');
    const p = settleSentenceParts(r);
    expect(p).toEqual({ ids: ['D2', 'D3'], verb: 'are disputes', layer: 'desires', resolution: 'a judgment call or a trade-off' });
    p.ids.push('D9');
    expect(r.ids).toEqual(['D2', 'D3']);
  });
  it('writes the sentence the PI asked for, with the layer word wrapped by the caller', () => {
    expect(settleSentence(row(['D2', 'D3']), w => `**${w}**`)).toBe('(D2, D3) are disputes about **beliefs** which can be resolved via new evidence');
    expect(settleSentence(row(['D1'], 'desires', 'a judgment call or a trade-off'), w => `**${w}**`)).toBe('(D1) is a dispute about **desires** which can be resolved via a judgment call or a trade-off');
    expect(settleSentence(row(['D4'], 'intentions', "a comparison of the plans' costs and risks"))).toBe("(D4) is a dispute about intentions which can be resolved via a comparison of the plans' costs and risks");
    expect(settleSentence(row(['D5'], 'definitions', 'clearer terms'))).toBe('(D5) is a dispute about definitions which can be resolved via clearer terms');
  });
  it('names every id of a long row in order, separated by a comma and a space', () => {
    expect(settleSentence(row(['D1', 'D2', 'D3']))).toBe('(D1, D2, D3) are disputes about beliefs which can be resolved via new evidence');
    expect(settleSentence(row(['D1', 'D2', 'D3', 'D4', 'D5'], 'desires', 'a judgment call or a trade-off'))).toBe('(D1, D2, D3, D4, D5) are disputes about desires which can be resolved via a judgment call or a trade-off');
  });
  it('is built from the same rows buildSynthesisView returns', () => {
    const v = view([dis('a', { bdi_layer: 'belief' }), dis('b', { bdi_layer: 'belief' }), dis('c', { bdi_layer: 'desire' })]);
    expect(v.bottomLine.settleByLayer.map(r => settleSentence(r))).toEqual([
      '(D1, D2) are disputes about beliefs which can be resolved via new evidence',
      '(D3) is a dispute about desires which can be resolved via a judgment call or a trade-off',
    ]);
  });
});
