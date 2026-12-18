// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2277 refactor 4 (#7869), Quality's seam pins (p/375#149, TL condition p/374#292): what runTurnPipeline hands the post-draft
// steps and what they hand back. The citation bank stage is wrapped so a test can give it a build time and a path, because the
// real stage always reports 'bank-scrub' (Path B is future work) and its build time is usually 0 ms. Passes on main's original
// post-draft code as well as on the split.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  bank: null as null | { citationBankBuildTime: number; citationPathUsed: 'tool-calling' | 'bank-scrub' },
}));
vi.mock('../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));
vi.mock('./readabilityEditPass.js', () => ({
  runReadabilityEditPass: vi.fn(async (statement: string) => ({ statement, editing_meta: { edited: false } })),
}));
vi.mock('./stage-evidence.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./stage-evidence.js')>();
  return {
    ...real,
    buildCitationBankStage: (...args: Parameters<typeof real.buildCitationBankStage>) => {
      const out = real.buildCitationBankStage(...args);
      return h.bank ? { ...out, ...h.bank } : out;
    },
  };
});

import { runTurnPipeline } from '../turnPipeline.js';
import type { TurnPipelineInput, StageGenerateFn, StageProgressFn } from '../turnPipeline.js';
import type { SourceEvidenceIndex } from '../evidenceFromSummaries.js';
import { makeBaseInput as harnessBaseInput, makeGenerate, VALID_PLAN, SPECIFIC_DRAFT } from './__tests__/testHarness.js';

const NODE = 'acc-beliefs-001';
const INDEX: SourceEvidenceIndex = {
  [NODE]: {
    facts: [{ claim: 'Training compute doubled every six months between 2018 and 2023', label: 'F', doc_id: 'alpha-report-2024', specificity: 'precise' }],
    keyPoints: [],
  },
} as unknown as SourceEvidenceIndex;
const TITLES = { 'alpha-report-2024': 'Alpha Report' } as unknown as TurnPipelineInput['docTitles'];

const makeInput = (): TurnPipelineInput => harnessBaseInput({ availablePovNodeIds: [NODE, 'acc-desires-002'], sourceEvidenceIndex: INDEX, docTitles: TITLES });
function gen(): StageGenerateFn {
  const base = makeGenerate([['plan', JSON.stringify({ ...VALID_PLAN, target_nodes: [NODE] })]]);
  return vi.fn(async (prompt: string, model: string, options: unknown, label: string) => {
    if (label.endsWith(' draft')) return JSON.stringify({ ...SPECIFIC_DRAFT, statement: 'The Alpha Report backs proportionate rules.' });
    return (base as unknown as (...a: unknown[]) => Promise<string>)(prompt, model, options, label);
  }) as unknown as StageGenerateFn;
}
const citationResolution = (r: Awaited<ReturnType<typeof runTurnPipeline>>) =>
  [...r.stage_diagnostics].reverse().find((d) => d.stage === 'draft')!.citation_resolution as unknown as Record<string, unknown>;

beforeEach(() => {
  h.bank = null;
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('runTurnPipeline post-draft seam: the citation bank facts handed to the post-draft steps', () => {
  it('the bank stage\'s path reaches citation_resolution.path', async () => {
    h.bank = { citationBankBuildTime: 0, citationPathUsed: 'tool-calling' };
    expect(citationResolution(await runTurnPipeline(makeInput(), gen())).path).toBe('tool-calling');
  });

  it('the bank stage\'s build time is part of citation_resolution.resolution_time_ms', async () => {
    h.bank = { citationBankBuildTime: 5000, citationPathUsed: 'bank-scrub' };
    const ms = citationResolution(await runTurnPipeline(makeInput(), gen())).resolution_time_ms as number;
    expect(ms).toBeGreaterThanOrEqual(5000);
    expect(ms).toBeLessThan(5000 + 60_000);
  });
});

describe('runTurnPipeline post-draft seam: the progress step', () => {
  it('postDraft reports the step after DRAFT\'s, and the next stage the one after that', async () => {
    const calls: Array<{ stage: string; meta?: { step: number; total: number } }> = [];
    const onProgress: StageProgressFn = (stage, _message, meta) => { calls.push({ stage, meta: meta as { step: number; total: number } | undefined }); };
    await runTurnPipeline(makeInput(), gen(), onProgress);
    const stepped = calls.filter((c) => c.meta);
    const i = stepped.findIndex((c) => c.stage === 'postDraft');
    expect(i).toBeGreaterThan(0);
    expect(stepped[i - 1].stage).toBe('draft');
    expect(stepped[i].meta!.step).toBe(stepped[i - 1].meta!.step + 1);
    expect(stepped[i + 1].meta!.step).toBe(stepped[i].meta!.step + 1);
    expect(stepped[i].meta!.total).toBe(stepped[i - 1].meta!.total);
  });
});
