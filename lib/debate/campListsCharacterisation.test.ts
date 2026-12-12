// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2062 (phase 2 slice B2, t/1967; gate t/1944#7): CHARACTERISATION of the camp lists and per-camp maps BEFORE they read the topic context. It pins
// what the code PRODUCES for the built-in AI topic (three camps): the lists and their order, and what each consumer returns for each camp and for a
// speaker that is not a camp. It passes on the original code and must pass unchanged after the change. Baselines that already cover this code: the
// prompt parity snapshots reach vocabulary only through prompts that do not call formatVocabularyContext; debateCamps.test.ts and the other existing
// tests pass; nothing pins the lists below, so this file is the net.
import { describe, it, expect } from 'vitest';
import { AI_POVERS, POV_KEYS } from './types/synthesis.js';
import { DEBATE_CAMP_ORDER, campsFromTranscript } from './debateCamps.js';
import { formatVocabularyContext } from './vocabularyContext.js';
import { parseAtMention } from './helpers.js';
import { computeInterpretationRevisionProposals } from './situationInterpretationEvolution.js';
import { ATTRIBUTION_THRESHOLD, ATTACK_STRENGTH_THRESHOLD } from './confidenceEvolution.js';

describe('the camp lists', () => {
  it('AI_POVERS and POV_KEYS are the three camps in the declared order', () => {
    expect([...AI_POVERS]).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect([...POV_KEYS]).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });
  it('DEBATE_CAMP_ORDER is acc, saf, skp', () => {
    expect([...DEBATE_CAMP_ORDER]).toEqual(['acc', 'saf', 'skp']);
  });
});

describe('campsFromTranscript maps speakers to camp ids in the fixed order', () => {
  const turn = (speaker: string, type = 'statement') => ({ type, speaker });
  it('each camp (and its legacy character name) maps to its id; the result is in camp order whatever the speaking order', () => {
    expect(campsFromTranscript([turn('skeptic'), turn('accelerationist'), turn('safetyist')])).toEqual(['acc', 'saf', 'skp']);
    expect(campsFromTranscript([turn('cassandra'), turn('prometheus')])).toEqual(['acc', 'skp']);
    expect(campsFromTranscript([turn('sentinel', 'opening')])).toEqual(['saf']);
  });
  it('moderator, user, system, unknown speakers and non-debater entry types add nothing; duplicates collapse', () => {
    expect(campsFromTranscript([turn('moderator'), turn('user'), turn('system'), turn('nobody'), turn('skeptic', 'fact-check'), turn('skeptic'), turn('skeptic')])).toEqual(['skp']);
    expect(campsFromTranscript('not an array')).toEqual([]);
    expect(campsFromTranscript([null, 5, {}])).toEqual([]);
  });
});

describe('parseAtMention', () => {
  it('each camp name and each legacy name targets its camp, in the order mentioned, once each', () => {
    expect(parseAtMention('@skeptic @prometheus @sentinel hello').targets).toEqual(['skeptic', 'accelerationist', 'safetyist']);
    expect(parseAtMention('@Cassandra, are you sure?')).toEqual({ targets: ['skeptic'], cleanedInput: 'are you sure?' });
    expect(parseAtMention('@safetyist @safetyist x').targets).toEqual(['safetyist']);
  });
  it('an unknown name or a mention not at the start targets nobody', () => {
    expect(parseAtMention('@nobody hi').targets).toEqual([]);
    expect(parseAtMention('hi @skeptic').targets).toEqual([]);
  });
});

describe('formatVocabularyContext splits the terms by the speaker\'s camp', () => {
  const std = (canonical: string, camp: string) => ({ canonical_form: canonical, display_form: canonical.toUpperCase(), definition: `Definition of ${canonical}.`, primary_camp_origin: camp });
  const terms = [std('alpha', 'accelerationist'), std('beta', 'safetyist'), std('gamma', 'skeptic')] as never[];
  const bare = [{ colloquial_term: 'risk', status: 'do_not_use_bare' }] as never[];
  it.each(['accelerationist', 'safetyist', 'skeptic'])('for %s: its own terms under "Your camp\'s terms", the others cross-camp with their camp named', (pov) => {
    const out = formatVocabularyContext({ pov, standardizedTerms: terms, colloquialTerms: bare } as never);
    expect(out).toContain(`Your camp's terms (${pov}):`);
    const own = out.split('Cross-camp terms')[0];
    const own1 = (terms as { canonical_form: string; primary_camp_origin: string }[]).filter(t => t.primary_camp_origin === pov).map(t => t.canonical_form);
    for (const c of own1) expect(own).toContain(c.toUpperCase());
    expect(out).toContain('Cross-camp terms you may engage with:');
    for (const t of (terms as { canonical_form: string; primary_camp_origin: string }[]).filter(t => t.primary_camp_origin !== pov)) expect(out).toContain(`"${t.canonical_form.toUpperCase()}" (${t.primary_camp_origin})`);
    expect(out).toContain('DO NOT USE BARE (ambiguous across camps):\n  "risk"');
  });
  it('a speaker that is not a camp has no own terms: every term is cross-camp, and there is no "Your camp\'s terms" block', () => {
    const out = formatVocabularyContext({ pov: 'moderator', standardizedTerms: terms, colloquialTerms: [] } as never);
    expect(out).not.toContain("Your camp's terms");
    expect(out).toContain('Cross-camp terms you may engage with:');
  });
  it('no standardized terms gives the empty string', () => {
    expect(formatVocabularyContext({ pov: 'skeptic', standardizedTerms: [], colloquialTerms: bare } as never)).toBe('');
  });
});

describe('computeInterpretationRevisionProposals considers only the three camps\' speakers', () => {
  const interp = { belief: 'b', desire: 'd', intention: 'i', summary: 's' };
  const sit = { id: 'sit-001', label: 'Sit', description: 'd', interpretations: { accelerationist: interp, safetyist: interp, skeptic: interp }, linked_nodes: [], conflict_ids: [] };
  const claim = (id: string, speaker: string, extra: Record<string, unknown> = {}) => ({ id, speaker, computed_strength: 1, ...extra });
  const attributed = (id: string, speaker: string) => claim(id, speaker, { claim_taxonomy_attribution: { primary_ref: 'sit-001', attribution_confidence: Math.max(ATTRIBUTION_THRESHOLD, 0.9), secondary_refs: [] } });
  const run = (speaker: string) => computeInterpretationRevisionProposals({
    nodes: [attributed('c1', speaker), claim('a1', 'skeptic', { computed_strength: Math.max(ATTACK_STRENGTH_THRESHOLD, 0.9) })] as never,
    edges: [{ source: 'a1', target: 'c1', type: 'attacks' }] as never,
    situations: [sit] as never, debateId: 'd1',
  });
  it.each(['accelerationist', 'safetyist', 'skeptic'])('a materially attacked %s claim yields one proposal for that camp', (camp) => {
    const p = run(camp);
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({ node_id: 'sit-001', camp, source: 'situation_interpretation', kind: 'edit_existing', requires_human_review: true });
    expect(p[0].reason).toBe(`1 material attack(s) on claims attributed to ${camp}'s interpretation of Sit`);
  });
  it('a speaker that is not a camp (user, moderator, a legacy name) yields nothing', () => {
    for (const s of ['user', 'moderator', 'prometheus', 'acc']) expect(run(s)).toEqual([]);
  });
});
