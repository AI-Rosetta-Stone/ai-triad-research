// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2790: under a topic with other camps (the orchard-trade fixture shape) the Search panel's perspective filter lists the topic's camps and no AI camp, and a by-meaning result
// is kept or dropped by the camp its node id names under THIS topic: a Broker filter keeps brk- nodes, a Grower filter keeps grw- nodes (the first camp's own nodes were missing).

import { describe, it, expect, vi } from 'vitest';
import { createRef } from 'react';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { TaxonomyInputArea, matchesSemanticFilters } from './SearchPanel';

function orchard() {
  const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
  manifest.topic = { ...manifest.topic, id: 'orchard-trade' };
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: ['grower', 'broker', 'critic'][i], prefix: ['grw', 'brk', 'crt'][i], label: ['Grower', 'Broker', 'Critic'][i] })) as TopicManifest['camps'];
  return createTopicContext(manifest, { packRoot: '<test>' });
}

type Props = Parameters<typeof TaxonomyInputArea>[0];
const props = (): Props => ({
  inputRef: createRef<HTMLInputElement>(), findQuery: '', setFindQuery: vi.fn(), isSemantic: false, runSemanticSearch: vi.fn().mockResolvedValue(undefined),
  findMode: 'wildcard', setFindMode: vi.fn(), isOnline: true, povFilter: 'all', setPovFilter: vi.fn(), bdiFilter: 'all', setBdiFilter: vi.fn(), mode: 'taxonomy',
} as Props);

describe('Search panel under a topic with other camps (t/2790)', () => {
  it("the perspective filter lists the topic's camps and no AI camp", () => {
    renderWithTopic(<TaxonomyInputArea {...props()} />, orchard());
    const labels = Array.from(document.querySelectorAll('select.search-panel-pov-filter')[0].querySelectorAll('option')).map((o) => o.textContent);
    expect(labels).toEqual(['All perspectives', 'Grower', 'Broker', 'Critic', 'Situations', 'Conflicts']);
  });

  it('the AI topic still lists its three camps', () => {
    renderWithTopic(<TaxonomyInputArea {...props()} />, BUILTIN_AI_CONTEXT);
    const labels = Array.from(document.querySelectorAll('select.search-panel-pov-filter')[0].querySelectorAll('option')).map((o) => o.textContent);
    expect(labels).toEqual(['All perspectives', 'Accelerationist', 'Safetyist', 'Skeptic', 'Situations', 'Conflicts']);
  });

  const base = { showAllTypes: false, isPovTab: true, isSituationsTab: false, isConflictsTab: false, bdiFilter: 'all' as const };

  it("a camp filter keeps that camp's nodes (including the FIRST camp's) and drops the others", () => {
    const topic = orchard();
    expect(matchesSemanticFilters({ id: 'grw-beliefs-001' }, { ...base, topic, povFilter: 'grower' })).toBe(true);
    expect(matchesSemanticFilters({ id: 'brk-beliefs-001' }, { ...base, topic, povFilter: 'grower' })).toBe(false);
    expect(matchesSemanticFilters({ id: 'brk-beliefs-001' }, { ...base, topic, povFilter: 'broker' })).toBe(true);
    expect(matchesSemanticFilters({ id: 'crt-desires-002' }, { ...base, topic, povFilter: 'broker' })).toBe(false);
  });

  it('the AI topic keeps its own filtering', () => {
    expect(matchesSemanticFilters({ id: 'saf-beliefs-001' }, { ...base, topic: BUILTIN_AI_CONTEXT, povFilter: 'safetyist' })).toBe(true);
    expect(matchesSemanticFilters({ id: 'acc-beliefs-001' }, { ...base, topic: BUILTIN_AI_CONTEXT, povFilter: 'safetyist' })).toBe(false);
  });
});
