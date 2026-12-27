// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3554: on a reflection card, what the edit removes and adds, what code could not check, and the first line before and after
// (docs/ux/reflection-review.md; Tech Lead t/3554#8). Added and removed are said in words and a sign, not by colour alone.

import { useContext } from 'react';
import type { ReflectionEdit } from '../../../hooks/useDebateStore/types';
import { editKey, EditWeighingsContext, replacesText, type WeighedEdit } from './useEditWeighings';
import './EditScopeFindings.css';

const firstLine = (text: string): string => text.split('\n').map(l => l.trim()).find(Boolean) ?? '';

function Entries({ scope }: { scope: WeighedEdit['scope'] }) {
  if (!scope.checked) return null;
  if (scope.lost.length === 0 && scope.added.length === 0 && scope.reworded.length === 0) return <p>No entry of the idea&apos;s scope is removed, added or reworded.</p>;
  return (
    <ul className="edit-scope-list">
      {scope.lost.map(entry => <li key={`-${entry}`} className="edit-scope-removed">− Removed: {entry}</li>)}
      {scope.added.map(entry => <li key={`+${entry}`} className="edit-scope-added">+ Added: {entry}</li>)}
      {/* Counted as kept because the wording is similar, which can hide a real loss: the person judges. */}
      {scope.reworded.map(({ from, to }) => <li key={`~${from}~${to}`} className="edit-scope-reworded">~ Reworded: {from} → {to}</li>)}
    </ul>
  );
}

function FirstLine({ before, after }: { before: string; after: string }) {
  const was = firstLine(before);
  const is = firstLine(after);
  if (!is || was === is) return null;
  return (
    <div className="edit-scope-line">
      <div><b>First line now</b><p>{was}</p></div>
      <div><b>First line proposed</b><p>{is}</p></div>
    </div>
  );
}

export function EditScopeFindings({ edit, pover, index }: { edit: ReflectionEdit; pover: string; index: number }) {
  const weighed = useContext(EditWeighingsContext)[editKey(pover, index)];
  if (edit.status !== 'pending' || !replacesText(edit)) return null;
  if (!weighed) return <p className="edit-scope">Comparing the old and new text…</p>;
  const { scope, weighing, failed } = weighed;
  return (
    <div className="edit-scope">
      {weighing?.loses_most_scope && <p className="edit-scope-warning" role="note"><b>⚠ This edit removes most of the idea&apos;s scope.</b></p>}
      {!scope.checked && (
        <p className="edit-scope-warning" role="note">
          <b>⚠ Scope not checked.</b> {failed ? `The comparison could not run: ${failed}` : 'The current text has no “Encompasses” list to compare.'}
        </p>
      )}
      <Entries scope={scope} />
      {/* A retired idea has no proposed text to set beside the old one. */}
      <FirstLine before={weighed.before} after={weighed.after} />
      {!edit.strength && <p>No strength was stated, so there is no recommendation.</p>}
    </div>
  );
}

/** Why bulk approval leaves edits behind when no strength is stated (the older instructions state none), so it doesn't look broken. */
export function BulkNote({ edits }: { edits: readonly ReflectionEdit[] }) {
  if (!edits.some(edit => edit.status === 'pending' && replacesText(edit) && !edit.strength)) return null;
  return <p className="edit-scope-bulk-note">An edit with no stated strength is never recommended, so “Approve recommended” leaves it out. Approve each one on its card.</p>;
}
