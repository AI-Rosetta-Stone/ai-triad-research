// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1372 (PI D-35, Design t/1363#3): the Advanced view's one-line strength on a claim card, 'Strength: Strong 0.96 (+0.02)', with its
// explanation link. It brings back what the old Claims list showed; the other details of that list live in Diagnostics.

import type { ArgumentNetworkNode } from '../../types/debate';
import { usePreferencesStore } from '../../store/preferencesStore';
import { STRENGTH_BAND } from './utils';
// Direct import, not via the '../shared' barrel — the barrel crashes at test module-eval (t/2420).
import { TheoryLink } from '../shared/TheoryLink';
import './ClaimStrengthLine.css';

/** 'Strength: Strong 0.96 (+0.02)'; the change from the base strength is left out when it is under 0.01. */
export function claimStrengthText(node: Pick<ArgumentNetworkNode, 'base_strength' | 'computed_strength'>): string {
  const base = node.base_strength ?? 0.5;
  const computed = node.computed_strength ?? base;
  const delta = computed - base;
  const change = Math.abs(delta) > 0.01 ? ` (${delta > 0 ? '+' : ''}${delta.toFixed(2)})` : '';
  return `Strength: ${STRENGTH_BAND(computed).label} ${computed.toFixed(2)}${change}`;
}

export function ClaimStrengthLine({ node }: { node: ArgumentNetworkNode }) {
  const advanced = usePreferencesStore(s => s.viewMode) === 'advanced';
  if (!advanced) return null;
  const text = claimStrengthText(node);
  const cut = text.lastIndexOf(' ') + 1;
  const head = text.slice(0, cut);
  const last = text.slice(cut);
  return (
    <p className="sh-claim-strength">
      {head}
      {/* Last word + icon in one nowrap span so the icon never wraps alone at 390 (Design t/1372). */}
      <span className="sh-claim-strength-tail">
        {last}
        <TheoryLink docPath="research/comp-linguist/docs/debate-claim-scoring.md" size={12} label="How claim strength is scored" tooltip="How claim strength is scored" className="sh-claim-strength-link" />
      </span>
    </p>
  );
}
