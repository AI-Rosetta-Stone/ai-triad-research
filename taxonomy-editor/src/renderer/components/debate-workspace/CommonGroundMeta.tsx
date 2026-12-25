// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2526 (Design t/2526#2): the meta line under one Common ground point: which camps share it (camp chips, or one neutral chip for all
// three), the Converged / Conceded by flags, and the 'Began as a disagreement' disclosure. Chips and badges are plain text, not tab stops;
// the disclosure button is the only control.

import { useId, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { AgreementPointView } from '@lib/debate/synthesisView';
import { allCampsChip, campName, campsShown, concededLabel } from './commonGroundPoints';
import { useTopic } from '../../topic/TopicProvider';
import { CommonGroundSaid } from './CommonGroundSaid';

const TIP_CONVERGED = 'The camps started apart and came to this point during the debate.';
const TIP_CONCEDED = 'This camp gave up an earlier position to reach the point.';

function Flag({ text, tip }: { text: string; tip: string }) {
  const tipId = useId();
  return (
    <>
      <span className="syn-cg-flag" title={tip} aria-describedby={tipId}>{text}</span>
      <span id={tipId} className="syn-cg-sr">{tip}</span>
    </>
  );
}

/** `campClass` is the panel's camp-id to colour-class mapping, passed in so the camp ids are spelled in one place. */
export function CommonGroundMeta({ point, campClass }: { point: AgreementPointView; campClass: (id: string) => string }) {
  const [open, setOpen] = useState(false);
  const quoteId = useId();
  const camps = useTopic().camps;
  const shown = campsShown(point, camps.length);
  const conceded = concededLabel(point.concededBy, camps);
  const began = point.originalDisagreement?.trim();
  const hasMeta = shown.kind !== 'none' || point.converged || !!conceded || !!began;
  return (
    <>
      {hasMeta && (
        <span className="syn-cg-meta">
          {shown.kind === 'all' && <span className="syn-cg-chip-all">{allCampsChip(camps.length)}</span>}
          {shown.kind === 'camps' && shown.camps.map(c => (
            <span key={c} className={`syn-camp-chip syn-cg-chip ${campClass(c)}`} data-camp={c}><span className="syn-camp-dot" aria-hidden="true" />{campName(c, camps)}</span>
          ))}
          {point.converged && <Flag text="Converged" tip={TIP_CONVERGED} />}
          {conceded && <Flag text={conceded} tip={TIP_CONCEDED} />}
          {began && (
            <button type="button" className="syn-cg-began" aria-expanded={open} aria-controls={open ? quoteId : undefined} onClick={() => setOpen(o => !o)}>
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
