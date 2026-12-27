// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: the two texts side by side, marked word by word; the proposed side can be edited (docs/ux/past-edit-review.md).

import { useEffect, useRef } from 'react';
import type { ReviewText } from '@lib/debate/reflectionReview/types';
import { wordDiff } from './pastEditModel';
import { MarkedText } from './MarkedText';

interface Props {
  before: ReviewText;
  after: ReviewText;
  beforeHeading: string;
  afterHeading: string;
  /** Absent once accepted: both sides are read-only. */
  edit?: { editing: boolean; disabled: boolean; onToggle: () => void; onChange: (text: ReviewText) => void };
}

export function ProposalTexts({ before, after, beforeHeading, afterHeading, edit }: Props) {
  const title = wordDiff(before.label, after.label);
  const body = wordDiff(before.description, after.description);
  const titleField = useRef<HTMLInputElement>(null);
  const editing = !!edit?.editing;
  useEffect(() => { if (editing) titleField.current?.focus({ preventScroll: true }); }, [editing]);
  return (
    <>
      <div className="past-edit-compare">
        <div className="past-edit-box">
          <h2>{beforeHeading}</h2>
          <div className="past-edit-wording-title"><MarkedText parts={title.before} mark="del" /></div>
          <p className="past-edit-pre"><MarkedText parts={body.before} mark="del" /></p>
        </div>
        <div className="past-edit-box">
          <div className="past-edit-boxhead">
            <h2>{afterHeading}</h2>
            {edit && <button type="button" className="btn" disabled={edit.disabled} onClick={edit.onToggle}>{edit.editing ? 'Show changes' : 'Edit text'}</button>}
          </div>
          {edit?.editing ? (
            <>
              <input ref={titleField} className="past-edit-title-field" aria-label="Proposed title" value={after.label} disabled={edit.disabled}
                onChange={e => edit.onChange({ ...after, label: e.target.value })} />
              <textarea aria-label="Proposed description" value={after.description} disabled={edit.disabled}
                onChange={e => edit.onChange({ ...after, description: e.target.value })} />
            </>
          ) : (
            <>
              <div className="past-edit-wording-title"><MarkedText parts={title.after} mark="ins" /></div>
              <p className="past-edit-pre"><MarkedText parts={body.after} mark="ins" /></p>
            </>
          )}
        </div>
      </div>
      {[title, body].some(d => [...d.before, ...d.after].some(part => part.changed)) && (
        <p className="past-edit-meta"><del>Struck through</del> is removed. <ins>Underlined</ins> is added.</p>
      )}
    </>
  );
}
