// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3708: one line in the reflections panel for the details being added in the background (Design words, t/3708#3).
// Ideas left without details by a closed app are found here too; nothing restarts on its own.

import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import { campFile, campKeysOf } from '../../../hooks/useTaxonomyStore/campFiles';
import { isHeldForDetails, useDetailsQueueStore, type DetailsJob } from '../../../utils/detailsQueue';
import type { Pov } from '../../../types/taxonomy';
import './DetailsLine.css';

/** The marked ideas nothing is working on and nothing has reported failed. */
function useLeftOver(failed: readonly DetailsJob[], waiting: number): DetailsJob[] {
  // Two selectors: each result's items are stable, so the shallow compare holds (a nested array would re-render forever).
  const campKeys = useTaxonomyStore(useShallow(s => campKeysOf(s)));
  const povFiles = useTaxonomyStore(useShallow(s => campKeysOf(s).map(key => campFile(s, key))));
  // `waiting` is a dependency on purpose: the held ids change with it.
  return useMemo(() => campKeys.flatMap((pov, i) => (povFiles[i]?.nodes ?? [])
    .filter(n => n.graph_attributes?._phrase_regen_pending && !isHeldForDetails(n.id) && !failed.some(f => f.nodeId === n.id))
    .map(n => ({ nodeId: n.id, pov }))), [campKeys, ...povFiles, failed, waiting]);
}

const missing = (n: number): string => (n === 1 ? '1 idea is missing details' : `${n} ideas are missing details`);

export function DetailsLine() {
  const { waiting, failed } = useDetailsQueueStore();
  const left = useLeftOver(failed, waiting);
  const retryEnrichment = useDebateStore(s => s.retryEnrichment);
  const working = waiting > 0;
  const toRetry = working ? failed : [...failed, ...left];
  let text = '';
  if (working) text = `Adding details: ${waiting} left${failed.length > 0 ? ` · ${failed.length} failed` : ''}`;
  else if (toRetry.length > 0) text = missing(toRetry.length);
  const retry = async () => { for (const job of toRetry) await retryEnrichment(job.nodeId, job.pov as Pov); };
  return (
    <div className={text ? 'rp-details-line' : undefined}>
      <span role="status">{text}</span>
      {toRetry.length > 0 && <button className="btn rp-btn-sm" onClick={() => void retry()}>Retry</button>}
    </div>
  );
}
