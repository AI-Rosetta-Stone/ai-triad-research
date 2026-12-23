import { describe, expect, it, beforeEach } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../../topic/browser.js';
import { anIdsIn, buildTargetedClaimsBlock, withTargetedClaims } from './targetedClaims.js';
import { setGlobalRecorder } from '../../flight-recorder/index.js';
import { planStagePrompt, draftStagePrompt } from '../prompts.js';
import type { StagePromptInput } from '../prompts.js';

const claims: Record<string, { speaker: string; text: string }> = {
  'AN-41': { speaker: 'Skeptic', text: 'Licensing regimes entrench incumbents and slow safety research.' },
  'AN-7': { speaker: 'Accelerationist', text: 'Open weights make audits possible.' },
};
const lookup = (id: string) => claims[id];
const events: { level?: string; message?: string }[] = [];
beforeEach(() => { events.length = 0; setGlobalRecorder({ record: (e: never) => { events.push(e); } } as never); });

describe('anIdsIn (t/2853 E)', () => {
  it('reads brief an_ids and plan target_claims / move targets, deduplicated, AN ids only', () => {
    expect(anIdsIn(JSON.stringify({ a: [{ an_id: 'AN-41' }, { an_id: 'AN-41' }, { an_id: 'maybe' }] }), 'brief')).toEqual(['AN-41']);
    expect(anIdsIn(JSON.stringify({ target_claims: ['AN-7'], planned_moves: [{ move: 'X', target: 'AN-41' }, { move: 'Y' }] }), 'plan')).toEqual(['AN-7', 'AN-41']);
  });
  it('WARNs on JSON that does not parse', () => {
    expect(anIdsIn('{oops', 'plan')).toEqual([]);
    expect(events.some(e => e.level === 'warn' && e.message?.includes('did not parse'))).toBe(true);
  });
});

describe('buildTargetedClaimsBlock (t/2853 E)', () => {
  it('quotes each claim verbatim with its speaker', () => {
    const b = buildTargetedClaimsBlock(['AN-41'], lookup, 1200);
    expect(b).toContain('AN-41 (Skeptic): "Licensing regimes entrench incumbents and slow safety research."');
  });
  it('WARNs and skips an id the network does not hold', () => {
    const b = buildTargetedClaimsBlock(['AN-99', 'AN-7'], lookup, 1200);
    expect(b).toContain('AN-7');
    expect(b).not.toContain('AN-99');
    expect(events.some(e => e.level === 'warn' && e.message?.includes('AN-99'))).toBe(true);
  });
  it('truncates per claim to keep inside the cap', () => {
    const long = { 'AN-1': { speaker: 'A', text: 'x'.repeat(2000) }, 'AN-2': { speaker: 'B', text: 'y'.repeat(2000) } };
    const b = buildTargetedClaimsBlock(['AN-1', 'AN-2'], id => long[id as keyof typeof long], 1200);
    expect(b.length).toBeLessThanOrEqual(1200);
    expect(b).toContain('…');
  });
  it('is empty when nothing is found', () => {
    expect(buildTargetedClaimsBlock([], lookup, 1200)).toBe('');
  });
});

describe('withTargetedClaims (t/2853 E)', () => {
  const base = { label: 'Accelerationist', pov: 'accelerationist', personality: 'p', topic: 't', taxonomyContext: 'TX', recentTranscript: '', focusPoint: '', addressing: 'general', soul: {} as never, camps: BUILTIN_AI_CONTEXT } as unknown as StagePromptInput;
  it('leaves the input alone with no lookup or no ids', () => {
    expect(withTargetedClaims(base, JSON.stringify({ target_claims: ['AN-41'] }), 'plan')).toBe(base);
    expect(withTargetedClaims({ ...base, anClaimLookup: lookup } as StagePromptInput, '{}', 'plan')).toEqual({ ...base, anClaimLookup: lookup });
  });
  it('puts the block after the brief in the plan prompt and after the plan in the draft prompt', () => {
    const withLookup = { ...base, anClaimLookup: lookup } as StagePromptInput;
    const forPlan = withTargetedClaims(withLookup, JSON.stringify({ x: { an_id: 'AN-41' } }), 'brief');
    expect(planStagePrompt(forPlan, '{"brief":1}')).toContain('{"brief":1}\n\n=== TARGETED CLAIMS');
    const forDraft = withTargetedClaims(withLookup, JSON.stringify({ target_claims: ['AN-41'] }), 'plan');
    expect(draftStagePrompt(forDraft, '{}', '{"plan":1}')).toContain('{"plan":1}\n\n=== TARGETED CLAIMS');
  });
});
