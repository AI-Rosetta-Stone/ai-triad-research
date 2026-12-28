// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3554: a rewrite that replaces most of an idea can be saved as its own item, leaving the idea as it is (words in
// docs/ux/reflection-review.md, "Add as a new item instead"). The caller keeps the typed text, so closing the form loses none.

import { useEffect, useRef, useState } from 'react';
import { errorMessage } from '@lib/debate/errors';
import type { IdeaText } from '@lib/debate/ideaChanges';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { newItemBlock } from './rewriteModel';
import { nearestCopy } from './useNearCopies';
import './RewritePicker.css';

export interface AddResult { ok: boolean; error?: string; nodeId?: string; refusedBy?: 'evidence' | 'cross_tag' }

/** The gates a person has seen refuse and may now override (t/3512, t/4214): the same two as on the card. */
export interface AddOverrides { allowUnsupportedEvidence?: boolean; allowCrossTag?: boolean }

const addLabel = (armed: AddOverrides): string => {
  if (armed.allowCrossTag) return 'Add anyway (different tag)';
  return armed.allowUnsupportedEvidence ? 'Add anyway (no evidence)' : 'Add new item';
};

interface Props {
  currentLabel: string;
  /** The current item's parent: with one, the new item is filed beside the current item (t/3623). */
  parentLabel?: string;
  /** The rewrite as proposed: its form decides what the text must keep. */
  proposed: IdeaText;
  text: IdeaText;
  onText: (text: IdeaText) => void;
  /** The camp's id prefix, for the near-copy check. */
  prefix: string;
  onAdd: (text: IdeaText, overrides: AddOverrides) => Promise<AddResult>;
  onAdded: (nodeId: string, label: string) => void;
  onBack: () => void;
  onDismiss: () => void;
  /** How a near-copy is named: the caller's link to the existing item. */
  renderCopy: (nodeId: string) => React.ReactNode;
}

/** The near-copy check, run when the form opens and again when a changed field is left. */
function useCopyCheck(text: IdeaText, prefix: string) {
  const [found, setFound] = useState<{ near: string | null; failed: boolean }>({ near: null, failed: false });
  const checkedText = useRef('');
  const run = () => {
    const key = `${text.label}\n${text.description}`;
    if (key === checkedText.current) return;
    checkedText.current = key;
    nearestCopy(text, prefix)
      .then(near => { if (checkedText.current === key) setFound({ near, failed: false }); })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        getGlobalRecorder()?.record({ type: 'system.error', component: 'new-item-instead', level: 'warn', message: 'WARN: the near-copy check of a new item failed', error: { name: error.name, message: error.message, stack: error.stack } });
        setFound({ near: null, failed: true });
      });
  };
  useEffect(run, []);
  return { ...found, run };
}

export function NewItemForm({ currentLabel, parentLabel, proposed, text, onText, prefix, onAdd, onAdded, onBack, onDismiss, renderCopy }: Props) {
  const title = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [armed, setArmed] = useState<AddOverrides>({});
  const arm = (refusedBy: AddResult['refusedBy']) => {
    if (refusedBy === 'evidence') setArmed(a => ({ ...a, allowUnsupportedEvidence: true }));
    if (refusedBy === 'cross_tag') setArmed(a => ({ ...a, allowCrossTag: true }));
  };
  const copy = useCopyCheck(text, prefix);
  const blocked = newItemBlock(currentLabel, proposed, text);
  useEffect(() => { title.current?.focus({ preventScroll: true }); }, []);

  const add = async () => {
    setAdding(true);
    setError(null);
    try {
      const result = await onAdd(text, armed);
      if (result.ok && result.nodeId) onAdded(result.nodeId, text.label);
      else if (!result.ok) {
        arm(result.refusedBy);
        setError(result.error ?? 'Save failed — check SaveBar for details');
      }
    } catch (err) {
      const failure = err instanceof Error ? err : new Error(String(err));
      getGlobalRecorder()?.record({ type: 'system.error', component: 'new-item-instead', level: 'error', message: 'Adding a rewrite as a new item failed', error: { name: failure.name, message: failure.message, stack: failure.stack } });
      setError(errorMessage(failure));
    } finally {
      setAdding(false);
    }
  };

  return (
    <section className="rewrite" aria-label="New item">
      <h4>New item</h4>
      <p className="rewrite-meta">
        “{currentLabel}” stays as it is. {parentLabel ? `The new item is filed beside it, under “${parentLabel}”.` : 'The new item is filed under it, as a narrower version.'}
      </p>
      <label className="rewrite-field">Title for the new item<input ref={title} value={text.label} disabled={adding} onChange={e => onText({ ...text, label: e.target.value })} onBlur={copy.run} /></label>
      <label className="rewrite-field">Text<textarea rows={5} value={text.description} disabled={adding} onChange={e => onText({ ...text, description: e.target.value })} onBlur={copy.run} /></label>
      {copy.near && <p className="rp-change-mismatch rewrite-near" role="note">Very close to an existing item: {renderCopy(copy.near)}</p>}
      {copy.failed && <p className="rewrite-meta" role="status">The new item couldn&apos;t be checked against existing ones.</p>}
      <div className="rp-actions-row">
        <button type="button" className={copy.near || blocked ? 'btn rp-btn-approve' : 'btn btn-primary rp-btn-approve'} disabled={adding || !!blocked}
          aria-describedby={blocked ? 'rewrite-new-off' : undefined} onClick={() => void add()}>{adding ? 'Saving…' : addLabel(armed)}</button>
        <button type="button" className="btn rp-btn-sm" disabled={adding} onClick={onBack}>Back to changes</button>
        <button type="button" className="btn rp-btn-sm" disabled={adding} onClick={onDismiss}>Dismiss</button>
        {blocked && <span className="rewrite-meta" id="rewrite-new-off">{blocked}</span>}
      </div>
      {error && <div className="rp-apply-error">{error}</div>}
    </section>
  );
}
