// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1783 (Design docs/ux/glossary-also-add-rejected-warning.md): the inline step that replaces the editor's footer when 'Also add' would add an entity whose
// name matches a REJECTED one. A warning, never a block: 'Back to the editor' (the default) or 'Add anyway'. Focus goes to the heading on open; no role=alert.
import { useEffect, useId, useRef, useState } from 'react';
import type { RejectedMatch } from '../../../../../../lib/linkTargets/rejectedMatches';
import { scrollWithin } from '../../../utils/scrollWithin';
import { heading, matchedLine, rejectedLine } from './rejectedLines';
import './RejectedWarning.css';

const SHOWN = 3;

export function RejectedWarning({ matches, onBack, onAddAnyway }: { matches: readonly RejectedMatch[]; onBack: () => void; onAddAnyway: () => void }) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  useEffect(() => { const h = headingRef.current; if (!h) return; h.focus({ preventScroll: true }); scrollWithin(h, { block: 'nearest' }); }, []);
  const shown = all ? matches : matches.slice(0, SHOWN);
  return (
    <div role="group" aria-labelledby={headingId} className="glossary-rejected">
      <h4 id={headingId} ref={headingRef} tabIndex={-1} className="glossary-rejected-heading">{'⚠'} {heading(matches.length)}</h4>
      <ul className="glossary-rejected-list">
        {shown.map(m => (
          <li key={m.entityId}>
            <span className="glossary-rejected-name">{m.name}</span> <span className="glossary-rejected-id">{'·'} {m.entityId}</span>
            <p>{rejectedLine(m)}</p>
            {matchedLine(m) && <p>{matchedLine(m)}</p>}
          </li>
        ))}
      </ul>
      {matches.length > SHOWN && !all && <button type="button" className="glossary-link" aria-expanded={false} onClick={() => setAll(true)}>Show all {matches.length}</button>}
      <p>You can still add it. Check that it is a fuller or correctly typed entity, not the same one again.</p>
      <div className="glossary-rejected-actions">
        <button type="button" className="btn btn-primary" onClick={onBack}>Back to the editor</button>
        <button type="button" className="btn" onClick={onAddAnyway}>Add anyway</button>
      </div>
    </div>
  );
}
