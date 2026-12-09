// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1708 (Design docs/ux/home-featured-debates-editor.md): the admin picker for Home's Featured debates. Every community debate as a checkbox row,
// the featured ones ticked, at most three. Save writes exactly the ticked ids to home.featuredDebateIds (featuredConfigApi.ts). The rules live in
// featuredEditorLogic.ts, the state in useFeaturedEditor.ts. Modal: Esc, the Cancel button and Close dismiss it; a click on the backdrop does not
// (useDialog restores focus to the opener).
import { useId, useRef } from 'react';
import { useDialog } from '../shared/useDialog';
import { FEATURED_MAX, selectionStatus } from './featuredEditorLogic';
import { FeaturedEditorList } from './FeaturedEditorList';
import { useFeaturedEditor } from './useFeaturedEditor';
import '../shared/DialogOverlay.css';
import './FeaturedEditor.css';

export function FeaturedEditor({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const searchRef = useRef<HTMLInputElement>(null);
  const { dialogRef, titleId } = useDialog({ onCancel: onClose, initialFocusRef: searchRef });
  const hintId = useId();
  const ed = useFeaturedEditor(onSaved);
  const { model } = ed;
  const filtering = ed.query.trim() !== '';
  return (
    <div className="dialog-overlay">
      <div ref={dialogRef} className="dialog featured-editor" role="dialog" aria-modal aria-labelledby={titleId}>
        <div className="featured-editor-head">
          <h3 id={titleId}>Featured debates</h3>
          <button type="button" className="btn featured-editor-close" aria-label="Close" onClick={onClose}>×</button>
        </div>
        <p className="featured-editor-lead">Choose up to {FEATURED_MAX} community debates to show on Home.</p>
        <input ref={searchRef} type="search" className="featured-editor-search" placeholder="Search debates" aria-label="Search debates" value={ed.query} onChange={(e) => ed.setQuery(e.target.value)} />
        <p className="featured-editor-status" role="status">
          {model ? selectionStatus(ed.selected.size, model.overThree) : ''}
          {model && filtering ? ` ${ed.shown} of ${ed.listed} debates.` : ''}
        </p>
        {model?.overThree && <p className="featured-editor-note" role="note">Home currently rotates through {model.poolSize} debates. Choose up to {FEATURED_MAX} to replace the rotation.</p>}
        {ed.hasMissing && <p className="featured-editor-note">Debates marked as no longer available are removed from Home when you untick them.</p>}
        <FeaturedEditorList ed={ed} hintId={hintId} atMax={ed.selected.size >= FEATURED_MAX} />
        <span id={hintId} className="featured-editor-hint">You can feature up to {FEATURED_MAX}. Untick one to choose another.</span>
        {ed.error && <p className="featured-editor-error" role="alert">{ed.error}</p>}
        <div className="dialog-actions featured-editor-actions">
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={!ed.saveEnabled} onClick={() => void ed.save()}>{ed.saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}
