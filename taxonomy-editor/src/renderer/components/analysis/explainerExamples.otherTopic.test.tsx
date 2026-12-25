// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3360: the fallacy help shows the open topic's own example, or none. The AI topic keeps the example from the code.

import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { FALLACY_CATALOG } from '../../data/fallacyInfo';

vi.mock('@bridge', () => ({ api: { openExternal: vi.fn() } }));
vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = () => ({ setToolbarPanel: vi.fn() });
  hook.getState = () => ({ accelerationist: undefined, safetyist: undefined, skeptic: undefined, situations: undefined });
  return { useTaxonomyStore: hook };
});

const { FallacyDetailPanel } = await import('./FallacyPanel');

const [KEY, ENTRY] = Object.entries(FALLACY_CATALOG).find(([, e]) => e.example)!;

function energy(examples?: Record<string, string>) {
  const { compat: _compat, ...form } = toPublicTopic(BUILTIN_AI_CONTEXT) as unknown as Record<string, unknown> & { camps: object[]; topic: object };
  return createPageTopicContext('energy-policy', {
    ...form, name: 'Energy Policy',
    topic: { ...form.topic, id: 'energy-policy', name: 'Energy Policy' },
    camps: [
      { ...form.camps[0], key: 'utilities', prefix: 'utl', label: 'Utilities', nodePrefix: 'utl' },
      { ...form.camps[1], key: 'ratepayers', prefix: 'rat', label: 'Ratepayers', nodePrefix: 'rat' },
    ],
  }, examples ? { wording: { explainerExamples: examples } as never } : undefined);
}

describe('fallacy example by topic (t/3360)', () => {
  it('keeps the code example and heading on the AI topic', () => {
    renderWithTopic(<FallacyDetailPanel fallacyKey={KEY} />);
    expect(screen.getByText(ENTRY.example)).toBeInTheDocument();
    expect(screen.getByText('Example (AI Policy)')).toBeInTheDocument();
  });

  it('shows only the definition on a topic without its own example', () => {
    renderWithTopic(<FallacyDetailPanel fallacyKey={KEY} />, energy());
    expect(screen.getByText(ENTRY.description)).toBeInTheDocument();
    expect(screen.queryByText(ENTRY.example)).toBeNull();
    expect(screen.queryByText(/^Example/)).toBeNull();
  });

  it("shows the topic's own example under its name", () => {
    renderWithTopic(<FallacyDetailPanel fallacyKey={KEY} />, energy({ [KEY]: 'A utility says one mild winter proves the grid is ready.' }));
    expect(screen.getByText('A utility says one mild winter proves the grid is ready.')).toBeInTheDocument();
    expect(screen.getByText('Example (Energy Policy)')).toBeInTheDocument();
    expect(screen.queryByText(ENTRY.example)).toBeNull();
  });
});
