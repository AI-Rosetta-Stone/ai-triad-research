// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3055: the one dialog for submitting a debate to the community. Wording and behaviour: Design t/3055#3.

import { useId, useRef, useState } from 'react';
import { useDebateSubmitStore, type DebateSubmitRequest, type DebateSubmitChoice } from './debateSubmit';
import { submitCopy } from './LibrarySubmitToCommunity';
import { useDialog } from './useDialog';
import './DialogOverlay.css';
import './DebateSubmitDialog.css';

function DebateSubmitDialog({ title, isAdmin, hasDiagnostics, onDone }: DebateSubmitRequest & { onDone: (choice: DebateSubmitChoice | null) => void }) {
  const [note, setNote] = useState('');
  const [ticked, setTicked] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { dialogRef, titleId } = useDialog({ onCancel: () => onDone(null), initialFocusRef: cancelRef });
  const explainId = useId();
  const noteId = useId();
  const copy = submitCopy(isAdmin, 'debate');
  const submit = () => onDone({
    ...(note.trim() ? { note: note.trim() } : {}),
    ...(hasDiagnostics && ticked ? { publishDiagnosticsAck: true as const } : {}),
  });
  return (
    <div className="dialog-overlay">
      <div ref={dialogRef} className="dialog debate-submit-dialog" role="dialog" aria-modal aria-labelledby={titleId}>
        <h3 id={titleId}>Submit to the community?</h3>
        <div className="debate-submit-body">
          <p><strong>{title}</strong></p>
          <p>{copy.body}</p>
          <label htmlFor={noteId} className="debate-submit-note-label">Note for the reviewer (optional)</label>
          <textarea id={noteId} className="debate-submit-note" rows={2} value={note} onChange={e => setNote(e.target.value)} />
          {hasDiagnostics && (
            <fieldset className="debate-submit-diagnostics">
              <legend>AI diagnostics (optional)</legend>
              <div id={explainId}>
                <p>Diagnostics are what was sent to the AI models and what they replied. {isAdmin
                  ? 'Everyone who can see your debate can read them as soon as you publish.'
                  : 'If your debate is approved, everyone who can see it can read them, and so can the reviewer before that.'} They can include:</p>
                <ul>
                  <li>passages from your source and attached documents</li>
                  <li>anything you typed</li>
                  <li>statements you deleted, where a later prompt quotes them</li>
                  <li>drafts that were rewritten</li>
                  <li>the names of the models used</li>
                </ul>
                <p>Publishing them can&#39;t be undone.</p>
              </div>
              <label className="debate-submit-ack">
                <input type="checkbox" checked={ticked} onChange={e => setTicked(e.target.checked)} aria-describedby={explainId} />
                <span>I understand. Also publish the AI diagnostics.</span>
              </label>
              <p className="debate-submit-hint">Leave this unticked to submit the debate without them.</p>
            </fieldset>
          )}
        </div>
        <div className="dialog-actions">
          <button ref={cancelRef} type="button" className="btn" onClick={() => onDone(null)}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={submit}>{copy.confirm}</button>
        </div>
      </div>
    </div>
  );
}

/** Mounted once, at the entry point, so every window and caller has it. A new request starts unticked: the dialog is a new element each time. */
export function DebateSubmitDialogHost() {
  const pending = useDebateSubmitStore(s => s.pending);
  if (!pending) return null;
  const { resolve, ...request } = pending;
  return <DebateSubmitDialog {...request} onDone={resolve} />;
}
