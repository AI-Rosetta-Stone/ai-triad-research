// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3600: the parts of a reflection card that belong to picking changes (words in docs/ux/reflection-review.md).

import { useContext, useState, type ReactNode } from 'react';
import type { IdeaText } from '@lib/debate/ideaChanges';
import type { PovNode } from '@lib/debate/taxonomyTypes';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import { useTaxonomyStore } from '../../../hooks/useTaxonomyStore';
import type { TabId } from '../../../types/taxonomy';
import { useCampKeyOfNodeId } from '../../shared/campOptions';
import { RewritePicker } from './RewritePicker';
import { changeWords, factsLine, isRewrite, proposedText, saveState, type SaveState } from './rewriteModel';
import { NearCopiesContext } from './useNearCopies';

export interface Rewrite {
  /** Null when this card is not a change to an idea that still exists. */
  save: SaveState | null;
  current: IdeaText | null;
  applied: SaveState | null;
  ticked: ReadonlySet<string>;
  tick: (id: string) => void;
  edited: IdeaText | null;
  setEdited: (text: IdeaText | null) => void;
  /** What the card's apply button needs; undefined on any other card. */
  actions: { save: SaveState; onApplied: () => void } | undefined;
  checked: (plain: string) => string;
}

/** The ticks and the person's own text for one rewrite, and what they would save. */
export function useRewrite(edit: ReflectionEdit, node: PovNode | null): Rewrite {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [edited, setEdited] = useState<IdeaText | null>(null);
  const [applied, setApplied] = useState<SaveState | null>(null);
  const current = node ? { label: node.label, description: node.description } : null;
  const save = isRewrite(edit) && current ? saveState(current, proposedText(edit), ticked, edited) : null;
  const tick = (id: string) => setTicked(before => {
    const next = new Set(before);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  /** The description the compliance check reads: the one that would be saved. */
  const checked = (plain: string): string => (save ? save.text.description : plain);
  const actions = save ? { save, onApplied: () => setApplied(save) } : undefined;
  return { save, current, applied, ticked, tick, edited, setEdited, actions, checked };
}

/** A rewrite shows the idea's current title and how it has fared in debates; any other card shows `children`. */
export function CardHeading({ rewrite, node, children }: { rewrite: Rewrite; node: PovNode | null; children: ReactNode }) {
  if (!rewrite.save || !node) return <>{children}</>;
  return (
    <>
      <div className="rp-proposal-label">{node.label}</div>
      <p className="rp-text-sm-muted">{factsLine(node, new Date())}</p>
    </>
  );
}

/** What an applied rewrite took, and what it left. */
function AppliedChanges({ applied }: { applied: SaveState | null }) {
  if (!applied) return null;
  if (applied.taken.length === 0) return <p className="rp-text-sm-muted" role="status">Applied your edited text.</p>;
  const total = applied.taken.length + applied.leftOut.length;
  return (
    <div className="rp-text-sm-muted" role="status">
      <p>Applied {applied.taken.length} of {total} changes.</p>
      {applied.leftOut.length > 0 && <>Left out:<ul>{applied.leftOut.map(c => <li key={c.id}>{changeWords(c)}</li>)}</ul></>}
    </div>
  );
}

/** The picker while the edit is pending; afterwards, what was taken. */
export function RewriteBlock({ edit, rewrite, disabled }: { edit: ReflectionEdit; rewrite: Rewrite; disabled: boolean }) {
  const { save, current } = rewrite;
  return (
    <>
      {save && current && edit.status === 'pending' && (
        <RewritePicker edit={edit} current={current} state={save} ticked={rewrite.ticked} onTick={rewrite.tick}
          edited={rewrite.edited} onEdit={rewrite.setEdited} disabled={disabled} />
      )}
      <AppliedChanges applied={rewrite.applied} />
    </>
  );
}

/** The existing item a new one nearly repeats, or null. */
export const useNearCopy = (key: string): string | null => useContext(NearCopiesContext)[key]?.near ?? null;

function NearCopyNote({ id }: { id: string | null }) {
  const campKeyOf = useCampKeyOfNodeId();
  const navigateToNode = useTaxonomyStore(s => s.navigateToNode);
  if (!id) return null;
  const go = () => { const tab = campKeyOf(id); if (tab) navigateToNode(tab as TabId, id); };
  return (
    <p className="rp-change-mismatch" role="note">
      Very close to an existing item:{' '}
      <button type="button" className="btn rp-btn-sm" onClick={go}>{id}</button>
    </p>
  );
}

/** Shown only when there is something to add, or while adding. */
export function AddNewItemsButton({ count, running, onClick }: { count: number; running: boolean; onClick: () => void }) {
  if (count === 0 && !running) return null;
  return (
    <button className="btn btn-primary rp-btn-sm" onClick={onClick} disabled={running}>
      {running ? 'Adding…' : `Add new items (${count})`}
    </button>
  );
}

/** A retirement says so, and a near-copy names the item it repeats. */
export function CardNotes({ editType, nearCopy }: { editType: string; nearCopy: string | null }) {
  return (
    <>
      {editType === 'deprecate' && <p className="rp-text-sm-muted">The whole item is retired.</p>}
      <NearCopyNote id={nearCopy} />
    </>
  );
}
