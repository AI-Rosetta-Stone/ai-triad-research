// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1967 slice 2a (RefactorerComplex gate p/396#130): the probing prompt lists the taxonomy nodes no turn has referenced yet, from EVERY camp, up to the cap.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));

import { runProbingQuestions } from './probingQuestions.js';
import { PROBING_UNREFERENCED_NODES_CAP } from '../../debateConfig.js';
import type { DebateEngineInternals } from '../internals.js';
import { BUILTIN_AI_CONTEXT } from '../../../topic/browser.js';

const node = (id: string) => ({ id, label: `label ${id}`, description: `description of ${id}`, category: 'Beliefs' });

function engineWith(taxonomy: unknown, referenced: string[]) {
  const prompts: string[] = [];
  const entries: unknown[] = [];
  const engine = {
    taxonomy,
    config: {},
    progress: () => undefined,
    warn: () => undefined,
    generate: async (prompt: string) => { prompts.push(prompt); return JSON.stringify({ questions: [{ text: 'Why?', targets: ['safetyist'] }] }); },
    addEntry: (e: unknown) => { entries.push(e); return e; },
    topic: BUILTIN_AI_CONTEXT,
    session: {
      id: 'd1', topic: { final: 'Licensing' }, context_summaries: [],
      transcript: [{ speaker: 'safetyist', type: 'statement', content: 'x', taxonomy_refs: referenced.map(node_id => ({ node_id })) }],
    },
  } as unknown as DebateEngineInternals;
  return { engine, prompts, entries };
}

describe('runProbingQuestions unreferenced nodes (t/1967 slice 2a)', () => {
  const legacy = {
    accelerationist: { nodes: [node('acc-beliefs-001'), node('acc-beliefs-002')] },
    safetyist: { nodes: [node('saf-beliefs-001')] },
    skeptic: { nodes: [node('skp-beliefs-001')] },
  };

  it('lists the nodes of every camp that no turn referenced, and leaves out the referenced ones', async () => {
    const { engine, prompts } = engineWith(legacy, ['acc-beliefs-002', 'saf-beliefs-001']);
    await runProbingQuestions(engine, 3);
    expect(prompts[0]).toContain('[acc-beliefs-001] label acc-beliefs-001');
    expect(prompts[0]).toContain('[skp-beliefs-001] label skp-beliefs-001');
    expect(prompts[0]).not.toContain('[acc-beliefs-002]');
    expect(prompts[0]).not.toContain('[saf-beliefs-001]');
  });

  it('stops at the cap', async () => {
    const many = { accelerationist: { nodes: Array.from({ length: PROBING_UNREFERENCED_NODES_CAP + 5 }, (_, i) => node(`acc-beliefs-${String(i).padStart(3, '0')}`)) }, safetyist: { nodes: [] }, skeptic: { nodes: [] } };
    const { engine, prompts } = engineWith(many, []);
    await runProbingQuestions(engine, 3);
    const listed = prompts[0].split('\n').filter(l => l.startsWith('[acc-beliefs-'));
    expect(listed).toHaveLength(PROBING_UNREFERENCED_NODES_CAP);
  });

  it('reads a topic-shaped taxonomy the same way, and records the questions as a probing entry', async () => {
    const topic = { camps: { a: { nodes: [node('a-beliefs-001')] }, b: { nodes: [node('b-beliefs-001')] } } };
    const { engine, prompts, entries } = engineWith(topic, []);
    await runProbingQuestions(engine, 2);
    expect(prompts[0]).toContain('[a-beliefs-001]');
    expect(prompts[0]).toContain('[b-beliefs-001]');
    expect(entries).toHaveLength(1);
    expect((entries[0] as { type: string }).type).toBe('probing');
  });
});
