// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2328, t/2331: the evidence stage on the ENVELOPE path, the default (aiAdapter.ts: generate is on unless DEBATE_ENVELOPE=0).
// Every other evidence test injects a plan that already has target_nodes, which is why they all passed while the envelope plan prompt
// never asked for them and the stage never fired. Here the model is a stand-in that answers as asked: it returns target_nodes only if
// the plan prompt it was sent contains the field, so the test fails if the prompt stops asking.

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));

import { runTurnPipeline } from '../turnPipeline.js';
import { flattenEnvelope } from '../cacheTypes.js';
import type { SourceEvidenceIndex } from '../evidenceFromSummaries.js';
import { makeBaseInput, makeGenerate, VALID_BRIEF, VALID_PLAN, SPECIFIC_DRAFT, VALID_CITE } from './__tests__/testHarness.js';

const NODE = 'acc-beliefs-001';
const INDEX: SourceEvidenceIndex = {
  [NODE]: {
    facts: [{ claim: 'Training compute doubled every six months between 2018 and 2023', label: 'F1', doc_id: 'doc-a', specificity: 'precise' }],
    keyPoints: [{ stance: 'supports', pov: 'accelerationist', point: 'Openness speeds diffusion of safety tooling', verbatim: 'verbatim 1', doc_id: 'doc-a' }],
  },
} as unknown as SourceEvidenceIndex;
const TITLES = { 'doc-a': 'Alpha Report' } as never;

type Req = { envelope: Parameters<typeof flattenEnvelope>[0] };

/** An envelope generate that answers each stage; the plan carries target_nodes only when the plan prompt asked for them. */
function compliantModel() {
  const sent: { label: string; text: string }[] = [];
  const env = vi.fn(async (req: Req, label: string) => {
    const text = flattenEnvelope(req.envelope);
    sent.push({ label, text });
    let body: unknown = {};
    if (label.endsWith(' brief')) body = VALID_BRIEF;
    else if (label.endsWith(' plan')) body = { ...VALID_PLAN, ...(text.includes('target_nodes') ? { target_nodes: [NODE] } : { target_nodes: undefined }) };
    else if (label.endsWith(' draft')) body = SPECIFIC_DRAFT;
    else if (label.endsWith(' cite')) body = VALID_CITE;
    return { text: JSON.stringify(body), usage: { inputTokens: 1, outputTokens: 1 } };
  });
  return { env, sent };
}

const knownIds = { availablePovNodeIds: [NODE] };

beforeEach(() => { vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'warn').mockImplementation(() => undefined); });

describe('evidence stage on the default envelope path (t/2328)', () => {
  it('with planTargetNodes on, the plan prompt asks for target_nodes, the stage retrieves, and the evidence reaches the draft prompt', async () => {
    const { env, sent } = compliantModel();
    const result = await runTurnPipeline(
      makeBaseInput({ ...knownIds, planTargetNodes: true, sourceEvidenceIndex: INDEX, docTitles: TITLES }), makeGenerate(), undefined, env as never,
    );
    expect(sent.find((s) => s.label.endsWith(' plan'))?.text).toContain('target_nodes');
    expect(result.stage_diagnostics.some((d) => d.stage === 'evidence')).toBe(true);
    expect(result.evidenceBlock).toContain('AVAILABLE SOURCE EVIDENCE');
    expect(sent.find((s) => s.label.endsWith(' draft'))?.text).toContain('AVAILABLE SOURCE EVIDENCE');
    expect(sent.find((s) => s.label.endsWith(' draft'))?.text).toContain('Alpha Report');
  });

  it('with the option off (the default) the plan prompt does not ask for target_nodes and no evidence is retrieved: the behaviour t/2328 found', async () => {
    const { env, sent } = compliantModel();
    const result = await runTurnPipeline(makeBaseInput({ ...knownIds, sourceEvidenceIndex: INDEX, docTitles: TITLES }), makeGenerate(), undefined, env as never);
    expect(sent.find((s) => s.label.endsWith(' plan'))?.text).not.toContain('target_nodes');
    expect(result.stage_diagnostics.some((d) => d.stage === 'evidence')).toBe(false);
    expect(sent.find((s) => s.label.endsWith(' draft'))?.text).not.toContain('AVAILABLE SOURCE EVIDENCE');
  });

  it('a made-up id the model returns is dropped, so no evidence is fetched for it', async () => {
    const env = vi.fn(async (req: Req, label: string) => {
      const body = label.endsWith(' brief') ? VALID_BRIEF : label.endsWith(' plan') ? { ...VALID_PLAN, target_nodes: ['acc-beliefs-999'] } : label.endsWith(' draft') ? SPECIFIC_DRAFT : VALID_CITE;
      void req;
      return { text: JSON.stringify(body), usage: { inputTokens: 1, outputTokens: 1 } };
    });
    const result = await runTurnPipeline(makeBaseInput({ ...knownIds, planTargetNodes: true, sourceEvidenceIndex: INDEX, docTitles: TITLES }), makeGenerate(), undefined, env as never);
    expect(result.stage_diagnostics.some((d) => d.stage === 'evidence')).toBe(false);
  });
});
