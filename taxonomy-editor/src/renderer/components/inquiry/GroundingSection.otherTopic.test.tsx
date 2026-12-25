// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3116 (done-when 1): under another topic, an answer's grounding nodes show under that topic's camp tabs, on the answer and on the public share.

import { describe, it, expect, vi } from 'vitest';
import { screen, cleanup, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, createPageTopicContext, toPublicTopic } from '@lib/topic/browser';
import type { GroundingEnvelope, PublicInquiryShare } from '@lib/inquiry';
import { renderWithTopic } from '../../topic/testing';
import { GroundingSection } from './GroundingSection';
import { PublicGroundingSection } from './PublicGroundingSection';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: (select: (s: unknown) => unknown) => select({ lookupPinnedData: () => null, getLabelForId: () => '' }),
}));
vi.mock('../shared/LinkedNodePreview', () => ({ LinkedNodePreview: () => null }));

const SEATS = [['builder', 'bld'], ['steward', 'stw'], ['witness', 'wit']];

function tidalTopic() {
  const manifest = structuredClone(toPublicTopic(BUILTIN_AI_CONTEXT)) as unknown as { id: string; camps: Record<string, unknown>[] };
  manifest.id = 'tidal-power';
  manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: SEATS[i]![0], prefix: SEATS[i]![1], label: SEATS[i]![0]!.toUpperCase() }));
  return createPageTopicContext('tidal-power', manifest, { warn: () => {} });
}

const grounding = {
  nodesByCamp: Object.fromEntries(SEATS.map(([, p]) => [p, [{ nodeId: `${p}-beliefs-001`, label: `${p} belief`, camp: p }]])),
} as unknown as GroundingEnvelope;

describe('grounding under another topic (t/3116)', () => {
  it.each([
    ['the answer', <GroundingSection key="a" grounding={grounding} />],
    ['the public share', <PublicGroundingSection key="p" grounding={grounding as unknown as PublicInquiryShare['grounding']} />],
  ])('shows each camp’s nodes under its own tab on %s', (_name, view) => {
    renderWithTopic(view, tidalTopic());
    for (const [key, prefix] of SEATS) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(key!, 'i') }));
      expect(screen.getByText(`${prefix} belief`)).toBeInTheDocument();
    }
    expect(screen.queryByRole('tab', { name: /Accelerationist|Safetyist|Skeptic/ })).not.toBeInTheDocument();
    cleanup();
  });
});
