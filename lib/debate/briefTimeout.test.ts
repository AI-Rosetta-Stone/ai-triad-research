// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { describe, it, expect, vi } from 'vitest';
import { runOpeningPipeline } from './turnPipeline.js';
import { briefTimeoutForAttempt } from './turnPipeline/opening.js';
import { getGlobalRecorder, setGlobalRecorder, FlightRecorder } from '../flight-recorder/index.js';
import type { OpeningPipelineInput, BriefEventFn } from './turnPipeline.js';
import type { StageGenerateFn } from './turnPipeline/types.js';
import { POVER_INFO } from './types.js';

// ── Minimal fixture ─────────────────────────────────────────

const INPUT: OpeningPipelineInput = {
  label: 'Accelerationist',
  pov: 'acc',
  soul: POVER_INFO['accelerationist'], camps: BUILTIN_AI_CONTEXT,
  personality: 'optimist',
  soul: POVER_INFO.accelerationist, camps: BUILTIN_AI_CONTEXT,
  topic: 'Is AI good?',
  taxonomyContext: '',
  priorStatements: '',
  isFirst: true,
  model: 'test-model',
  briefTimeoutMs: 200,
  briefMaxRetries: 2,
};

// Stage-appropriate minimal JSON responses
const STAGE_RESPONSES: Record<string, string> = {
  brief: JSON.stringify({ claim_sketches: [], situation_assessment: 'ok', prior_context_summary: '' }),
  plan: JSON.stringify({ framing_choices: [], argument_skeleton: [] }),
  draft: JSON.stringify({ statement: 'Test statement.', key_assumptions: [], claim_sketches: [] }),
  cite: JSON.stringify({ taxonomy_refs: [], policy_refs: [] }),
};

function stageKey(label: string): string {
  for (const key of Object.keys(STAGE_RESPONSES)) {
    if (label.includes(key)) return key;
  }
  return 'draft';
}

// ── Tests ───────────────────────────────────────────────────

describe('runOpeningPipeline — brief timeout events', () => {
  it('emits brief.timeout and brief.retrying when first brief call times out, then succeeds on retry', async () => {
    let briefCalls = 0;
    const generate: StageGenerateFn = async (_prompt, _model, _opts, label) => {
      if (label.includes('brief')) {
        briefCalls++;
        if (briefCalls === 1) {
          throw new DOMException('The operation was aborted', 'AbortError');
        }
      }
      return STAGE_RESPONSES[stageKey(label)];
    };

    const events: Array<{ phase: string; data: unknown }> = [];
    const onBriefEvent: BriefEventFn = (phase, data) => events.push({ phase, data });

    await runOpeningPipeline(INPUT, generate, undefined, onBriefEvent);

    const phases = events.map(e => e.phase);
    expect(phases).toContain('brief.timeout');
    expect(phases).toContain('brief.retrying');
    expect(phases).not.toContain('brief.retries_exhausted');

    const timeoutEvent = events.find(e => e.phase === 'brief.timeout')!;
    const data = timeoutEvent.data as { agent: string; attempt: number; maxRetries: number; elapsedMs: number };
    expect(data.agent).toBe('Accelerationist');
    expect(data.attempt).toBe(0);
    expect(data.maxRetries).toBe(2);
    expect(data.elapsedMs).toBeGreaterThanOrEqual(0);
  });

  it('emits brief.retries_exhausted and rethrows when all timeout retries fail', async () => {
    const generate: StageGenerateFn = async (_prompt, _model, _opts, label) => {
      if (label.includes('brief')) {
        throw new DOMException('The operation was aborted', 'AbortError');
      }
      return STAGE_RESPONSES[stageKey(label)];
    };

    const events: Array<{ phase: string; data: unknown }> = [];
    const onBriefEvent: BriefEventFn = (phase, data) => events.push({ phase, data });

    await expect(
      runOpeningPipeline(INPUT, generate, undefined, onBriefEvent),
    ).rejects.toThrow();

    const phases = events.map(e => e.phase);
    // 3 attempts (0, 1, 2) each emit brief.timeout
    expect(events.filter(e => e.phase === 'brief.timeout')).toHaveLength(3);
    // 2 retrying events (after attempt 0 and 1)
    expect(events.filter(e => e.phase === 'brief.retrying')).toHaveLength(2);
    expect(phases).toContain('brief.retries_exhausted');
  });

  it('does not emit brief timeout events on clean brief call', async () => {
    const generate: StageGenerateFn = async (_prompt, _model, _opts, label) =>
      STAGE_RESPONSES[stageKey(label)];

    const events: Array<{ phase: string }> = [];
    const onBriefEvent: BriefEventFn = (phase) => events.push({ phase });

    await runOpeningPipeline(INPUT, generate, undefined, onBriefEvent);

    expect(events).toHaveLength(0);
  });

  it('forwards briefTimeoutMs to the generate call options', async () => {
    const seenTimeouts: (number | undefined)[] = [];
    const generate: StageGenerateFn = async (_prompt, _model, opts, label) => {
      if (label.includes('brief')) seenTimeouts.push(opts.timeoutMs);
      return STAGE_RESPONSES[stageKey(label)];
    };

    await runOpeningPipeline({ ...INPUT, briefTimeoutMs: 5_000 }, generate, undefined, undefined);

    expect(seenTimeouts[0]).toBe(5_000);
  });
});

describe('brief timeout grows on retry and is logged (t/1525)', () => {
  it('briefTimeoutForAttempt grows 1.5x per retry and is capped', () => {
    expect([0, 1, 2, 3].map(n => briefTimeoutForAttempt(120_000, n))).toEqual([120_000, 180_000, 270_000, 405_000]);
    expect(briefTimeoutForAttempt(120_000, 10)).toBe(600_000);
    expect(briefTimeoutForAttempt(900_000, 3)).toBe(900_000); // a base above the cap is never cut
  });

  it('passes the grown timeout to each brief attempt', async () => {
    const seen: number[] = [];
    let n = 0;
    const generate: StageGenerateFn = async (_p, _m, opts, label) => {
      if (label.includes('brief')) {
        seen.push(opts?.timeoutMs as number);
        if (++n < 3) throw new DOMException('The operation was aborted', 'AbortError');
      }
      return STAGE_RESPONSES[stageKey(label)];
    };
    await runOpeningPipeline({ ...INPUT, briefTimeoutMs: 1000, briefMaxRetries: 3 }, generate);
    expect(seen).toEqual([1000, 1500, 2250]);
  });

  it('a brief timeout still retries where there is no Buffer global (renderer)', async () => {
    // A recorder must be set: the log payload (with promptBytes) is only built when one exists.
    const prev = getGlobalRecorder();
    const recorder = new FlightRecorder({ capacity: 100, dumpOnError: false });
    setGlobalRecorder(recorder);
    vi.stubGlobal('Buffer', undefined);
    try {
      const seen: number[] = [];
      let n = 0;
      const generate: StageGenerateFn = async (_p, _m, opts, label) => {
        if (label.includes('brief')) {
          seen.push(opts?.timeoutMs as number);
          if (++n === 1) throw new DOMException('The operation was aborted', 'AbortError');
        }
        return STAGE_RESPONSES[stageKey(label)];
      };
      await runOpeningPipeline({ ...INPUT, briefTimeoutMs: 1000 }, generate);
      expect(seen).toEqual([1000, 1500]);
      expect(JSON.stringify(recorder.snapshot().events)).toMatch(/"promptBytes":[0-9]+/); // the payload was built without Buffer
    } finally {
      vi.unstubAllGlobals();
      if (prev) setGlobalRecorder(prev);
    }
  });

  it('a brief timeout records the budget, prompt size and next timeout', async () => {
    const prev = getGlobalRecorder();
    const recorder = new FlightRecorder({ capacity: 100, dumpOnError: false });
    setGlobalRecorder(recorder);
    try {
      let n = 0;
      const generate: StageGenerateFn = async (_p, _m, _o, label) => {
        if (label.includes('brief') && ++n <= 2) throw new DOMException('The operation was aborted', 'AbortError');
        return STAGE_RESPONSES[stageKey(label)];
      };
      await runOpeningPipeline({ ...INPUT, briefTimeoutMs: 1000, briefMaxRetries: 3 }, generate);
      const logged = recorder.snapshot().events
        .filter(e => String(e.message).includes('Opening brief timed out'))
        .map(e => e.data as { model: string; timeoutMs: number; nextTimeoutMs: number; promptBytes: number });
      expect(logged).toHaveLength(2);
      // Each timeout logs the budget THAT attempt used (not the base), and the next attempt's budget.
      expect(logged.map(l => l.timeoutMs)).toEqual([1000, 1500]);
      expect(logged.map(l => l.nextTimeoutMs)).toEqual([1500, 2250]);
      expect(logged.every(l => l.model === 'test-model')).toBe(true);
      expect(logged.every(l => Number.isInteger(l.promptBytes) && l.promptBytes > 0)).toBe(true);
    } finally {
      if (prev) setGlobalRecorder(prev);
    }
  });
});
