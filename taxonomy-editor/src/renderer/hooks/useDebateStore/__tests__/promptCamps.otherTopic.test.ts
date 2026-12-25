// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3338: on another topic a debater is shown how that topic's other camps see a situation; the AI topic's prompt is as it was.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { bindDocumentTopic, resetDocumentTopicForTests } from '../../../topic/documentTopic';
import { formatTaxonomyContext } from '../../../utils/taxonomyContext';
import { runNarrativeVoicing } from '../shared/narrativeVoicing';

const h = vi.hoisted(() => ({ generateText: vi.fn(async () => ({ text: '{}' })), situations: [] as unknown[] }));
vi.mock('@bridge', () => ({ api: { generateText: h.generateText, onGenerateTextProgress: () => () => {} }, isElectronMode: () => true, setActiveDebateId: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../shared/taxonomyContext', async (original) => ({
  ...await original<object>(),
  getRelevantTaxonomyContext: vi.fn(async () => ({ povNodes: [], situationNodes: h.situations })),
}));

const SEATS = ['builder', 'steward', 'witness'];
const situation = (keys: string[]) => ({ id: 'sit-001', label: 'a situation', description: 'd', parent_id: null, interpretations: Object.fromEntries(keys.map(k => [k, `how ${k} sees it`])) });

function otherTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Array<{ key: string; label: string; prefix: string; taxonomyFile: string }> };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: SEATS[i], label: SEATS[i], prefix: ['bld', 'stw', 'wit'][i], taxonomyFile: `${SEATS[i]}.json` }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

async function promptSent(seat: string): Promise<string> {
  h.generateText.mockClear();
  const debate = { narrative_voicing_enabled: true, active_povers: [seat], topic: { final: 'Build it?' }, transcript: [] };
  await runNarrativeVoicing((() => ({ activeDebate: debate, saveDebate: vi.fn() })) as never, vi.fn() as never, vi.fn() as never, 'model');
  return String((h.generateText.mock.calls[0] as unknown[])[0]);
}

afterEach(() => resetDocumentTopicForTests());

describe('the camps a debate prompt knows (t/3338)', () => {
  it('shows the other camps’ views on another topic', async () => {
    resetDocumentTopicForTests();
    bindDocumentTopic(otherTopic());
    h.situations = [situation(SEATS)];
    const prompt = await promptSent('builder');
    expect(prompt).toContain('how steward sees it');
    expect(prompt).toContain('how witness sees it');
  });

  it('leaves the AI topic’s block as it was without camps', () => {
    const ctx = { povNodes: [], situationNodes: [situation(['accelerationist', 'safetyist', 'skeptic'])] } as never;
    expect(formatTaxonomyContext(ctx, 'safetyist', undefined, { camps: BUILTIN_AI_CONTEXT })).toBe(formatTaxonomyContext(ctx, 'safetyist'));
  });
});
