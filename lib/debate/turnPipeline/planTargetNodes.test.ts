// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2331: the plan asks for target_nodes only when the option is set; an id dropped from the plan is reported at WARN.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { planStageEnvelope } from '../envelopes.js';
import { warnDroppedTargetNodes, sanitizePlanTargetNodes } from './planTargetNodes.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../../flight-recorder/index.js';
import { evidenceConfigFields } from '../debateEngine/phases/crossRespond.js';
import { stageInput, opponentSoulsOf } from '../promptParity/scenario.js';

const planText = (planTargetNodes?: boolean): string => {
  const env = planStageEnvelope(stageInput('safetyist', { opponentSouls: opponentSoulsOf('safetyist'), ...(planTargetNodes ? { planTargetNodes } : {}) }), '{}');
  return JSON.stringify(env);
};

describe('planStageEnvelope target_nodes (t/2331)', () => {
  it('does not mention target_nodes by default', () => {
    expect(planText()).not.toContain('target_nodes');
  });

  it('asks for target_nodes, copied exactly from the brief, when the option is on', () => {
    const text = planText(true);
    expect(text).toContain('\\"target_nodes\\"');
    expect(text).toContain('Copy node IDs exactly as they appear in the situation brief');
  });
});

describe('warnDroppedTargetNodes', () => {
  afterEach(() => { clearGlobalRecorder(); vi.restoreAllMocks(); });

  it('records a WARN naming each dropped id', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    warnDroppedTargetNodes('Sentinel', 'd1', ['acc-beliefs-999', 'made-up']);
    expect(record).toHaveBeenCalledTimes(1);
    const event = record.mock.calls[0][0];
    expect(event.level).toBe('warn');
    expect(event.message).toContain('acc-beliefs-999');
    expect(event.message).toContain('made-up');
    expect(event.data.removed).toEqual(['acc-beliefs-999', 'made-up']);
  });

  it('does nothing when nothing was dropped', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    warnDroppedTargetNodes('Sentinel', 'd1', []);
    expect(record).not.toHaveBeenCalled();
  });
});

describe('evidenceConfigFields carries planTargetNodes (so the saved debate records the option)', () => {
  it('only when set', () => {
    expect(evidenceConfigFields({})).toEqual({});
    expect(evidenceConfigFields({ planTargetNodes: true })).toEqual({ planTargetNodes: true });
  });
});

describe('sanitizePlanTargetNodes (fail closed, Comp-Linguist p/183#269)', () => {
  afterEach(() => { clearGlobalRecorder(); vi.restoreAllMocks(); });

  it('with no known ids drops every target and WARNs', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const plan = { target_nodes: ['acc-beliefs-001', 'made-up'] };
    expect(sanitizePlanTargetNodes(plan, new Set(), 'Sentinel', 'd1')).toBe(true);
    expect(plan.target_nodes).toEqual([]);
    expect(record.mock.calls[0][0].data.removed).toEqual(['acc-beliefs-001', 'made-up']);
  });

  it('with known ids keeps the known, drops the unknown at WARN, and says the plan changed', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const plan = { target_nodes: ['acc-beliefs-001', 'zzz-nope-999'] };
    expect(sanitizePlanTargetNodes(plan, new Set(['acc-beliefs-001']), 'Sentinel', 'd1')).toBe(true);
    expect(plan.target_nodes).toEqual(['acc-beliefs-001']);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it('changes nothing and stays silent when every id is known, or there are none', () => {
    const record = vi.fn();
    setGlobalRecorder({ record } as never);
    const plan = { target_nodes: ['acc-beliefs-001'] };
    expect(sanitizePlanTargetNodes(plan, new Set(['acc-beliefs-001']), 'Sentinel', 'd1')).toBe(false);
    expect(sanitizePlanTargetNodes({ target_nodes: [] }, new Set(), 'Sentinel', 'd1')).toBe(false);
    expect(sanitizePlanTargetNodes({}, new Set(), 'Sentinel', 'd1')).toBe(false);
    expect(record).not.toHaveBeenCalled();
  });
});
