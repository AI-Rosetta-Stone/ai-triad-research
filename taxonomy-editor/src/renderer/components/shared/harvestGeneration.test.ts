// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT as AI } from '@lib/topic/browser';
import {
  conceptFallbackPatch, conceptPatchFromReply, conflictFallbackPatch, conflictPatchFromReply, jsonTextOf,
  steelmanFallbackPatch, steelmanPatchFromReply,
} from './harvestGeneration';
import {
  buildConceptProposalPrompt, buildConflictDescriptionPrompt, buildSteelmanCondensationPrompt,
} from '../../prompts/harvest';

type Any = any;
const conflict = (over: Record<string, unknown> = {}): Any => ({
  id: 'c1', point: 'The point', positions: [{ pover: 'accelerationist', stance: 'for' }, { pover: 'skeptic', stance: 'against' }],
  linkedNodes: ['n1', 'n2'], checked: true, warnings: [], ...over,
});
const steelman = (over: Record<string, unknown> = {}): Any => ({
  id: 's1', targetNodeLabel: 'Target', attackerPov: 'safetyist', sourceExcerpt: 'x'.repeat(200), ...over,
});
const concept = (over: Record<string, unknown> = {}): Any => ({ id: 'k1', text: 'Concept text', suggestedPov: 'skeptic', suggestedCategory: 'Beliefs', ...over });

describe('harvestGeneration (t/1587)', () => {
  describe('jsonTextOf', () => {
    it('cuts to the outermost braces and strips fences', () => {
      expect(jsonTextOf('```json\n{"a":1}\n```')).toBe('{"a":1}');
      expect(jsonTextOf('Sure {"a":{"b":2}} bye')).toBe('{"a":{"b":2}}');
      expect(jsonTextOf('  {"a":1}  ')).toBe('{"a":1}');
      expect(jsonTextOf('{"a":1} trailing words')).toBe('{"a":1}');
    });
    it('a reply without a usable brace pair comes back trimmed and unsliced', () => {
      expect(jsonTextOf('  no braces  ')).toBe('no braces');
      expect(jsonTextOf('} reversed {')).toBe('} reversed {');
      expect(jsonTextOf('{')).toBe('{');
      expect(jsonTextOf('}{')).toBe('}{');
      expect(jsonTextOf('{}')).toBe('{}');
    });
  });

  describe('conflictPatchFromReply', () => {
    it('uses the model label and description, keeps the real linked nodes, and validates', () => {
      const ids = new Set(['n1', 'n2']);
      const p = conflictPatchFromReply(conflict(), '{"claim_label":"A good label","description":"A description that is long enough","linked_taxonomy_nodes":["EVIL"]}', ids);
      expect(p).toEqual({ generatedLabel: 'A good label', generatedDescription: 'A description that is long enough', linkedNodes: ['n1', 'n2'], warnings: [] });
    });
    it('warns about unknown linked nodes and short text', () => {
      const p = conflictPatchFromReply(conflict({ linkedNodes: ['gone'] }), '{"claim_label":"Short","description":"Short"}', new Set());
      expect(p.warnings).toEqual(expect.arrayContaining([
        'Label too short (1 words, need 3+)', 'Description too short', 'Description is identical to label',
        'Linked node gone does not exist', 'Conflict should link at least 2 taxonomy nodes',
      ]));
    });
    it('missing label or description falls back to the verbatim text, then the point', () => {
      const p = conflictPatchFromReply(conflict(), '{}', new Set());
      expect(p.generatedLabel).toBe('The point');
      expect(p.generatedDescription).toBe('The point');
      const q = conflictPatchFromReply(conflict({ verbatim: 'Quoted words' }), '{"claim_label":"","description":null}', new Set());
      expect(q.generatedLabel).toBe('Quoted words');
      expect(q.generatedDescription).toBe('Quoted words');
    });
    it('throws on an unparseable reply', () => {
      expect(() => conflictPatchFromReply(conflict(), 'not json', new Set())).toThrow();
    });
    it('fallback patch', () => {
      expect(conflictFallbackPatch(conflict({ verbatim: 'V' }))).toEqual({ generatedLabel: 'V', generatedDescription: 'V', warnings: ['AI generation failed — using fallback text'] });
    });
  });

  describe('steelmanPatchFromReply', () => {
    it('trims, strips one leading and one trailing quote of either kind, and validates', () => {
      expect(steelmanPatchFromReply(steelman(), '  "Condensed text"  ', AI).proposedSteelman).toBe('Condensed text');
      expect(steelmanPatchFromReply(steelman(), "'single'", AI).proposedSteelman).toBe('single');
      expect(steelmanPatchFromReply(steelman(), 'it\'s "fine"', AI).proposedSteelman).toBe('it\'s "fine');
      expect(steelmanPatchFromReply(steelman(), 'plain', AI).proposedSteelman).toBe('plain');
      expect(steelmanPatchFromReply(steelman(), '"lead only', AI).proposedSteelman).toBe('lead only');
      expect(steelmanPatchFromReply(steelman(), "trail only'", AI).proposedSteelman).toBe('trail only');
      expect(steelmanPatchFromReply(steelman(), "'mixed\"", AI).proposedSteelman).toBe('mixed');
    });
    it('carries the validation warnings for the attacker POV and excerpt', () => {
      const p = steelmanPatchFromReply(steelman({ sourceExcerpt: 'short' }), 'tiny', AI);
      expect(p.warnings).toEqual(expect.arrayContaining(['Too short (4 chars, min 50)', 'No safetyist vocabulary found — may be too generic']));
      const ok = steelmanPatchFromReply(steelman({ sourceExcerpt: 'alignment oversight '.repeat(5) }), 'alignment oversight alignment oversight alignment oversight alignment', AI);
      expect(ok.warnings).toEqual([]);
    });
    it('fallback keeps the first 150 chars of the excerpt', () => {
      const p = steelmanFallbackPatch(steelman());
      expect(p.proposedSteelman).toBe('x'.repeat(150));
      expect(p.warnings).toEqual(['AI condensation failed — using truncated original']);
      expect(steelmanFallbackPatch(steelman({ sourceExcerpt: 'short' })).proposedSteelman).toBe('short');
    });
  });

  describe('conceptPatchFromReply', () => {
    const goodDesc = 'A Beliefs within skeptic discourse that doubts. Encompasses: x';
    it('maps label, description and category and validates against the existing labels', () => {
      const p = conceptPatchFromReply(concept(), JSON.stringify({ label: 'Three word label', description: goodDesc, category: 'Desires' }), new Set(), AI);
      expect(p).toEqual({ suggestedLabel: 'Three word label', suggestedDescription: goodDesc, suggestedCategory: 'Desires', warnings: [] });
    });
    it('a label that already exists warns', () => {
      const p = conceptPatchFromReply(concept(), JSON.stringify({ label: 'Three Word Label', description: goodDesc }), new Set(['three word label']), AI);
      expect(p.warnings).toEqual(['Label "Three Word Label" already exists in taxonomy']);
    });
    it('empty fields fall back to the item text (40 chars for the label) and the suggested category', () => {
      const text = 'q'.repeat(60);
      const p = conceptPatchFromReply(concept({ text }), JSON.stringify({ label: 'abc def ghi', description: '', category: '' }), new Set(), AI);
      expect(p.suggestedLabel).toBe('abc def ghi');
      expect(p.suggestedDescription).toBe(text);
      expect(p.suggestedCategory).toBe('Beliefs');
      const q = conceptPatchFromReply(concept({ text }), JSON.stringify({ label: '', description: goodDesc }), new Set(), AI);
      expect(q).toMatchObject({ suggestedLabel: 'q'.repeat(40) });
    });
    it('throws when the reply is unparseable or has no label to validate', () => {
      expect(() => conceptPatchFromReply(concept(), 'nope', new Set(), AI)).toThrow();
      expect(() => conceptPatchFromReply(concept(), '{}', new Set(), AI)).toThrow();
    });
    it('fallback patch', () => {
      expect(conceptFallbackPatch(concept({ text: 'z'.repeat(50) }))).toEqual({ suggestedLabel: 'z'.repeat(40), suggestedDescription: 'z'.repeat(50), warnings: ['AI generation failed'] });
    });
  });

  describe('prompts', () => {
    it('conflict prompt', () => {
      expect(buildConflictDescriptionPrompt(conflict({ bdiLayer: 'desire' }))).toBe(`Generate a label and description for this conflict entry.

Disagreement: "The point"
BDI layer: desire
Positions:
accelerationist: for
skeptic: against

Return ONLY JSON (no markdown):
{
  "claim_label": "5-10 word label for this conflict",
  "description": "1-2 sentence description of what is contested"
}

IMPORTANT: Return ONLY claim_label and description. Do NOT include linked_taxonomy_nodes or any node IDs.`);
      expect(buildConflictDescriptionPrompt(conflict())).toContain('Disagreement: "The point"\n\nPositions:');
    });
    it('steelman prompt', () => {
      expect(buildSteelmanCondensationPrompt(steelman({ sourceExcerpt: 'EXC' }))).toBe(`Condense this counterargument into 1-2 sentences (50-200 chars) that capture the strongest version of the attack from the safetyist perspective. Be specific to the target position, not generic.

Target node: "Target"
Original argument by safetyist:
"EXC"

Return ONLY the condensed steelman text, no JSON, no quotes.`);
    });
    it('concept prompt, per POV', () => {
      const pov = buildConceptProposalPrompt(concept());
      expect(pov).toBe(`Propose a taxonomy node for this concept from an AI policy debate.

Concept: "Concept text"
Speaker POV: skeptic

Generate:
1. A 3-8 word plain-language label (newspaper headline style)
2. A genus-differentia description (choose ONE category). IMPORTANT: Encompasses and Excludes MUST each start on a new line (use \\n): "A Belief / A Desire / An Intention within skeptic discourse that [differentia].\\nEncompasses: ...\\nExcludes: ..."
3. The best category: Desires, Beliefs, or Intentions
4. The node scope: "claim" (specific testable assertion), "scheme" (argumentative pattern), or "bridging" (connects claims to schemes)

Return ONLY JSON (no markdown):
{"label": "...", "description": "...", "category": "Desires or Beliefs or Intentions", "node_scope": "claim or scheme or bridging"}`);
      expect(buildConceptProposalPrompt(concept({ suggestedPov: 'situations' }))).toContain('"A situation that [differentia].\\nEncompasses: ...\\nExcludes: ..."');
    });
  });
});
