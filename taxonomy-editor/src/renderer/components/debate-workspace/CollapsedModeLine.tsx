// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2157 (Design t/2157#4): the one muted line a COLLAPSED turn card adds under its claim while the view mode is Why or How, so the toolbar's
// View switch changes what every card shows without expanding any. Statement mode adds nothing. Not a control: pressing the row expands the card.

import { useMemo } from 'react';
import type { TranscriptEntry } from '@lib/debate/types';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { orderedNodeRefs } from './TaxonomyRefs';
import { buildStatementHow, readDebateHow } from './statementHow';
import { howLine, whyLine } from './collapsedSummary';
import { getNodeLabel, modeOfTier } from './utils';
import './CollapsedModeLine.css';

type DebateForHow = Parameters<typeof readDebateHow>[0] & { transcript?: TranscriptEntry[] } | null | undefined;

function WhyLine({ entry }: { entry: TranscriptEntry }) {
  const taxonomyLoaded = useTaxonomyStore(s => s.accelerationist !== null && s.safetyist !== null && s.skeptic !== null && s.situations !== null);
  const parts = useMemo(() => whyLine(orderedNodeRefs(entry.taxonomy_refs ?? []), ref => ref.label || getNodeLabel(ref.node_id)), [entry.taxonomy_refs, taxonomyLoaded]);
  return (
    <span className="debate-collapsed-mode" data-mode="why">
      <span className="debate-collapsed-mode-lead">{parts.lead}</span>
      {parts.node && <span className="debate-collapsed-mode-node">{parts.node}</span>}
      {parts.more && <span className="debate-collapsed-mode-more">{parts.more}</span>}
    </span>
  );
}

function HowLine({ entry, debate, generating }: { entry: TranscriptEntry; debate: DebateForHow; generating: boolean }) {
  const parts = useMemo(() => {
    const { nodes, edges } = readDebateHow(debate);
    return howLine(nodes ? buildStatementHow(entry, nodes, edges, debate?.transcript ?? []) : null, generating);
  }, [entry, debate, generating]);
  return (
    <span className="debate-collapsed-mode" data-mode="how">
      <span className="debate-collapsed-mode-lead">{parts.lead}</span>
      {parts.focus && <span className="debate-collapsed-mode-node"><span className="debate-collapsed-mode-focus-label">Focus: </span>{parts.focus}</span>}
    </span>
  );
}

/** `tier` is the card's effective tier (its own override, else the global one). `overridden` marks a card that differs from the global view. */
export function CollapsedModeLine({ entry, debate, tier, overridden }: {
  entry: TranscriptEntry; debate: DebateForHow; tier: string; overridden: boolean;
}) {
  // The argument network arrives while the debate is still generating: until then How has nothing to show yet.
  const generating = !!useDebateStore(s => s.debateGenerating);
  const mode = modeOfTier(tier);
  if (mode === 'text') return null;
  return (
    <span className="debate-collapsed-mode-row">
      {overridden && <span className="debate-value-override-dot" title="This statement differs from the View setting" aria-hidden="true" />}
      {mode === 'why' ? <WhyLine entry={entry} /> : <HowLine entry={entry} debate={debate} generating={generating} />}
    </span>
  );
}
