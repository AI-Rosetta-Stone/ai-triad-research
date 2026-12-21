// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2654 regression (Shared Lib review 6441835765 on #8070): the readability edit pass commits
// the edited body BEFORE the still-misses-target WARN is recorded. Pre-refactor generate.ts
// assigned the selected edit to the outer `finalBody` before that warning, so a recorder that
// threw there left the EDITED body on the completed member. The catch path must reproduce that:
// body = whatever the holder reached at throw time, not the pre-edit original.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../embeddings/onnxEmbedding.js', () => ({ computeEmbedding: async () => [1, 0, 0] }));
vi.mock('../debate/taxonomyLoader.js', () => ({
  loadTaxonomy: () => ({
    accelerationist: { nodes: [{ id: 'acc-bel-001', category: 'Belief', label: 'l', description: 'd', parent_id: null, children: [] }] },
    safetyist: { nodes: [{ id: 'saf-bel-001', category: 'Belief', label: 'l', description: 'd', parent_id: null, children: [] }] },
    skeptic: { nodes: [] },
    situations: { nodes: [] },
    embeddings: {},
  }),
}));
vi.mock('../debate/taxonomyRelevance.js', () => ({
  scoreNodeRelevance: () => new Map(),
  selectRelevantNodes: (nodes: { id: string }[]) => nodes.map(node => ({ node, score: 0.9 })),
  selectRelevantSituationNodes: () => [],
}));
vi.mock('./outletBands.js', () => ({ resolveOutletBand: () => ({ words: 800, guidance: 'g' }) }));
vi.mock('./promptLoader.js', () => ({
  loadAndAssemblePrompt: () => ({ system: 'SYS', user: 'USER' }),
  assembleSourceBriefPrompt: () => 'P:source-brief',
  assembleCoherenceJudgePrompt: (_d: string, body: string) => `P:judge:${body}`,
  assembleCoherenceRewritePrompt: () => 'P:rewrite',
  assembleReadabilityEditPrompt: () => 'P:edit',
  assembleReflectionPrompt: () => 'P:reflection',
}));
vi.mock('./coherenceCheck.js', () => ({
  COHERENCE_JUDGE_SCHEMA: {},
  normalizeJudgeResult: (r: { checks?: unknown[] }) => r.checks ?? [],
  validFlags: (checks: unknown[]) => checks,
  buildCoherenceViolationsText: () => 'violations',
}));
vi.mock('./readabilityMeasure.js', async (orig) => ({
  ...(await orig<typeof import('./readabilityMeasure.js')>()),
  needsEdit: () => true,
}));

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { generateOpEdSet } from './generate.js';
import type { PovKey } from '../debate/types.js';
import type { OpEdSet } from './types.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const BODY = 'The original body has enough words to survive the collapse guard in the edit pass.';
// One very long sentence: it misses the readability targets (sentence length and FK grade), which
// is what makes the still-misses-target WARN fire — the exact warning the throwing recorder rejects.
const EDITED = 'The edited body has enough words to survive the collapse guard in the edit pass, and it carries one very long single sentence with many clauses so that the sentence-length target is exceeded and the still-misses-target warning fires while the recorder throws exactly once.';
const ESSAY = JSON.stringify({ headline: 'H', subtitle: 'S', body_markdown: BODY, word_count: 15 });
const MISS_WARN = 'still misses target';

function answer(prompt: string): string {
  if (prompt === 'SYS\n\n---\n\nUSER') return ESSAY;
  if (prompt.startsWith('P:judge:')) return JSON.stringify({ checks: [] });
  if (prompt === 'P:edit') return JSON.stringify({ body_markdown: EDITED });
  if (prompt === 'P:reflection') return JSON.stringify({ grounding_usage: [], claims: [{ text: 'c', paragraph: 1 }] });
  throw new Error(`unexpected prompt: ${prompt.slice(0, 40)}`);
}

async function run(record: (e: { level?: string; message?: string }) => void): Promise<OpEdSet> {
  const req = {
    set_id: 's1', topic: 'AI policy',
    params: { model: 'test-model', wordCount: 800, outlet: 'nyt', newsHook: 'hook', thesis: '' } as never,
    povs: ['accelerationist'] as PovKey[],
  };
  const deps = {
    adapter: { generateText: async (p: string) => answer(p) } as never,
    promptsDir: join(REPO_ROOT, 'lib', 'oped', 'prompts'),
    repoRoot: REPO_ROOT,
    recorder: { record } as never,
  };
  let set: OpEdSet | undefined;
  for await (const ev of generateOpEdSet(req, deps)) if (ev.type === 'complete') set = ev.set;
  return set!;
}

describe('readability edit-pass recorder throw (Shared Lib review 6441835765)', () => {
  it('control: a recorder that never throws keeps the edited body and records the miss warning', async () => {
    const warns: string[] = [];
    const set = await run(e => { if (e.level === 'warn') warns.push(String(e.message)); });
    expect(set.opeds[0].body).toContain('The edited body');
    expect(warns.some(w => w.includes(MISS_WARN))).toBe(true);
  });

  it('a recorder that throws once on the miss warning leaves the EDITED body on the member', async () => {
    const warns: string[] = [];
    let threw = false;
    const set = await run(e => {
      if (e.level === 'warn') {
        const m = String(e.message);
        if (m.includes(MISS_WARN) && !threw) { threw = true; throw new Error('recorder down'); }
        warns.push(m);
      }
    });
    expect(threw).toBe(true); // the miss warning really fired and really threw
    expect(warns.some(w => w.includes(MISS_WARN))).toBe(false); // it threw before being recorded
    expect(warns.some(w => w.includes('Op-ed edit pass failed'))).toBe(true); // the error warning recorded fine
    expect(set.opeds[0].body).toContain('The edited body'); // the edit survived the throw
  });
});
