// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (docs/ux/debate-glossary.md §6): the admin's Terms list for one debate. Edit opens the editor; Hide/Show toggles
// `suppressed` on the admin layer.

import { useEffect, useMemo, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDialog } from '../../shared/useDialog';
import { useGlossary } from './GlossaryContext';
import { glossaryBridge } from './glossaryBridge';
import { formatTurns, mapSaveError, sourceLabel } from './editorLogic';
import { normTerm } from './matcher';
import type { DebateGlossaryEntry } from './types';
import '../../shared/DialogOverlay.css';
import './glossary.css';

export interface TermRow { entry: DebateGlossaryEntry; hidden: boolean; generatedIsHidden: boolean }

/** Every term the debate has: merged entries plus hidden ones (a suppressed admin entry hides its generated twin). */
export function termRows(generated: readonly DebateGlossaryEntry[], admin: readonly DebateGlossaryEntry[]): TermRow[] {
  // A termless { id, suppressed } marker (a community debate's admin array) is not a row.
  admin = admin.filter(a => typeof a.term === 'string');
  const adminTerms = new Set(admin.map(a => normTerm(a.term)));
  const rows: TermRow[] = [];
  for (const g of generated) if (!adminTerms.has(normTerm(g.term))) rows.push({ entry: g, hidden: false, generatedIsHidden: false });
  for (const a of admin) rows.push({ entry: a, hidden: a.suppressed === true, generatedIsHidden: false });
  const first = (r: TermRow) => r.entry.first_turn ?? (r.entry.source_turns.length ? Math.min(...r.entry.source_turns) : Number.MAX_SAFE_INTEGER);
  return rows.sort((a, b) => first(a) - first(b) || a.entry.term.localeCompare(b.entry.term));
}

/** The linked entity's name (spec §6), the ref until it loads or when it no longer resolves. */
function EntityName({ entityRef }: { entityRef: string | undefined }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    if (!entityRef) return;
    let live = true;
    void glossaryBridge()?.entityName(entityRef).then(n => { if (live) setName(n); });
    return () => { live = false; };
  }, [entityRef]);
  return <>{name ?? entityRef ?? ''}</>;
}

export function TermsListDialog({ onClose, onEdit, onAdd, onDone }: {
  onClose: () => void;
  onEdit: (e: DebateGlossaryEntry) => void;
  onAdd: () => void;
  onDone: (message: string) => void;
}) {
  const glossary = useGlossary();
  const closeRef = useRef<HTMLButtonElement>(null);
  const { dialogRef, titleId } = useDialog({ onCancel: onClose, initialFocusRef: closeRef });
  const [error, setError] = useState<string | null>(null);
  const rows = useMemo(() => (glossary ? termRows(glossary.generated, glossary.admin) : []), [glossary]);

  const toggleHidden = async (row: TermRow) => {
    if (!glossary) return;
    setError(null);
    const e = row.entry;
    const next: DebateGlossaryEntry = { ...e, origin: 'admin', suppressed: !row.hidden, updated_at: new Date().toISOString() };
    try {
      await glossary.saveAdmin([...glossary.admin.filter(a => a.id !== e.id), next]);
      onDone(row.hidden ? `Showing “${e.term}” again.` : `Hid “${e.term}”.`);
    } catch (err) {
      const x = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-list', level: 'error', message: 'Glossary hide/show failed', error: { name: x.name, message: x.message, stack: x.stack } });
      setError(mapSaveError(err).message);
    }
  };

  return (
    <div className="dialog-overlay" onClick={onClose}>
      <div ref={dialogRef} className="dialog glossary-terms-dialog" role="dialog" aria-modal aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="glossary-terms-head">
          <h3 id={titleId}>Terms in this debate</h3>
          <span>
            <button type="button" className="btn" onClick={onAdd}>Add term</button>{' '}
            <button ref={closeRef} type="button" className="btn" onClick={onClose}>Close</button>
          </span>
        </div>
        {error && <p role="alert" className="glossary-error">{error}</p>}
        {rows.length === 0 ? (
          <p>No terms yet. Select a phrase in the debate and choose Define this term, or add one here.</p>
        ) : (
          <div className="glossary-terms-scroll">
            <table className="glossary-terms-table">
              <thead><tr><th scope="col">Term</th><th scope="col">Definition</th><th scope="col">Source</th><th scope="col">Turns</th><th scope="col">Actions</th></tr></thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.entry.id} className={r.hidden ? 'glossary-terms-row-hidden' : undefined}>
                    <td>{r.entry.term}{r.hidden && <span className="glossary-hidden-tag">Hidden</span>}
                      {r.entry.aliases.length > 0 && <div className="glossary-muted">{r.entry.aliases.join(', ')}</div>}</td>
                    <td>{r.entry.kind === 'entity' ? <>Entity: <EntityName entityRef={r.entry.entity_ref} /></> : 'Definition'}</td>
                    <td>{sourceLabel(r.entry)}</td>
                    <td>{formatTurns(r.entry.source_turns)}</td>
                    <td>
                      <div className="glossary-terms-actions-row">
                        <button type="button" className="glossary-link" onClick={() => onEdit(r.entry)}>Edit</button>
                        <button type="button" className="glossary-link" onClick={() => void toggleHidden(r)}>{r.hidden ? 'Show' : 'Hide'}</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
