// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342 (Quality's test-gap on #7795, and Comp-Linguist's finding on the confirmation debate): the lead-in must reach the draft prompt, and must
// survive the readability edit pass that runs after the draft. Before this file nothing asserted either: the block builder and its context were tested
// apart, and the edit pass rewrote every opening.
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { describe, it, expect, vi } from 'vitest';
import { draftStagePrompt } from '../prompts.js';
import type { StagePromptInput } from '../prompts.js';
import { POVER_INFO } from '../types.js';
import { readabilityEditPassPrompt, LEAD_IN_EDIT_RULE } from '../prompts/editPass.js';
import { runReadabilityEditPass } from './readabilityEditPass.js';
import { keepLeadInThroughEdit } from './leadInEdit.js';
import type { LeadInNodes } from '../prompts/leadIn.js';

const LEAD_IN_HEADING = '=== LEAD-IN: HOW YOU USE EARLIER POINTS ===';
const NODES: LeadInNodes = { 'AN-1': { speaker: 'skeptic', camp: 'Skeptic', text: 'Independent audits catch planted flaws far more often than self-certification does.', order: 0 } };
const PLAN = JSON.stringify({ planned_moves: [{ move: 'INTEGRATE', target: 'AN-1', detail: 'accept the audit data' }] });
const stage = (overrides: Partial<StagePromptInput> = {}): StagePromptInput => ({
  label: 'Safetyist', pov: 'safetyist', soul: POVER_INFO['safetyist'], camps: BUILTIN_AI_CONTEXT, personality: 'careful', topic: 'Audits?', taxonomyContext: '', recentTranscript: '',
  focusPoint: 'audits', addressing: 'general', ...overrides,
}) as StagePromptInput;

describe('the draft prompt carries the lead-in block (t/2342)', () => {
  it('contains the block, naming the point in words, when leadInNodes is set and the plan targets one of them', () => {
    const p = draftStagePrompt(stage({ leadInNodes: NODES }), '{}', PLAN);
    expect(p).toContain(LEAD_IN_HEADING);
    expect(p).toContain("Adopting the Skeptic's point that");
    expect(p).toContain('Independent audits catch planted flaws');
    expect(p).not.toContain('AN-1" '); // the id is never shown as text for the debater to copy
  });
  it('contains no block without leadInNodes, or when the plan targets none of them', () => {
    expect(draftStagePrompt(stage(), '{}', PLAN)).not.toContain(LEAD_IN_HEADING);
    expect(draftStagePrompt(stage({ leadInNodes: NODES }), '{}', JSON.stringify({ planned_moves: [{ move: 'INTEGRATE', target: 'AN-99', detail: 'x' }] }))).not.toContain(LEAD_IN_HEADING);
  });
});

describe('the readability edit pass keeps the lead-in (t/2342, CL confirmation debate)', () => {
  it('its prompt is unchanged unless told to keep the lead-in, and then gains exactly the one rule', () => {
    const base = readabilityEditPassPrompt('A draft.', 'general_public', 'problems');
    expect(readabilityEditPassPrompt('A draft.', 'general_public', 'problems', false)).toBe(base);
    expect(readabilityEditPassPrompt('A draft.', 'general_public', 'problems', undefined)).toBe(base);
    const on = readabilityEditPassPrompt('A draft.', 'general_public', 'problems', true);
    expect(on).toContain(LEAD_IN_EDIT_RULE);
    expect(on.replace(`\n${LEAD_IN_EDIT_RULE}`, '')).toBe(base);
    expect(base).not.toContain(LEAD_IN_EDIT_RULE);
  });

  it('the pass sends that rule to the model only when asked, and a statement that needs no edit makes no call', async () => {
    const hard = "Adopting the Skeptic's point that institutional intermediaries systematically extract disproportionate remuneration, " + 'the consequential reconfiguration of distributional arrangements necessitates comprehensive legislative reconsideration of contractual remuneration frameworks. '.repeat(3);
    const prompts: string[] = [];
    const generate = vi.fn(async (prompt: string) => { prompts.push(prompt); return JSON.stringify({ statement: hard, changed: false, edit_notes: 'none' }); });
    await runReadabilityEditPass(hard, 'general_public', generate, 'm', 'Safetyist', true);
    await runReadabilityEditPass(hard, 'general_public', generate, 'm', 'Safetyist');
    expect(prompts.length).toBeGreaterThanOrEqual(2);
    expect(prompts[0]).toContain(LEAD_IN_EDIT_RULE);
    expect(prompts[prompts.length - 1]).not.toContain(LEAD_IN_EDIT_RULE);
    const calls = generate.mock.calls.length;
    await runReadabilityEditPass('Short plain words here.', 'general_public', generate, 'm', 'Safetyist', true);
    expect(generate.mock.calls.length).toBe(calls);
  });

  it('the turn asks for it exactly when it was drafted with lead-in nodes', () => {
    expect(keepLeadInThroughEdit({ leadInNodes: NODES })).toBe(true);
    expect(keepLeadInThroughEdit({})).toBe(false);
  });
});
