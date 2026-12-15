// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2064 (phase 2 slice B4, group A: interpretation divergence, crux feedback, steelman targets; gate t/1944#7): CHARACTERISATION before these read the camp
// list from the topic context. It pins what the code PRODUCES for the built-in AI topic (three camps): numbers, order, exact texts and records. It passes on the
// original code and must pass unchanged after the change. Baselines that already cover this code: none of the phase 0 baselines call these functions;
// steelman.test.ts and cruxTaxonomyFeedback.test.ts also pass.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { computeDivergence, missingPovs, POVS } from './interpretationDivergence.js';
import { enrichDraftWithBDI, type DraftSituationNode } from './cruxTaxonomyFeedback.js';
import { normalizeSteelmanTarget } from './steelman.js';
import { setGlobalRecorder, clearGlobalRecorder } from '../flight-recorder/index.js';

describe('interpretation divergence', () => {
  it('POVS are the three camps in the declared order', () => {
    expect([...POVS]).toEqual(['accelerationist', 'safetyist', 'skeptic']);
  });
  it('is the mean of the three pairwise cosine distances, added in the order acc-saf, acc-skp, saf-skp', () => {
    const a = [1, 0, 0]; const b = [0, 1, 0]; const c = [1, 1, 0];
    const d = (x: number[], y: number[]) => 1 - (x.reduce((s, v, i) => s + v * y[i], 0) / (Math.hypot(...x) * Math.hypot(...y)));
    expect(computeDivergence(a, b, c)).toBe((d(a, b) + d(a, c) + d(b, c)) / 3);
    expect(computeDivergence(a, a, a)).toBe(0);
    expect(computeDivergence(a, b, [0, 0, 1])).toBe(1);
  });
  it('depends on WHICH camp holds which vector only through the pair order: swapping saf and skp changes the sum order but not the value here', () => {
    const a = [1, 0], b = [0, 1], c = [1, 1];
    expect(computeDivergence(a, b, c)).toBeCloseTo(computeDivergence(a, c, b), 12);
  });
  it('missingPovs lists the camps whose vector is absent or empty, in camp order', () => {
    expect(missingPovs({ accelerationist: [1], safetyist: [1], skeptic: [1] })).toEqual([]);
    expect(missingPovs({ accelerationist: [], safetyist: [1] })).toEqual(['accelerationist', 'skeptic']);
    expect(missingPovs({})).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(missingPovs({ accelerationist: [1], safetyist: undefined, skeptic: [1] })).toEqual(['safetyist']);
  });
});

describe('enrichDraftWithBDI', () => {
  const bdi = (tag: string) => ({ belief: `${tag} belief`, desire: `${tag} desire`, intention: `${tag} intention`, summary: `${tag} summary` });
  const draft = (): DraftSituationNode => ({ label: 'L', description: 'D', disagreement_type: 'values', related_taxonomy_nodes: [], occurrence_count: 3 } as never);
  afterEach(() => clearGlobalRecorder());

  it('asks for the pending-from-crux situation and stores the three interpretations when each camp is valid', async () => {
    const enrich = vi.fn(async () => JSON.stringify({ accelerationist: bdi('a'), safetyist: bdi('s'), skeptic: bdi('k') }));
    const d = draft();
    expect(await enrichDraftWithBDI(d, 'c1', enrich)).toBe(true);
    expect(enrich).toHaveBeenCalledWith({ situation_id: 'pending-from-crux-c1', label: 'L', description: 'D', existing_interpretations: '' });
    expect(d.interpretations).toEqual({ accelerationist: bdi('a'), safetyist: bdi('s'), skeptic: bdi('k') });
  });
  it('the FIRST invalid camp in the declared order is the one named, and nothing is stored', async () => {
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    const bad = { belief: '', desire: 'x', intention: 'y', summary: 'z' };
    const enrich = async () => JSON.stringify({ accelerationist: bdi('a'), safetyist: bad, skeptic: { ...bad, desire: '' } });
    const d = draft();
    expect(await enrichDraftWithBDI(d, 'c2', enrich)).toBe(false);
    expect(d.interpretations).toBeUndefined();
    expect(record.mock.calls[0][0]).toEqual({
      type: 'system.error', component: 'cruxTaxonomyFeedback', level: 'warn',
      data: { event: 'bdi_enrichment_failed', cruxId: 'c2', label: 'L', error: 'BDI violation for safetyist: belief: blank or sentinel' },
    });
  });
  it('a camp that is missing from the reply is a violation naming it (the camps are checked in order accelerationist, safetyist, skeptic)', async () => {
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    expect(await enrichDraftWithBDI(draft(), 'c3', async () => JSON.stringify({ accelerationist: bdi('a'), safetyist: bdi('s') }))).toBe(false);
    expect(record.mock.calls[0][0].data.error).toBe('BDI violation for skeptic: not-object');
  });
  it('an unparseable reply fails with the parser message; a rejecting enrich function fails with its message', async () => {
    const record = vi.fn(); setGlobalRecorder({ record } as never);
    expect(await enrichDraftWithBDI(draft(), 'c4', async () => 'not json')).toBe(false);
    expect(await enrichDraftWithBDI(draft(), 'c5', async () => { throw new Error('model down'); })).toBe(false);
    expect(record.mock.calls[1][0].data.error).toBe('model down');
    expect(record.mock.calls[0][0].data.error).toMatch(/JSON/);
  });
});

describe('normalizeSteelmanTarget', () => {
  it.each([
    ['accelerationist', 'accelerationist'], ['safetyist', 'safetyist'], ['skeptic', 'skeptic'],
    ['Safetyist', 'safetyist'], ['the Skeptic', 'skeptic'], ["Accelerationist's", 'accelerationist'], ['the safetyist’s', 'safetyist'],
    ['prometheus', 'accelerationist'], ['Sentinel', 'safetyist'], ['CASSANDRA', 'skeptic'],
  ])('%s -> %s when the speaker is another camp', (raw, camp) => {
    const speaker = camp === 'accelerationist' ? 'skeptic' : 'accelerationist';
    expect(normalizeSteelmanTarget(raw, speaker)).toEqual({ target: camp });
  });
  it.each(['accelerationist', 'safetyist', 'skeptic'])('a %s steelmanning itself is rejected, by id and by persona name', (camp) => {
    expect(normalizeSteelmanTarget(camp, camp)).toEqual({ target: null, rejected: 'self_steelman' });
    const persona = { accelerationist: 'prometheus', safetyist: 'sentinel', skeptic: 'cassandra' }[camp] as string;
    expect(normalizeSteelmanTarget(persona, camp)).toEqual({ target: null, rejected: 'self_steelman' });
  });
  it('claim and document ids, other words and a user speaker: not a camp or a camp as usual', () => {
    for (const raw of ['AN-18', 'D-7', 'moderator', 'user', 'acc', 'accelerationists']) expect(normalizeSteelmanTarget(raw, 'safetyist')).toEqual({ target: null, rejected: 'not_a_camp' });
    expect(normalizeSteelmanTarget('skeptic', 'user')).toEqual({ target: 'skeptic' });
  });
  it('empty values are not a steelman and are not flagged', () => {
    for (const raw of [null, undefined, '', '  ', 'null', 'None']) expect(normalizeSteelmanTarget(raw, 'safetyist')).toEqual({ target: null });
  });
});
