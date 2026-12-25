// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3352 done-when: a fixture-topic test reads right AND the AI topic is unchanged. The fixture
// topic is an energy-policy world with two camps (utilities/regulators, prefixes utl/reg): the
// converted analysis pieces must read the bound topic's camps, never the hardcoded AI ones.

import { describe, it, expect } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { renderWithTopic } from '../../topic/testing';
import { BUILTIN_CAMP_VOCAB, campVocabularyOf, inferKind, labelForId } from './kindRegistry';
import { campLabelFor } from './engagementTree';
import { TaxonomyGapPanel } from './TaxonomyGapPanel';
import type { DebateSession } from '../../types/debate';

/** An energy-policy topic: camps utilities (utl) and regulators (reg), in that order. */
function energyTopic() {
  const m = structuredClone(BUILTIN_AI_MANIFEST) as unknown as TopicManifest;
  const camp = m.camps[0];
  m.topic.id = 'energy' as TopicManifest['topic']['id'];
  m.camps = [
    { ...camp, key: 'utilities', prefix: 'utl', label: 'Utilities', shortLabel: 'Utl', role: 'for', taxonomyFile: 'utl.json', persona: 'personas/utilities.soul.json' },
    { ...camp, key: 'regulators', prefix: 'reg', label: 'Regulators', shortLabel: 'Reg', role: 'against', taxonomyFile: 'reg.json', persona: 'personas/regulators.soul.json' },
  ] as unknown as TopicManifest['camps'];
  return createTopicContext(m, { packRoot: '<energy-test>' });
}

describe('kindRegistry follows the bound topic (t/3352)', () => {
  it('classifies a fixture topic node IDs by that topic prefixes', () => {
    const vocab = campVocabularyOf(energyTopic());
    expect([...vocab.prefixes].sort()).toEqual(['reg', 'utl']);
    expect(vocab.labels).toEqual({ utl: 'Utilities', reg: 'Regulators' });
    expect(inferKind('utl', vocab)).toBe('camp');
    expect(inferKind('utl-bel', vocab)).toBe('category');
    expect(inferKind('utl-bel-001', vocab)).toBe('node');
    // A built-in prefix is not a camp of this topic: it falls through to the unknown kind.
    expect(inferKind('acc-bel-001', vocab)).toBe('root');
  });

  it('defaults to the built-in AI vocabulary, exactly as before the conversion', () => {
    expect(inferKind('acc-bel')).toBe('category');
    expect(inferKind('acc-bel-001')).toBe('node');
    expect(inferKind('acc', BUILTIN_CAMP_VOCAB)).toBe('camp');
    expect(labelForId('acc')).toBe('Accelerationist');
    expect(labelForId('utl-bel')).toBe('Beliefs'); // BDI layer labels are topic-independent
    expect(labelForId('utl', campVocabularyOf(energyTopic()))).toBe('Utilities');
  });
});

describe('engagementTree.campLabelFor follows the bound topic (t/3352)', () => {
  it('labels the fixture topic camps and keeps the AI topic identical', () => {
    expect(campLabelFor(energyTopic(), 'utl')).toBe('Utilities');
    expect(campLabelFor(energyTopic(), 'reg')).toBe('Regulators');
    expect(campLabelFor(BUILTIN_AI_CONTEXT, 'acc')).toBe('Accelerationist');
    // Built-in prefixes still resolve through the fallback table under any topic.
    expect(campLabelFor(energyTopic(), 'acc')).toBe('Accelerationist');
  });
});

describe('TaxonomyGapPanel reads the bound topic (t/3352)', () => {
  const interpretations = (a: string, s: string, k: string) => ({
    [a]: { belief: 'b', desire: 'd', intention: 'i', summary: 's' },
    [s]: { belief: 'b2', desire: 'd2', intention: 'i2', summary: 's2' },
    [k]: { belief: 'b3', desire: 'd3', intention: 'i3', summary: 's3' },
  });

  function debateWith(interps: Record<string, { belief: string; desire: string; intention: string; summary: string }>): DebateSession {
    return {
      taxonomy_gap_analysis: {
        summary: {
          overall_coverage_pct: 50, most_underserved_pov: 'underserved', most_underserved_bdi: 'desires',
          unmapped_argument_count: 0, cross_pov_gap_count: 0,
        },
        pov_coverage: {}, unmapped_arguments: [], cross_pov_gaps: [],
      },
      cross_cutting_proposals: [{
        agreement_text: 'Both camps agree on metering standards.',
        proposed_label: 'Metering standards',
        interpretations: interps,
        linked_nodes: [], rationale: 'r',
      }],
    } as unknown as DebateSession;
  }

  it('renders the fixture topic camp labels, not the AI ones', () => {
    renderWithTopic(<TaxonomyGapPanel debate={debateWith(interpretations('utilities', 'regulators', 'skeptic'))} />, energyTopic());
    fireEvent.click(screen.getByText(/Show per-Perspective interpretations/));
    expect(screen.getByText('Utilities')).toBeInTheDocument();
    expect(screen.getByText('Regulators')).toBeInTheDocument();
    expect(screen.queryByText('Accelerationist')).not.toBeInTheDocument();
    expect(screen.queryByText('Safetyist')).not.toBeInTheDocument();
  });

  it('renders the AI topic camp labels byte-identically to before', () => {
    renderWithTopic(<TaxonomyGapPanel debate={debateWith(interpretations('accelerationist', 'safetyist', 'skeptic'))} />);
    fireEvent.click(screen.getByText(/Show per-Perspective interpretations/));
    expect(screen.getByText('Accelerationist')).toBeInTheDocument();
    expect(screen.getByText('Safetyist')).toBeInTheDocument();
    expect(screen.getByText('Skeptic')).toBeInTheDocument();
  });
});
