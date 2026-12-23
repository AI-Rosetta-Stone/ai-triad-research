// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2778 slice 6 (PA condition 3, p/493#54): characterization pins for the calibration log's camp insularity, written on the ORIGINAL code (the built-in AI camps).
// After: another topic's debate is counted by its own camps, and a WARN is logged when they are not in reach.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { BUILTIN_AI_CONTEXT, createTopicContext, parseTopicManifest } from '../../topic/browser.js';
import * as recorder from '../../flight-recorder/index.js';
import type { CampSlice } from '../campSlice.js';
import { extractCalibrationData } from '../calibrationLogger.js';
import type { DebateSession } from '../types.js';

const packDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'topic', '__fixtures__', 'two-pack', 'pack-b');
const orchard = createTopicContext(parseTopicManifest(JSON.parse(readFileSync(path.join(packDir, 'topic.json'), 'utf8')), 'pack-b'), { packRoot: 'pack-b' });

type Turn = [speaker: string, type: string, refs?: string[]];
const session = (turns: Turn[], over: Record<string, unknown> = {}) => ({
  id: 'd1', created_at: '2026-01-01T00:00:00Z', topic: { original: 't', refined: null, final: 't' }, active_povers: [], ...over,
  transcript: turns.map(([speaker, type, refs], i) => ({ id: `e${i}`, speaker, type, content: 'x', timestamp: '', ...(refs ? { taxonomy_refs: refs.map(node_id => ({ node_id, relevance: 'r' })) } : {}) })),
}) as unknown as DebateSession;
const rates = (s: DebateSession, camps?: CampSlice) => { const d = extractCalibrationData(s, 'local', camps ? { camps } : {}); return [d.camp_insularity_rate, d.camp_insularity_max]; };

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

describe('camp insularity by the session\'s topic (t/2778 slice 6)', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const warnings = () => {
    const record = vi.fn();
    vi.spyOn(recorder, 'getGlobalRecorder').mockReturnValue({ record } as unknown as ReturnType<typeof recorder.getGlobalRecorder>);
    return () => record.mock.calls.map(([e]) => e).filter(e => /camp insularity/.test(e.message));
  };
  const turns: Turn[] = [['grower', 'opening', ['grw-beliefs-001', 'grw-beliefs-002', 'grw-desires-001', 'brk-beliefs-001']], ['broker', 'statement', ['brk-beliefs-001', 'crt-beliefs-001', 'grw-beliefs-001', 'grw-beliefs-002']]];

  it('another topic\'s debate is counted by its own camps, with no warning', () => {
    const warned = warnings();
    expect(rates(session(turns, { topic_id: orchard.id }), orchard)).toEqual([0.5, 0.75]);
    expect(warned()).toEqual([]);
  });

  it('an AI debate, with or without a recorded topic, is counted by the AI camps whatever the caller holds, with no warning', () => {
    const warned = warnings();
    for (const over of [{}, { topic_id: BUILTIN_AI_CONTEXT.id }]) {
      for (const camps of [undefined, BUILTIN_AI_CONTEXT, orchard]) expect(rates(session([['accelerationist', 'opening', OWN]], over), camps)).toEqual([1, 1]);
    }
    expect(warned()).toEqual([]);
  });

  it.each([[undefined, 'no topic'], [BUILTIN_AI_CONTEXT, `topic "${BUILTIN_AI_CONTEXT.id}"`]])('with its camps out of reach: null, and one WARN naming the session and both topics', (camps, held) => {
    const warned = warnings();
    expect(rates(session([...turns, ['accelerationist', 'opening', OWN]], { topic_id: orchard.id }), camps)).toEqual([null, null]);
    expect(warned()).toEqual([{
      type: 'system.error', component: 'calibration', level: 'warn',
      message: `calibration: session d1 was run under topic "${orchard.id}" but the caller holds ${held}; its camp insularity is not measured`,
      data: { sessionId: 'd1', sessionTopicId: orchard.id, callerTopicId: camps?.id },
    }]);
  });
});
