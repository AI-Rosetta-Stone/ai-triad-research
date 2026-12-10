// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Characterization of three sessionSlice helpers (t/1590) before their complexity is reduced: rebuildOverviewDiagnostics, baseSaveErrorState, applyVocabularyResolutions.
// Written against the original code; quirks are pinned on purpose (a null error throws; a vocabulary_resolutions key is written even when every term is ambiguous).
import { describe, it, expect, vi } from 'vitest';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import '../../useDebateStore'; // load the store first: the slices import each other, so a direct slice import hits the cycle
import { rebuildOverviewDiagnostics, baseSaveErrorState, applyVocabularyResolutions } from '../slices/sessionSlice';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

type Entry = Record<string, unknown>;
const statement = (extra: Entry = {}): Entry => ({ id: 's', type: 'statement', speaker: 'accelerationist', content: 'x', ...extra });

function debate(transcript: Entry[], overview: Record<string, unknown> | null = {}, entries: Record<string, unknown> | undefined = undefined) {
  return { transcript, diagnostics: overview === null ? undefined : { overview, entries } } as never;
}

describe('rebuildOverviewDiagnostics', () => {
  it('does nothing without diagnostics.overview', () => {
    const d = debate([statement()], null);
    expect(rebuildOverviewDiagnostics(d)).toBeUndefined();
    expect((d as { diagnostics?: unknown }).diagnostics).toBeUndefined();
  });

  it('resets the aggregates first, so stale counts never survive', () => {
    const overview: Record<string, unknown> = { move_type_counts: { old: 9 }, disagreement_type_counts: { old: 9 }, claims_accepted: 7, claims_rejected: 8 };
    rebuildOverviewDiagnostics(debate([], overview));
    expect(overview).toMatchObject({ move_type_counts: {}, disagreement_type_counts: {}, claims_accepted: 0, claims_rejected: 0 });
  });

  it('counts move types (plain strings and annotations) and the disagreement type of statement and opening entries only', () => {
    const overview: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([
      statement({ metadata: { move_types: ['DISTINGUISH', { move: 'CONCEDE' }, 'DISTINGUISH'], disagreement_type: 'empirical' } }),
      { ...statement({ metadata: { move_types: ['CONCEDE'], disagreement_type: 'values' } }), type: 'opening' },
      { ...statement({ metadata: { move_types: ['IGNORED'], disagreement_type: 'ignored' } }), type: 'moderator' },
      { ...statement({ metadata: { move_types: ['IGNORED'] } }), type: 'fact-check' },
      statement({ metadata: { disagreement_type: 'empirical' } }),
      statement(),
    ], overview));
    expect(overview.move_type_counts).toEqual({ DISTINGUISH: 2, CONCEDE: 2 });
    expect(overview.disagreement_type_counts).toEqual({ empirical: 2, values: 1 });
  });

  it('ignores a move_types that is not an array and a disagreement_type that is not a string', () => {
    const overview: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([statement({ metadata: { move_types: 'DISTINGUISH', disagreement_type: 3 } })], overview));
    expect(overview.move_type_counts).toEqual({});
    expect(overview.disagreement_type_counts).toEqual({});
  });

  it('sums accepted and rejected claims over the per-entry traces, a missing count being 0 and a missing trace being skipped', () => {
    const overview: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([], overview, {
      a: { extraction_trace: { candidates_accepted: 3, candidates_rejected: 1 } },
      b: { extraction_trace: { candidates_accepted: 2 } },
      c: { extraction_trace: { candidates_rejected: 4 } },
      d: {},
    }));
    expect(overview.claims_accepted).toBe(5);
    expect(overview.claims_rejected).toBe(5);
  });

  it('writes situation_citations: turns citing a sit- node, the debate-turn total, the rate, and the unique ids sorted', () => {
    const overview: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([
      statement({ taxonomy_refs: [{ node_id: 'sit-b' }, { node_id: 'acc-beliefs-001' }, { node_id: 'sit-a' }] }),
      statement({ taxonomy_refs: [{ node_id: 'sit-a' }] }),
      statement({ taxonomy_refs: [{ node_id: 'acc-beliefs-001' }] }),
      statement({ taxonomy_refs: [] }),
      { ...statement({ taxonomy_refs: [{ node_id: 'sit-z' }] }), type: 'moderator' },
    ], overview));
    expect(overview.situation_citations).toEqual({ turns_with_sit_refs: 2, total_debate_turns: 4, citation_rate: 0.5, unique_sit_ids_cited: ['sit-a', 'sit-b'] });
  });

  it('leaves situation_citations as it was when there are no debate turns', () => {
    const overview: Record<string, unknown> = { situation_citations: { keep: true } };
    rebuildOverviewDiagnostics(debate([{ ...statement(), type: 'moderator' }], overview));
    expect(overview.situation_citations).toEqual({ keep: true });
    const fresh: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([], fresh));
    expect('situation_citations' in fresh).toBe(false);
  });

  it('a single debate turn is enough to write situation_citations', () => {
    const overview: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([statement({ taxonomy_refs: [{ node_id: 'sit-a' }] })], overview));
    expect(overview.situation_citations).toEqual({ turns_with_sit_refs: 1, total_debate_turns: 1, citation_rate: 1, unique_sit_ids_cited: ['sit-a'] });
  });

  it('writes a zero rate with an empty id list when turns exist but none cites a situation', () => {
    const overview: Record<string, unknown> = {};
    rebuildOverviewDiagnostics(debate([statement(), statement({ taxonomy_refs: [{ node_id: 'acc-beliefs-001' }] })], overview));
    expect(overview.situation_citations).toEqual({ turns_with_sit_refs: 0, total_debate_turns: 2, citation_rate: 0, unique_sit_ids_cited: [] });
  });
});

describe('baseSaveErrorState', () => {
  const withTurns = (n: number, extra: Entry[] = []) => ({ transcript: [...Array.from({ length: n }, () => statement()), ...extra] }) as never;
  const DISK = 'taxonomy-editor/src/main/debateIO.ts saveDebateSession';

  it.each([401, 402, 403])('HTTP %i is a durable save loss with the status in the message', (httpStatus) => {
    const r = baseSaveErrorState(Object.assign(new Error('nope'), { httpStatus }), withTurns(2));
    expect(r).toEqual({ isDurableSaveLoss: true, isBreakerBlocked: false, atRiskTurns: 2, debateError: `Save failed: the server rejected this save (HTTP ${httpStatus}). 2 turns are at risk of being lost. Check your API key and account status in Settings.` });
  });

  it('other statuses (400, 404, 500) are not auth failures', () => {
    for (const httpStatus of [400, 404, 500]) {
      const err = Object.assign(new Error('boom'), { httpStatus });
      expect(baseSaveErrorState(err, withTurns(1))).toEqual({ isDurableSaveLoss: false, isBreakerBlocked: false, atRiskTurns: 1, debateError: mapErrorToUserMessage(err) });
    }
  });

  it('the turn wording is singular for 1 and plural for 0 and 2', () => {
    const err = Object.assign(new Error('x'), { httpStatus: 401 });
    expect(baseSaveErrorState(err, withTurns(1)).debateError).toContain('1 turn is at risk');
    expect(baseSaveErrorState(err, withTurns(0)).debateError).toContain('0 turns are at risk');
    expect(baseSaveErrorState(err, withTurns(2)).debateError).toContain('2 turns are at risk');
  });

  it('counts only statement and opening entries as at risk', () => {
    const err = Object.assign(new Error('x'), { httpStatus: 401 });
    const r = baseSaveErrorState(err, withTurns(1, [{ ...statement(), type: 'opening' }, { ...statement(), type: 'moderator' }, { ...statement(), type: 'fact-check' }]));
    expect(r.atRiskTurns).toBe(2);
  });

  it('a disk-lock failure needs the debateIO location AND one of the two durability phrases', () => {
    for (const phrase of ['only durable copy', 'at risk of being lost']) {
      const r = baseSaveErrorState(new Error(`${DISK}: EBUSY, ${phrase}`), withTurns(1));
      expect(r.isDurableSaveLoss).toBe(true);
      expect(r.isBreakerBlocked).toBe(false);
      expect(r.debateError).toBe("Save failed: this debate couldn't be written to disk — another process (the app itself, antivirus, or a file indexer) is holding the file open. 1 turn is at risk. A recovery copy was preserved on disk; retry the save once the lock clears, and don't close the app before it succeeds.");
    }
    expect(baseSaveErrorState(new Error(`${DISK}: EBUSY`), withTurns(1)).isDurableSaveLoss).toBe(false);
    expect(baseSaveErrorState(new Error('only durable copy'), withTurns(1)).isDurableSaveLoss).toBe(false);
    expect(baseSaveErrorState(new Error('at risk of being lost'), withTurns(1)).isDurableSaveLoss).toBe(false);
  });

  it('a breaker-blocked save is degraded, not a durable loss, and says it will retry', () => {
    const r = baseSaveErrorState(Object.assign(new Error('circuit open'), { circuitOpen: true }), withTurns(3));
    expect(r).toEqual({ isDurableSaveLoss: false, isBreakerBlocked: true, atRiskTurns: 3, debateError: 'Saving is paused while the server recovers. 3 turns are not yet saved — this will retry automatically. Keep the app open.' });
    expect(baseSaveErrorState(Object.assign(new Error('c'), { circuitOpen: true }), withTurns(1)).debateError).toContain('1 turn is not yet saved');
  });

  it('precedence: an auth failure beats a disk loss, which beats a breaker block (the breaker flag stays true)', () => {
    const both = Object.assign(new Error(`${DISK} only durable copy`), { httpStatus: 403, circuitOpen: true });
    const a = baseSaveErrorState(both, withTurns(1));
    expect(a.debateError).toContain('HTTP 403');
    expect(a.isBreakerBlocked).toBe(true);
    expect(a.isDurableSaveLoss).toBe(true);
    const diskAndBreaker = Object.assign(new Error(`${DISK} only durable copy`), { circuitOpen: true });
    const b = baseSaveErrorState(diskAndBreaker, withTurns(1));
    expect(b.debateError).toContain("couldn't be written to disk");
    expect(b.isBreakerBlocked).toBe(true);
    expect(b.isDurableSaveLoss).toBe(true);
  });

  it('anything else maps through mapErrorToUserMessage; a non-Error value is stringified for the match', () => {
    expect(baseSaveErrorState('plain string', withTurns(1))).toEqual({ isDurableSaveLoss: false, isBreakerBlocked: false, atRiskTurns: 1, debateError: mapErrorToUserMessage('plain string') });
    expect(baseSaveErrorState({ message: 42 }, withTurns(0)).isDurableSaveLoss).toBe(false);
  });

  it('a null or undefined error throws (the status read has no guard)', () => {
    expect(() => baseSaveErrorState(null, withTurns(1))).toThrow(TypeError);
    expect(() => baseSaveErrorState(undefined, withTurns(1))).toThrow(TypeError);
  });
});

describe('applyVocabularyResolutions', () => {
  const term = (colloquial_term: string, resolves_to: Array<Record<string, unknown>>, status = 'do_not_use_bare') => ({ colloquial_term, status, resolves_to }) as never;
  const ACC_DEFAULT = term('alignment', [{ standardized_term: 'goal-alignment', when: 'a', default_for_camp: 'accelerationist', confidence_typical: 'medium' }, { standardized_term: 'value-alignment', when: 'b' }]);
  const SINGLE = term('guardrails', [{ standardized_term: 'safety-constraints', when: 'a' }]);
  const AMBIG = term('safety', [{ standardized_term: 'physical-safety', when: 'a' }, { standardized_term: 'ai-safety', when: 'b' }]);
  const entry = (content: string, over: Entry = {}) => ({ type: 'statement', speaker: 'accelerationist', content, ...over }) as never;
  const meta = (e: unknown) => (e as { metadata?: Record<string, unknown> }).metadata;

  it('is a no-op without a colloquial list (undefined, null, empty wrapper)', () => {
    for (const vocab of [undefined, null, {}]) {
      const e = entry('alignment matters');
      applyVocabularyResolutions(e, vocab as never);
      expect(meta(e)).toBeUndefined();
    }
  });

  it('is a no-op for entry types other than opening and statement', () => {
    for (const type of ['moderator', 'fact-check', 'system']) {
      const e = entry('alignment matters', { type });
      applyVocabularyResolutions(e, { colloquial: [ACC_DEFAULT] });
      expect(meta(e)).toBeUndefined();
    }
    const opening = entry('alignment matters', { type: 'opening' });
    applyVocabularyResolutions(opening, { colloquial: [ACC_DEFAULT] });
    expect(meta(opening)).toBeDefined();
  });

  it('is a no-op for the system, moderator and user speakers and for an unknown speaker', () => {
    for (const speaker of ['system', 'moderator', 'user', 'nobody']) {
      const e = entry('alignment matters', { speaker });
      applyVocabularyResolutions(e, { colloquial: [ACC_DEFAULT] });
      expect(meta(e)).toBeUndefined();
    }
  });

  it('leaves metadata untouched when no bare term occurs', () => {
    const e = entry('nothing relevant here');
    applyVocabularyResolutions(e, { colloquial: [ACC_DEFAULT] });
    expect(meta(e)).toBeUndefined();
    const kept = entry('nothing relevant here', { metadata: { keep: 1 } });
    applyVocabularyResolutions(kept, { colloquial: [ACC_DEFAULT] });
    expect(meta(kept)).toEqual({ keep: 1 });
  });

  it('resolves to the speaker camp default, with its typical confidence, the matched offset and the bare form', () => {
    const e = entry('The Alignment problem');
    applyVocabularyResolutions(e, { colloquial: [ACC_DEFAULT] });
    expect(meta(e)).toEqual({ vocabulary_resolutions: [{ colloquial: 'alignment', canonical: 'goal-alignment', confidence: 'medium', offset: 4 }] });
  });

  it('resolves a single-resolution term for any camp, confidence defaulting to medium; a camp default defaults to high', () => {
    const e = entry('we need guardrails', { speaker: 'safetyist' });
    applyVocabularyResolutions(e, { colloquial: [SINGLE] });
    expect(meta(e)?.vocabulary_resolutions).toEqual([{ colloquial: 'guardrails', canonical: 'safety-constraints', confidence: 'medium', offset: 8 }]);
    const high = entry('alignment', { speaker: 'accelerationist' });
    applyVocabularyResolutions(high, { colloquial: [term('alignment', [{ standardized_term: 'g', when: 'a', default_for_camp: 'accelerationist' }])] });
    expect(meta(high)?.vocabulary_resolutions).toEqual([{ colloquial: 'alignment', canonical: 'g', confidence: 'high', offset: 0 }]);
  });

  it('a multi-resolution term with no camp match is an ambiguity: listed in vocabulary_ambiguities, not in the resolutions (which is still written, empty)', () => {
    const e = entry('safety first');
    applyVocabularyResolutions(e, { colloquial: [AMBIG] });
    expect(meta(e)).toEqual({ vocabulary_resolutions: [], vocabulary_ambiguities: [{ colloquial: 'safety', offset: 0 }] });
  });

  it('mixes resolved and ambiguous terms in text order and keeps the entry\'s other metadata', () => {
    const e = entry('safety and guardrails and alignment', { metadata: { keep: true } });
    applyVocabularyResolutions(e, { colloquial: [ACC_DEFAULT, SINGLE, AMBIG] });
    expect(meta(e)).toEqual({
      keep: true,
      vocabulary_resolutions: [
        { colloquial: 'guardrails', canonical: 'safety-constraints', confidence: 'medium', offset: 11 },
        { colloquial: 'alignment', canonical: 'goal-alignment', confidence: 'medium', offset: 26 },
      ],
      vocabulary_ambiguities: [{ colloquial: 'safety', offset: 0 }],
    });
  });

  it('writes no vocabulary_ambiguities key when nothing is ambiguous', () => {
    const e = entry('guardrails');
    applyVocabularyResolutions(e, { colloquial: [SINGLE] });
    expect('vocabulary_ambiguities' in (meta(e) ?? {})).toBe(false);
  });

  it('ignores terms whose status is not do_not_use_bare', () => {
    const e = entry('alignment');
    applyVocabularyResolutions(e, { colloquial: [term('alignment', [{ standardized_term: 'x', when: 'a' }], 'acceptable_bare')] });
    expect(meta(e)).toBeUndefined();
  });
});
