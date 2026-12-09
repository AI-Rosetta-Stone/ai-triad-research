// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1708: the list area of the Featured debates picker: loading, failed, empty, no match, and the checkbox rows.
import { isRowDisabled, type EditorRow } from './featuredEditorLogic';
import type { FeaturedEditorState } from './useFeaturedEditor';

function Row({ row, ed, hintId, atMax }: { row: EditorRow; ed: FeaturedEditorState; hintId: string; atMax: boolean }) {
  const ticked = ed.selected.has(row.id);
  const disabled = ed.saving || isRowDisabled(row, ed.selected);
  return (
    <li>
      <label className={`featured-editor-row${disabled ? ' featured-editor-row--disabled' : ''}`}>
        <input type="checkbox" checked={ticked} disabled={disabled} aria-describedby={atMax && !ticked ? hintId : undefined} onChange={() => ed.toggle(row.id)} />
        <span className="featured-editor-row-text">
          <span className="featured-editor-row-title" title={row.missing ? undefined : row.title}>{row.missing ? row.id : row.title}</span>
          {row.missing
            ? <span className="featured-editor-row-meta featured-editor-row-missing">This debate is no longer available</span>
            : <span className="featured-editor-row-meta">{row.meta}</span>}
        </span>
      </label>
    </li>
  );
}

function Notice({ ed }: { ed: FeaturedEditorState }) {
  if (ed.state === 'loading') return <p role="status">Loading debates…</p>;
  if (ed.state === 'error') return <p>Couldn&apos;t load the debates. <button type="button" className="btn" onClick={ed.retry}>Retry</button></p>;
  if (ed.listed === 0 && !ed.hasMissing) return <p>There are no community debates yet.</p>;
  if (ed.query.trim() !== '' && ed.shown === 0) return <p>No debates match &ldquo;{ed.query.trim()}&rdquo;.</p>;
  return null;
}

export function FeaturedEditorList({ ed, hintId, atMax }: { ed: FeaturedEditorState; hintId: string; atMax: boolean }) {
  return (
    <div className="featured-editor-list">
      <Notice ed={ed} />
      {ed.model && (
        <ul className="featured-editor-rows">
          {ed.visible.map((r) => <Row key={r.id} row={r} ed={ed} hintId={hintId} atMax={atMax} />)}
        </ul>
      )}
    </div>
  );
}
