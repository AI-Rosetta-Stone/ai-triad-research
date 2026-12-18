// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1893 (human report c:/tmp/d1.png): an opened dispute row showed nothing when the dispute had no positions (a dispute built from the argument
// map has none). The view already carries the verdict's reason, the rationale and what would change it; this shows them. The resolvability is not shown (the card's top sentence already says how the dispute is resolved; PI, t/3).
import type { DisputeCardView } from '@lib/debate/synthesisView';
import { strongerLine } from './disputeReasonText';
import './DisputeExtras.css';

/** t/1895: a dispute built from the argument map because Phase 1 listed none (DisputeCardView.derivedFrom) says so; wording by Design (p/14#580). */
export const MAP_DERIVED_NOTE = 'Worked out from which arguments attack which; no speaker stated a position on this.';

/** The labelled lines under the positions. `whyInPill` = the winning position's pill already carries the reason. */
export function DisputeExtras({ d, whyInPill }: { d: DisputeCardView; whyInPill: boolean }) {
  const lines: [string, string][] = [];
  if (d.why && !whyInPill) lines.push(['Why', strongerLine(d.why)]);
  if (d.whatWouldChange) lines.push(['What would change it', d.whatWouldChange]);
  const note = d.derivedFrom === 'argument_map' ? <p className="syn-dispute-note">{MAP_DERIVED_NOTE}</p> : null;
  if (lines.length === 0 && !d.rationale) return note;
  return (
    <>
      {note}
      {d.rationale && <p className="syn-dispute-rationale">{d.rationale}</p>}
      {lines.length > 0 && <dl className="syn-dispute-extras">
        {lines.map(([k, v]) => (
          <div key={k} className="syn-dispute-extra">
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>}
    </>
  );
}
