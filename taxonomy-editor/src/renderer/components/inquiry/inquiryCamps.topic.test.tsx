// @vitest-environment jsdom
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3116: an answer is shown under the open topic's camp names; the AI topic keeps its own, 'Cross-Cutting' included.

import { describe, it, expect } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { createPageTopicContext, toPublicTopic, BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { TopicProvider } from '../../topic/TopicProvider';
import { useInquiryCamps } from './useInquiryCamps';

const campsOn = (topic: typeof BUILTIN_AI_CONTEXT) =>
  renderHook(() => useInquiryCamps(), { wrapper: ({ children }: { children: ReactNode }) => <TopicProvider topic={topic}>{children}</TopicProvider> }).result.current;

describe('useInquiryCamps', () => {
  it('names the open topic’s camps and passes them to an export', () => {
    const served = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Record<string, unknown>[] };
    served.id = 'tidal-power';
    served.camps[1] = { ...served.camps[1], key: 'steward', prefix: 'stw', label: 'Steward', shortLabel: 'Stw', cssVar: '--color-stw', nodePrefix: 'stw-' };
    const topic = createPageTopicContext('tidal-power', served, { warn: () => {} });
    const camps = campsOn(topic);
    expect(camps.campLabel('stw')).toBe('Steward');
    expect(camps.campLabel('saf')).toBe('saf'); // never an AI name for a camp this topic lacks
    expect(camps.exportCamps).toBe(topic.camps);
  });

  it('leaves the AI topic as it was', () => {
    const camps = campsOn(BUILTIN_AI_CONTEXT);
    expect(['acc', 'saf', 'skp', 'cc'].map(camps.campLabel)).toEqual(['Accelerationist', 'Safetyist', 'Skeptic', 'Cross-Cutting']);
    expect(camps.exportCamps).toBeUndefined();
  });
});
