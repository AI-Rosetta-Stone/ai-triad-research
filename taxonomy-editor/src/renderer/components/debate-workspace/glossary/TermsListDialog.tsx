// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (docs/ux/debate-glossary.md §6): the admin's Terms list for one debate. Edit opens the editor; Hide/Show toggles
// `suppressed` on the admin layer.

import { useEffect, useMemo, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useDialog } from '../../shared/useDialog';
import { useGlossary } from './GlossaryContext';
import { glossaryBridge } from './glossaryBridge';
import { mapSaveError, sourceLabel, turnLabel } from './editorLogic';
import { scrollToTurn } from './GlossaryTermView';
import { normTerm } from './matcher';
import { entryLink } from '@lib/debate/glossaryLinks';
import { KIND_LABEL } from './linkPickerLogic';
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

/** The linked entity's name (spec §6). While it loads: an ellipsis. When it does not resolve: the ref, marked unavailable, so a bare 'ent-355' is not mistaken for a name (t/1603). */
function EntityName({ entityRef }: { entityRef: string | undefined }) {
  const [state, setState] = useState<{ ref: string; name: string | null } | null>(null);
  useEffect(() => {
    if (!entityRef) return;
    let live = true;
    void glossaryBridge()?.entityName(entityRef).then(n => { if (live) setState({ ref: entityRef, name: n }); });
    return () => { live = false; };
  }, [entityRef]);
  if (!entityRef) return null;
  if (!state || state.ref !== entityRef) return <>…</>;
  return <>{state.name ?? `${entityRef} (not available)`}</>;
}

/** The Definition column of a linked entry: 'Organization: NIST', 'Vocabulary: standards', 'Lineage: <name>'; an unresolved one names its id. */
function LinkDefinition({ entry }: { entry: DebateGlossaryEntry }) {
  const cards = useGlossary()?.cards;
  const link = entryLink(entry);
  if (!link) return <>Entity: <EntityName entityRef={entry.entity_ref} /></>;
  if (link.kind === 'entity') return <>Entity: <EntityName entityRef={link.id} /></>;
  const card = cards?.[entry.id];
  return <>{KIND_LABEL[link.kind]}: {card?.found ? card.label : `${link.id} (not available)`}</>;
}

const PREVIEW_CHARS = 120;
/** A text entry's definition as the Definition column shows it: the text, cut at a word near 120 characters. */
export function definitionPreview(definition: string | undefined): string {
  const t = (definition ?? '').trim();
  if (t.length <= PREVIEW_CHARS) return t;
  const cut = t.slice(0, PREVIEW_CHARS);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 40))}…`;
}

/** Each turn is its own link (S23-S25 is S23, S24, S25): the dialog closes and the transcript scrolls to the statement (t/1603). */
function TurnLinks({ turns, onGo }: { turns: readonly number[]; onGo: (turn: number) => void }) {
  const sorted = [...new Set(turns)].sort((a, b) => a - b);
  if (sorted.length === 0) return <span className="glossary-muted">–</span>;
  return (
    <>
      {sorted.map((t, i) => (
        // The comma travels with its link, so a wrapped line never starts with one.
        <span key={t} className="glossary-turn-item">
          <button type="button" className="glossary-link glossary-turn-btn" aria-label={`Go to statement ${turnLabel(t)}`} onClick={() => onGo(t)}>{turnLabel(t)}</button>
          {i < sorted.length - 1 && ', '}
        </span>
      ))}
    </>
  );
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
          <h3 id={titleId}>Manage terms</h3>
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
                    <td title={r.entry.kind === 'text' ? r.entry.definition : undefined}>{r.entry.kind === 'entity' ? <LinkDefinition entry={r.entry} /> : definitionPreview(r.entry.definition)}</td>
                    <td>{sourceLabel(r.entry)}</td>
                    <td><TurnLinks turns={r.entry.source_turns} onGo={(t) => { onClose(); scrollToTurn(t); }} /></td>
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
