// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3109: an answer of another topic is stored and shared with that topic's camps, and nothing else; the AI topic is unchanged.

import { describe, expect, it } from 'vitest';
import { BUILTIN_AI_CONTEXT } from '../topic/builtinContext.js';
import { inquiryToMarkdown, inquiryToPrintHtml } from './inquiryExport.js';
import { toPublicInquiryShare, PublicInquiryShareSchema } from './publicShare.js';
import { CampSchema, InquiryResultSchema, type InquiryResult } from './schema.js';
import { createInquirySchemas, inquiryCampSet, type InquiryTopic } from './topicSchemas.js';

const TIDAL: InquiryTopic & { camps: { key: string; prefix: string; label: string; color: string }[] } = {
  id: 'tidal-energy',
  campKeys: ['builders', 'stewards'],
  camps: [
    { key: 'builders', prefix: 'bld', label: 'Builders', color: '#111111' },
    { key: 'stewards', prefix: 'stw', label: 'Stewards', color: '#222222' },
  ],
};

function answer(camp: string, pov?: string): unknown {
  const node = { nodeId: `${camp}-beliefs-001`, label: 'A node', camp };
  const tag = pov === undefined ? undefined : { pov, tag: 'some-tag', mode: 'scope' };
  return {
    schemaVersion: 1,
    request: { question: 'Q?', fidelity: 'quick', ...(tag ? { tagSelection: tag } : {}) },
    campVerdicts: [{ camp, verdict: 'Yes.', nodes: [node] }],
    convergences: [{ claim: 'C', nodes: [node] }],
    evidenceLayers: [],
    unresolvedGaps: [],
    calibration: [],
    derivation: { fidelity: 'quick', models: {}, rounds: 1, callBudget: 1, ...(tag ? { tag: { ...tag, included: 1, excludedUntagged: 0 } } : {}) },
    grounding: { nodesByCamp: { [camp]: [node] }, campCoverage: { [camp]: { bestRawScore: 0.5, lowCoverage: false } } },
    singleRunCaveat: 'One run.',
  };
}

const tidal = createInquirySchemas(TIDAL);
const ai = createInquirySchemas(BUILTIN_AI_CONTEXT);

describe('inquiry schemas of a topic (t/3109)', () => {
  it("accepts the topic's camps through the result, share, community and payload schemas", () => {
    const result = tidal.parseResult(answer('bld', 'builders'));
    const share = tidal.toPublicShare(result);
    expect(share.grounding.nodesByCamp).toEqual({ bld: [{ label: 'A node', camp: 'bld' }] });
    expect(tidal.PublicShareRead.safeParse(share).success).toBe(true);
    const { schemaVersion, ...rest } = result;
    expect(tidal.Payload.safeParse({ result: { schemaVersion, ...rest } }).success).toBe(true);
  });

  it.each(['cc', 'acc', 'zzz'])('refuses the camp "%s" on a topic that does not declare it', (camp) => {
    const bad = answer(camp);
    expect(tidal.Result.safeParse(bad).success).toBe(false);
    expect(tidal.CommunityResult.safeParse(bad).success).toBe(false);
    expect(() => tidal.parseResult(bad)).toThrow(/schema validation/);
    expect(() => tidal.toPublicShare(bad as InquiryResult)).toThrow();
    const share = tidal.toPublicShare(answer('bld') as InquiryResult);
    const forged = { ...share, grounding: { nodesByCamp: { [camp]: [] } } };
    expect(tidal.PublicShare.safeParse(forged).success).toBe(false);
    expect(tidal.PublicShareRead.safeParse(forged).success).toBe(false);
  });

  it("refuses another topic's camp key in the tag selection, and an unknown tag on the request", () => {
    expect(tidal.Result.safeParse(answer('bld', 'accelerationist')).success).toBe(false);
    expect(tidal.Request.safeParse({ question: 'Q?', fidelity: 'quick', tagSelection: { pov: 'builders', tag: 'nope', mode: 'scope' } }).success).toBe(false);
  });

  it('keeps the share strict', () => {
    const share = tidal.toPublicShare(answer('stw') as InquiryResult);
    expect(tidal.PublicShare.safeParse({ ...share, debateId: 'x' }).success).toBe(false);
    expect(tidal.PublicShare.safeParse({ ...share, grounding: { nodesByCamp: { stw: [{ label: 'n', camp: 'stw', nodeId: 'stw-beliefs-001' }] } } }).success).toBe(false);
  });

  it('keeps cc for the AI topic only, and reads an AI answer as before', () => {
    expect([...inquiryCampSet(BUILTIN_AI_CONTEXT)].sort()).toEqual([...CampSchema.options].sort());
    expect([...inquiryCampSet(TIDAL)]).toEqual(['bld', 'stw']);
    const stored = answer('cc', 'safetyist');
    expect(ai.parseResult(stored)).toEqual(InquiryResultSchema.parse(stored));
    expect(ai.toPublicShare(stored as InquiryResult)).toEqual(toPublicInquiryShare(stored as InquiryResult));
    expect(PublicInquiryShareSchema.safeParse(ai.toPublicShare(stored as InquiryResult)).success).toBe(true);
  });

  it("labels and colours an export from the topic's camps; the AI export keeps its own", () => {
    const result = tidal.parseResult(answer('bld'));
    expect(inquiryToMarkdown(result, { camps: TIDAL.camps })).toContain('### Builders');
    expect(inquiryToPrintHtml(result, { camps: TIDAL.camps })).toContain('color: #111111');
    expect(inquiryToMarkdown(ai.parseResult(answer('cc')))).toContain('### Common Concerns');
  });
});
