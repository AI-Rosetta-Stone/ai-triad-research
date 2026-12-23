// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 6 (PA condition 3, p/493#54): characterization pins for the calibration log's camp insularity, written on the ORIGINAL code (the built-in AI camps).

import { describe, it, expect } from 'vitest';
import { extractCalibrationData } from '../calibrationLogger.js';
import type { DebateSession } from '../types.js';

type Turn = [speaker: string, type: string, refs?: string[]];
const session = (turns: Turn[], over: Record<string, unknown> = {}) => ({
  id: 'd1', created_at: '2026-01-01T00:00:00Z', topic: { original: 't', refined: null, final: 't' }, active_povers: [], ...over,
  transcript: turns.map(([speaker, type, refs], i) => ({ id: `e${i}`, speaker, type, content: 'x', timestamp: '', ...(refs ? { taxonomy_refs: refs.map(node_id => ({ node_id, relevance: 'r' })) } : {}) })),
}) as unknown as DebateSession;
const rates = (s: DebateSession) => { const d = extractCalibrationData(s, 'local'); return [d.camp_insularity_rate, d.camp_insularity_max]; };

const OWN = ['acc-beliefs-001', 'acc-beliefs-002', 'acc-desires-001'];

describe('camp insularity in the calibration record (t/2778 slice 6)', () => {
  it('the mean and the max of the debaters\' own-camp citation rates, over openings and statements', () => {
    expect(rates(session([
      ['accelerationist', 'opening', OWN], ['accelerationist', 'statement', ['saf-beliefs-001', 'sit-001', 'pol-001']],   // 3 of 4
      ['safetyist', 'statement', ['saf-beliefs-001', 'skp-beliefs-001', 'acc-beliefs-001', 'acc-beliefs-002']],   // 1 of 4
      ['safetyist', 'concluding', ['saf-beliefs-002', 'saf-beliefs-003']],   // not counted
    ]))).toEqual([0.5, 0.75]);
  });

  it('system, moderator and user turns, and a debater with no camp node cited, do not count', () => {
    for (const speaker of ['system', 'moderator', 'user']) {
      expect(rates(session([['accelerationist', 'opening', OWN], [speaker, 'statement', OWN]]))).toEqual([1, 1]);
    }
    expect(rates(session([['accelerationist', 'opening', OWN], ['skeptic', 'statement', ['sit-001']], ['safetyist', 'statement', []], ['safetyist', 'statement']]))).toEqual([1, 1]);
  });

  it('null with nothing to count', () => {
    expect(rates(session([]))).toEqual([null, null]);
    expect(rates(session([['skeptic', 'statement', ['sit-001']]]))).toEqual([null, null]);
  });
});
