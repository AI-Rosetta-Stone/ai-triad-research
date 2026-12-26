// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3196 (docs/ux/new-topic-flow.md 8.3): the node list's 'Without evidence' filter and count. It selects both levels (cited and no source)
// and is for editors, so the hosted site never draws it (D-148).

import { useMemo, useState } from 'react';
import { useSourceMarks, type SourceMarks } from './useSourceMarks';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import './SourceMark.css';

export function isWithoutEvidence(marks: SourceMarks, nodeId: string): boolean {
  return marks.kind === 'marks' && (marks.noSource.has(nodeId) || marks.cited.has(nodeId));
}

/** `nodes` is the list after its other filters; `shown` also applies this one. `bar` is null where there is nothing to filter by. */
export function useWithoutEvidenceFilter<N extends { id: string }>(nodes: N[], resetKey: string): { shown: N[]; bar: React.ReactNode } {
  const marks = useSourceMarks();
  const setActiveTab = useTaxonomyStore((s) => s.setActiveTab);
  const [onFor, setOnFor] = useState<string | null>(null);
  // Memoised: NodeTree reports back on every new list, so a list rebuilt on each render would re-render the page without end.
  const without = useMemo(() => nodes.filter(n => isWithoutEvidence(marks, n.id)), [nodes, marks]);
  if (marks.kind !== 'marks' || import.meta.env.VITE_TARGET === 'web') return { shown: nodes, bar: null };
  const on = onFor === resetKey;
  return {
    shown: on ? without : nodes,
    bar: (
      <div className="source-filter-row">
      <label className="source-filter">
        <input type="checkbox" checked={on} onChange={e => setOnFor(e.target.checked ? resetKey : null)} />
        Without evidence
        <span className="source-filter-count">{nodes.length} {nodes.length === 1 ? 'node' : 'nodes'} · {without.length} without evidence</span>
      </label>
      <button type="button" className="source-filter-list" onClick={() => setActiveTab('without-evidence')}>List them all</button>
      </div>
    ),
  };
}
