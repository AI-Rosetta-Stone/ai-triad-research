// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** t/1835: the Gaps item on a public debate. Security's ruling (t/1832#8) serves counts only, so this shows the counts
 *  and says where the details are, never an empty or broken panel. */

import React from 'react';
import type { DebateSession } from '../../../../types/debate';
import { gapCounts, type GapLayer } from '../publicProjection';
import { useCampFacts } from '../../camps';

const LAYERS: GapLayer[] = ['beliefs', 'desires', 'intentions'];
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function GapsCountsOnly({ debate }: { debate: DebateSession }) {
  const camps = useCampFacts();
  const { injections, proposals, balance } = gapCounts(debate);
  const parts: string[] = [];
  if (injections !== undefined) parts.push(plural(injections, 'gap injection', 'gap injections'));
  if (proposals !== undefined) parts.push(plural(proposals, 'cross-cutting proposal', 'cross-cutting proposals'));
  return (
    <div className="ovr-panel" data-gaps="counts-only">
      <h4 className="ovr-h4">Taxonomy Gaps</h4>
      <p className="ovr-intro">
        {parts.length > 0 ? `${parts.join(' and ')} recorded for this debate. ` : 'Gap counts recorded for this debate. '}
        Details are in the desktop app.
      </p>
      {balance.length > 0 && (
        <table className="ovr-vocab-table">
          <thead>
            <tr><th>Perspective</th>{LAYERS.map(l => <th key={l}>{l[0].toUpperCase() + l.slice(1)} (cited / nodes)</th>)}</tr>
          </thead>
          <tbody>
            {balance.map(({ pov, layers }) => (
              <tr key={pov}>
                <td>{camps.speakerLabel(pov)}</td>
                {LAYERS.map(l => <td key={l}>{layers[l] ? `${layers[l]!.cited_count} / ${layers[l]!.node_count}` : '—'}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
