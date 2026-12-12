// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2062 (phase 2 slice B2, t/1967; gate t/1944#7): the CONTEXT-SWAP test for the camp lists and per-camp maps. campListsCharacterisation.test.ts pins that the
// built-in AI topic behaves as before; this file proves the *In functions follow the context they are given (other camp keys, another order, two camps).
import { describe, it, expect } from 'vitest';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '../topic/browser.js';
import { AI_POVERS, POV_KEYS } from './types/synthesis.js';
import { DEBATE_CAMP_ORDER, campsFromTranscript, campsFromTranscriptIn } from './debateCamps.js';
import { formatVocabularyContext, formatVocabularyContextIn } from './vocabularyContext.js';
import { parseAtMention, parseAtMentionIn } from './helpers.js';
import { computeInterpretationRevisionProposals, computeInterpretationRevisionProposalsIn } from './situationInterpretationEvolution.js';

/** Two camps with other keys and prefixes, 'con' declared BEFORE 'pro'. */
function otherTopic() {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const camp = m.camps[0];
  m.camps = [
    { ...camp, key: 'con', prefix: 'cn', label: 'Con', taxonomyFile: 'con.json', persona: 'personas/con.soul.json' },
    { ...camp, key: 'pro', prefix: 'pr', label: 'Pro', taxonomyFile: 'pro.json', persona: 'personas/pro.soul.json', color: '#112233' },
  ] as unknown as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<other-test>' });
}

describe('campsFromTranscriptIn follows the context', () => {
  const ctx = otherTopic();
  const turn = (speaker: string, type = 'statement') => ({ type, speaker });
  it('returns the topic\'s camp ids in ITS declared order whatever the speaking order, and ignores the built-in camps', () => {
    expect(campsFromTranscriptIn(ctx, [turn('pro'), turn('con')])).toEqual(['cn', 'pr']);
    expect(campsFromTranscriptIn(ctx, [turn('pro'), turn('skeptic'), turn('accelerationist')])).toEqual(['pr']);
    expect(campsFromTranscriptIn(ctx, [turn('prometheus')])).toEqual([]); // a legacy name migrates to a camp this topic does not have
  });
  it('the legacy campsFromTranscript equals the In form on the built-in context', () => {
    const t = [turn('skeptic'), turn('cassandra'), turn('accelerationist'), turn('moderator')];
    expect(campsFromTranscript(t)).toEqual(campsFromTranscriptIn(BUILTIN_AI_CONTEXT, t));
  });
});

describe('parseAtMentionIn follows the context', () => {
  const ctx = otherTopic();
  it('targets the topic\'s camps by key; the built-in camp names and the legacy character names target nobody', () => {
    expect(parseAtMentionIn(ctx, '@pro @con go')).toEqual({ targets: ['pro', 'con'], cleanedInput: 'go' });
    expect(parseAtMentionIn(ctx, '@skeptic hi').targets).toEqual([]);
    expect(parseAtMentionIn(ctx, '@cassandra hi').targets).toEqual([]);
  });
  it('the legacy parseAtMention equals the In form on the built-in context', () => {
    for (const s of ['@skeptic @prometheus x', '@nobody y', '@Cassandra, z']) expect(parseAtMention(s)).toEqual(parseAtMentionIn(BUILTIN_AI_CONTEXT, s));
  });
});

describe('formatVocabularyContextIn follows the context', () => {
  const ctx = otherTopic();
  const std = (c: string, camp: string) => ({ canonical_form: c, display_form: c.toUpperCase(), definition: `Definition of ${c}.`, primary_camp_origin: camp });
  const terms = [std('alpha', 'pro'), std('beta', 'con')] as never[];
  it('a camp of the topic gets its own terms block; a built-in camp name that is not a camp here gets none', () => {
    const own = formatVocabularyContextIn(ctx, { pov: 'pro', standardizedTerms: terms, colloquialTerms: [] } as never);
    expect(own).toContain("Your camp's terms (pro):");
    const none = formatVocabularyContextIn(ctx, { pov: 'skeptic', standardizedTerms: terms, colloquialTerms: [] } as never);
    expect(none).not.toContain("Your camp's terms");
  });
  it('the legacy formatVocabularyContext equals the In form on the built-in context', () => {
    const o = { pov: 'safetyist', standardizedTerms: [std('x', 'safetyist'), std('y', 'skeptic')], colloquialTerms: [] } as never;
    expect(formatVocabularyContext(o)).toBe(formatVocabularyContextIn(BUILTIN_AI_CONTEXT, o));
  });
});

describe('computeInterpretationRevisionProposalsIn follows the context', () => {
  const ctx = otherTopic();
  const interp = { belief: 'b', desire: 'd', intention: 'i', summary: 's' };
  const sit = { id: 'sit-001', label: 'Sit', description: 'd', interpretations: { pro: interp, skeptic: interp }, linked_nodes: [], conflict_ids: [] };
  const run = (c: typeof ctx, speaker: string) => computeInterpretationRevisionProposalsIn(c, {
    nodes: [{ id: 'c1', speaker, computed_strength: 1, claim_taxonomy_attribution: { primary_ref: 'sit-001', attribution_confidence: 0.99, secondary_refs: [] } }, { id: 'a1', speaker: 'con', computed_strength: 0.99 }] as never,
    edges: [{ source: 'a1', target: 'c1', type: 'attacks' }] as never, situations: [sit] as never, debateId: 'd1',
  });
  it('a claim of a camp of the topic yields a proposal for that camp; a claim of a built-in camp that is not a camp here yields none', () => {
    expect(run(ctx, 'pro')).toHaveLength(1);
    expect(run(ctx, 'pro')[0]).toMatchObject({ camp: 'pro', node_id: 'sit-001' });
    expect(run(ctx, 'skeptic')).toEqual([]);
    expect(run(BUILTIN_AI_CONTEXT, 'pro')).toEqual([]);
  });
  it('the legacy function is the built-in context', () => {
    const o = { nodes: [], edges: [], situations: [], debateId: 'd' };
    expect(computeInterpretationRevisionProposals(o)).toEqual(computeInterpretationRevisionProposalsIn(BUILTIN_AI_CONTEXT, o));
  });
});

describe('the deprecated list constants are the built-in AI context\'s camps', () => {
  it('AI_POVERS, POV_KEYS and DEBATE_CAMP_ORDER are read from BUILTIN_AI_CONTEXT, in its order', () => {
    expect([...AI_POVERS]).toEqual([...BUILTIN_AI_CONTEXT.campKeys]);
    expect([...POV_KEYS]).toEqual([...BUILTIN_AI_CONTEXT.campKeys]);
    expect([...DEBATE_CAMP_ORDER]).toEqual(BUILTIN_AI_CONTEXT.camps.map(c => c.prefix));
  });
});

describe('formatVocabularyContextIn: the exact output (RefactorerComplex survivors, t/2062)', () => {
  const std = (c: string, camp: string, def: string) => ({ canonical_form: c, display_form: c.toUpperCase(), definition: def, primary_camp_origin: camp });
  const HEAD = '=== VOCABULARY CONSTRAINTS ===\nUse only standardized terms from the vocabulary below. Do not use bare colloquial terms — they are ambiguous across camps and the system will reject them. The display form will be substituted for the canonical form when output is shown to readers.\n\n';
  it('own terms (definition cut at 120 characters with "..."), cross-camp terms naming their camp (cut at 100), and the do-not-use-bare list, byte for byte', () => {
    const out = formatVocabularyContextIn(BUILTIN_AI_CONTEXT, {
      pov: 'safetyist',
      standardizedTerms: [std('own_term', 'safetyist', 'o'.repeat(130)), std('short_own', 'safetyist', 'Short.'), std('cross_term', 'skeptic', 'x'.repeat(130)), std('exact', 'accelerationist', 'e'.repeat(100))] as never,
      colloquialTerms: [{ colloquial_term: 'risk', status: 'do_not_use_bare' }, { colloquial_term: 'fine', status: 'ok' }, { colloquial_term: 'harm', status: 'do_not_use_bare' }] as never,
    });
    expect(out).toBe(
      HEAD
      + "Your camp's terms (safetyist):\n"
      + `  own_term → "OWN_TERM": ${'o'.repeat(117)}...\n`
      + '  short_own → "SHORT_OWN": Short.\n\n'
      + 'Cross-camp terms you may engage with:\n'
      + `  cross_term → "CROSS_TERM" (skeptic): ${'x'.repeat(97)}...\n`
      + `  exact → "EXACT" (accelerationist): ${'e'.repeat(100)}\n\n`
      + 'DO NOT USE BARE (ambiguous across camps):\n'
      + '  "risk", "harm"\n',
    );
  });
  it('no own terms: no "Your camp\'s terms" block; no cross terms: no cross block; no bare terms: no bare block', () => {
    const onlyOwn = formatVocabularyContextIn(BUILTIN_AI_CONTEXT, { pov: 'skeptic', standardizedTerms: [std('a', 'skeptic', 'A.')] as never, colloquialTerms: [] as never });
    expect(onlyOwn).toBe(HEAD + "Your camp's terms (skeptic):\n  a → \"A\": A.\n");
    const onlyCross = formatVocabularyContextIn(BUILTIN_AI_CONTEXT, { pov: 'skeptic', standardizedTerms: [std('b', 'safetyist', 'B.')] as never, colloquialTerms: [] as never });
    expect(onlyCross).toBe(HEAD + 'Cross-camp terms you may engage with:\n  b → "B" (safetyist): B.\n');
  });
});
