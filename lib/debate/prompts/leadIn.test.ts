// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342: the lead-in block names points in words, never ids; it is absent when no move qualifies; two at most, dispute first.
import { describe, it, expect } from 'vitest';
import { buildLeadInBlock, leadInLines, LEAD_IN_MAX, type LeadInNodes } from './leadIn.js';
import { leadInFields } from '../debateEngine/leadInContext.js';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';

const NODES: LeadInNodes = {
  'AN-1': { speaker: 'skeptic', camp: 'Skeptic', text: 'Independent audits catch planted flaws far more often than self-certification does in practice.', order: 0 },
  'AN-2': { speaker: 'safetyist', camp: 'Safetyist', text: 'A stopped clock keeps review honest.', order: 1 },
  'AN-3': { speaker: 'accelerationist', camp: 'Accelerationist', text: 'Cooling-off periods slow hiring.', order: 2 },
  'AN-4': { speaker: 'skeptic', camp: 'Skeptic', text: 'Insurers price risk better than regulators.', order: 3 },
};
const plan = (...moves: [string, string][]) => JSON.stringify({ planned_moves: moves.map(([move, target]) => ({ move, target, detail: 'x' })) });

describe('buildLeadInBlock (t/2342)', () => {
  it('is empty when no move names a known earlier point', () => {
    expect(buildLeadInBlock(plan(['SPECIFY', 'AN-1']), NODES, 'safetyist')).toBe('');
    expect(buildLeadInBlock(plan(['INTEGRATE', 'AN-99']), NODES, 'safetyist')).toBe('');
    expect(buildLeadInBlock(plan(['INTEGRATE']), NODES, 'safetyist')).toBe('');
  });

  it('is empty without nodes or with a plan that is not JSON', () => {
    expect(buildLeadInBlock(plan(['INTEGRATE', 'AN-1']), undefined, 'safetyist')).toBe('');
    expect(buildLeadInBlock('not json', NODES, 'safetyist')).toBe('');
  });

  it('adopts an opponent\'s point with "Adopting the <camp>\'s point"', () => {
    const block = buildLeadInBlock(plan(['INTEGRATE', 'AN-1']), NODES, 'safetyist');
    expect(block).toContain('=== LEAD-IN: HOW YOU USE EARLIER POINTS ===');
    expect(block).toContain('Adopting the Skeptic\'s point that ...');
  });

  it('uses "Building on my point" for the speaker\'s own point, under adopt and under refine', () => {
    expect(buildLeadInBlock(plan(['INTEGRATE', 'AN-2']), NODES, 'safetyist')).toContain('Building on my point that ...');
    expect(buildLeadInBlock(plan(['EXTEND', 'AN-2']), NODES, 'safetyist')).toContain('Building on my point that ...');
  });

  it('refines and disputes an opponent\'s point with its own wording', () => {
    expect(buildLeadInBlock(plan(['DISTINGUISH', 'AN-1']), NODES, 'safetyist')).toContain('Refining the Skeptic\'s point that ..., by ...');
    expect(buildLeadInBlock(plan(['COUNTEREXAMPLE', 'AN-3']), NODES, 'safetyist')).toContain('Disputing the Accelerationist\'s point that ..., because ...');
  });

  it('gives a dispute of the speaker\'s own point no lead-in', () => {
    expect(buildLeadInBlock(plan(['UNDERCUT', 'AN-2']), NODES, 'safetyist')).toBe('');
  });

  it('never shows an id in the visible text', () => {
    const block = buildLeadInBlock(plan(['INTEGRATE', 'AN-1'], ['COUNTEREXAMPLE', 'AN-3']), NODES, 'safetyist');
    expect(block.replace('such as AN-4', '')).not.toMatch(/AN-\d/);
  });

  it('quotes the first 12 words and ends with "..." only when cut', () => {
    const cut = buildLeadInBlock(plan(['INTEGRATE', 'AN-1']), NODES, 'safetyist');
    expect(cut).toContain('"Independent audits catch planted flaws far more often than self-certification does in..."');
    const whole = buildLeadInBlock(plan(['INTEGRATE', 'AN-2']), NODES, 'skeptic');
    expect(whole).toContain('"A stopped clock keeps review honest"');
  });

  it('keeps two at most, dispute first then refine then adopt, and drops the rest', () => {
    const lines = leadInLines(plan(['INTEGRATE', 'AN-1'], ['DISTINGUISH', 'AN-3'], ['COUNTEREXAMPLE', 'AN-4']), NODES, 'safetyist');
    expect(lines).toHaveLength(LEAD_IN_MAX);
    expect(lines.map(l => l.relation)).toEqual(['dispute', 'refine']);
  });

  it('within one relation the more recent target comes first', () => {
    const lines = leadInLines(plan(['COUNTEREXAMPLE', 'AN-1'], ['COUNTEREXAMPLE', 'AN-4']), NODES, 'safetyist');
    expect(lines.map(l => l.target)).toEqual(['AN-4', 'AN-1']);
  });

  it('CONCEDE AND PIVOT counts as an adopt (its "new" half gets no line)', () => {
    const lines = leadInLines(plan(['CONCEDE AND PIVOT', 'AN-1']), NODES, 'safetyist');
    expect(lines.map(l => l.relation)).toEqual(['adopt']);
  });
});

describe('leadInFields', () => {
  const engine = (statementLeadIn: boolean, nodes?: { id: string; speaker: string; text: string; canonical_proposition?: string }[]) => ({
    config: { statementLeadIn },
    topic: BUILTIN_AI_CONTEXT,
    session: { argument_network: nodes ? { nodes, edges: [] } : undefined },
  }) as never;

  it('is empty when the option is off or the network is empty', () => {
    expect(leadInFields(engine(false, [{ id: 'AN-1', speaker: 'skeptic', text: 'x' }]))).toEqual({});
    expect(leadInFields(engine(true))).toEqual({});
    expect(leadInFields(engine(true, []))).toEqual({});
  });

  it('maps each node by id, preferring the canonical proposition, in network order', () => {
    const out = leadInFields(engine(true, [
      { id: 'AN-1', speaker: 'skeptic', text: 'long text', canonical_proposition: 'short claim' },
      { id: 'AN-2', speaker: 'safetyist', text: 'other' },
    ]));
    expect(out.leadInNodes).toEqual({
      'AN-1': { speaker: 'skeptic', camp: 'Skeptic', text: 'short claim', order: 0 },
      'AN-2': { speaker: 'safetyist', camp: 'Safetyist', text: 'other', order: 1 },
    });
  });

  it("labels a pack camp from the engine's topic, even when its key matches a built-in camp (t/2880)", () => {
    const e = { config: { statementLeadIn: true }, topic: { id: 'water-rights', camps: [{ key: 'skeptic', label: 'Irrigator' }] }, session: { argument_network: { nodes: [{ id: 'AN-1', speaker: 'skeptic', text: 'x' }], edges: [] } } } as never;
    expect(leadInFields(e).leadInNodes?.['AN-1'].camp).toBe('Irrigator');
  });
});
