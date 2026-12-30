// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../embeddings/onnxEmbedding.js', () => ({ computeEmbeddings: vi.fn(async (texts: string[]) => texts.map(() => [1, 0])) }));

import { BUILTIN_AI_CONTEXT } from '../../topic/builtinContext.js';
import { POVER_INFO } from '../poverInfo.js';
import type { TopicTaxonomy } from '../taxonomyLoader.js';
import { assertDraftCompany, draftCamps, draftGrounding } from './host.js';
import { localNodeSelection } from './nodeSelection.js';

const soulFor = (camp: string) => POVER_INFO[camp as keyof typeof POVER_INFO];
const node = (id: string, label: string) => ({ id, label, category: 'Beliefs', description: `About ${label}.`, parent_id: null, children: [] });

describe('draft host', () => {
  it('gives each camp of the topic its viewpoint sentence and soul', () => {
    const camps = draftCamps(BUILTIN_AI_CONTEXT, soulFor);
    expect(camps.map(c => c.id)).toEqual(['accelerationist', 'safetyist', 'skeptic']);
    expect(camps[1].viewpoint).toContain('safeguards, verification and human control');
    expect(camps[1].soul.value_hierarchy).toBe(POVER_INFO.safetyist.value_hierarchy);
  });

  it('selects once per camp and text, lays the nodes out, and retries a selection that failed', async () => {
    let fail = true;
    const select = vi.fn(async () => {
      if (fail) { fail = false; throw new Error('down'); }
      return { povNodes: [node('saf-beliefs-001', 'Oversight')], situationNodes: [] } as never;
    });
    const grounding = draftGrounding(BUILTIN_AI_CONTEXT, select);
    await expect(grounding('safetyist', 'a part')).rejects.toThrow('down');
    expect(await grounding('safetyist', 'a part')).toContain('saf-beliefs-001');
    await grounding('safetyist', 'a part');
    await grounding('safetyist', 'another part');
    expect(select).toHaveBeenCalledTimes(3);
  });

  it('refuses a company the author did not keep', () => {
    const test = { parts: [], agenda: [], ai_companies: { run: 'gemini' as const, check: 'claude' as const } };
    expect(() => assertDraftCompany(test, 'gemini')).not.toThrow();
    expect(() => assertDraftCompany(test, 'claude')).toThrow(/kept only gemini/);
    expect(() => assertDraftCompany({ parts: [], agenda: [] }, 'claude')).not.toThrow();
  });

  it('picks the camp\'s own nodes with embeddings made on this machine', async () => {
    const taxonomy = {
      safetyist: { nodes: [node('saf-beliefs-001', 'Oversight')] },
      accelerationist: { nodes: [node('acc-beliefs-001', 'Speed')] },
      situations: { nodes: [] },
      policyRegistry: [{ id: 'pol-001', action: 'Old', status: 'merged' }],
      embeddings: {},
    } as unknown as TopicTaxonomy;
    const ctx = await localNodeSelection(BUILTIN_AI_CONTEXT, taxonomy, soulFor)('safetyist', 'a part');
    expect(ctx.povNodes.map(n => n.id)).toEqual(['saf-beliefs-001']);
    expect(ctx.policyRegistry).toEqual([]);
  });
});
