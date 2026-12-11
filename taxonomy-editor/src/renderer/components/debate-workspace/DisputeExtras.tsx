// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1893 (human report c:/tmp/d1.png): an opened dispute row showed nothing when the dispute had no positions (a dispute built from the argument
// map has none). The view already carries the verdict's reason, the rationale, what would change it and its resolvability; this shows them.
import type { DisputeCardView } from '@lib/debate/synthesisView';
import { strongerLine } from './disputeReasonText';
import './DisputeExtras.css';

/** The labelled lines under the positions. `whyInPill` = the winning position's pill already carries the reason. */
export function DisputeExtras({ d, whyInPill }: { d: DisputeCardView; whyInPill: boolean }) {
  const lines: [string, string][] = [];
  if (d.why && !whyInPill) lines.push(['Why', strongerLine(d.why)]);
  if (d.rationale) lines.push(['Rationale', d.rationale]);
  if (d.whatWouldChange) lines.push(['What would change it', d.whatWouldChange]);
  if (d.resolvability) lines.push(['Resolvability', d.resolvability]);
  if (lines.length === 0) return null;
  return (
    <dl className="syn-dispute-extras">
      {lines.map(([k, v]) => (
        <div key={k} className="syn-dispute-extra">
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
