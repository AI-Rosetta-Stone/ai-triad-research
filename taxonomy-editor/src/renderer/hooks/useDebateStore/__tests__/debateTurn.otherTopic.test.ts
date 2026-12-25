// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3347: a real question turn on a topic with other camps: an @-mention names that topic's camp, and the debater's prompt carries the other camps' views.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import { bindDocumentPersonas, resetDocumentPersonasForTests } from '../../../topic/personas';
import { POVER_INFO } from '@lib/debate/poverInfo';

const prompts = vi.hoisted(() => [] as string[]);
vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => true, setActiveDebateId: vi.fn() }));
vi.mock('../shared/generation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/generation')>()),
  generateTextWithProgress: vi.fn(async (prompt: string) => { prompts.push(prompt); return { text: '{"statement":"An answer.","taxonomy_refs":[]}' }; }),
  summarizeTranscriptEntry: vi.fn(async () => {}),
}));

import { useDebateStore } from '../../useDebateStore';

const SEATS = ['builder', 'steward', 'witness'];
const PREFIXES = ['bld', 'stw', 'wit'];

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: SEATS[i], label: SEATS[i][0].toUpperCase() + SEATS[i].slice(1), prefix: PREFIXES[i], taxonomyFile: `${SEATS[i]}.json` }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

const node = (prefix: string) => ({ id: `${prefix}-beliefs-001`, label: `${prefix} node`, description: 'A claim about tidal turbines.', category: 'Beliefs' });
const interpretation = (text: string) => ({ belief: text, desire: text, intention: text, summary: text });

describe('a question turn on another topic (t/3347)', () => {
  const taxonomyBefore = useTaxonomyStore.getState();
  const debateBefore = useDebateStore.getState();

  beforeEach(() => {
    prompts.length = 0;
    resetDocumentTopicForTests();
    bindDocumentTopic(otherTopic());
    const persona = (key: string) => ({ ...POVER_INFO.accelerationist, label: key, pov: key, personality: `the ${key}` });
    bindDocumentPersonas({ kind: 'topic', isBuiltin: false, campKeys: SEATS, answer: { personas: { defaults: Object.fromEntries(SEATS.map(k => [k, persona(k)])), variants: {} } } as never });
    useTaxonomyStore.setState({
      campKeys: SEATS,
      ...Object.fromEntries(SEATS.map((key, i) => [key, { nodes: [node(PREFIXES[i])] }])),
      situations: { nodes: [{ id: 'sit-001', label: 'Turbines in the estuary', description: 'Turbines are planned in the estuary.', interpretations: Object.fromEntries(SEATS.map(s => [s, interpretation(`${s} reading of the estuary`)])) }] },
      edgesFile: { edges: [] },
    } as never);
    useDebateStore.setState({
      activeDebate: { id: 'd1', topic: { final: 'Tidal turbines in the estuary' }, active_povers: SEATS, user_is_pover: false, transcript: [], context_summaries: [], commitments: {} } as never,
      saveDebate: vi.fn(async () => {}),
    } as never);
  });
  afterEach(() => { useDebateStore.setState(debateBefore, true); useTaxonomyStore.setState(taxonomyBefore, true); resetDocumentPersonasForTests(); resetDocumentTopicForTests(); });

  it('asks only the mentioned camp, and shows it how the other camps see the situation', async () => {
    await useDebateStore.getState().askQuestion('@steward what about the fish?');

    const transcript = useDebateStore.getState().activeDebate!.transcript;
    expect(transcript[0]).toMatchObject({ type: 'question', addressing: 'steward' });
    expect(transcript.filter(e => e.type === 'statement').map(e => e.speaker)).toEqual(['steward']);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('builder reading of the estuary');
    expect(prompts[0]).toContain('witness reading of the estuary');
    expect(prompts[0]).not.toContain('Accelerationist');
  });
});
