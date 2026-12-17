// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2526 (Design t/2526#2): the meta line under one Common ground point: which camps share it (camp chips, or one neutral chip for all
// three), the Converged / Conceded by flags, and the 'Began as a disagreement' disclosure. Chips and badges are plain text, not tab stops;
// the disclosure button is the only control.

import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { AgreementPointView } from '@lib/debate/synthesisView';
import { campName, campsShown, concededLabel } from './commonGroundPoints';
import { CommonGroundSaid } from './CommonGroundSaid';

const TIP_CONVERGED = 'The camps started apart and came to this point during the debate.';
const TIP_CONCEDED = 'This camp gave up an earlier position to reach the point.';

const campClass = (id: string): string => {
  const k = id.trim().toLowerCase();
  return k === 'accelerationist' ? 'syn-camp-acc' : k === 'safetyist' ? 'syn-camp-saf' : k === 'skeptic' ? 'syn-camp-skp' : 'syn-camp-other';
};

function Flag({ text, tip }: { text: string; tip: string }) {
  const tipId = useId();
  return (
    <>
      <span className="syn-cg-flag" title={tip} aria-describedby={tipId}>{text}</span>
      <span id={tipId} className="syn-cg-sr">{tip}</span>
    </>
  );
}

export function CommonGroundMeta({ point }: { point: AgreementPointView }) {
  const [open, setOpen] = useState(false);
  const quoteId = useId();
  const shown = campsShown(point);
  const conceded = concededLabel(point.concededBy);
  const began = point.originalDisagreement?.trim();
  const hasMeta = shown.kind !== 'none' || point.converged || !!conceded || !!began;
  return (
    <>
      {hasMeta && (
        <span className="syn-cg-meta">
          {shown.kind === 'all' && <span className="syn-cg-chip-all">All three camps</span>}
          {shown.kind === 'camps' && shown.camps.map(c => (
            <span key={c} className={`syn-camp-chip syn-cg-chip ${campClass(c)}`}><span className="syn-camp-dot" aria-hidden="true" />{campName(c)}</span>
          ))}
          {point.converged && <Flag text="Converged" tip={TIP_CONVERGED} />}
          {conceded && <Flag text={conceded} tip={TIP_CONCEDED} />}
          {began && (
            <button type="button" className="syn-cg-began" aria-expanded={open} aria-controls={quoteId} onClick={() => setOpen(o => !o)}>
              Began as a disagreement
              {open ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
            </button>
          )}
        </span>
      )}
      {began && open && <blockquote id={quoteId} className="syn-cg-quote">{began}</blockquote>}
      <CommonGroundSaid point={point} />
    </>
  );
}
