// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625 (Design docs/ux/debate-glossary.md §12; t/1616 G): the 'Link to' picker across every registry. One search field, then one radio
// group across all result groups (arrows move through every row), a kind badge in words, a muted match reason, no score. Everything here
// is a React text child, never HTML. Presentational: the search state lives in useLinkSearch, the choice in the dialog.
import { useId, useRef, useState } from 'react';
import type { GlossaryLinkKind, LinkTargetGroup, LinkTargetRow } from '../../../bridge/debateGlossaryTypes';
import type { LinkSearchState, LinkRef } from './useLinkSearch';
import { failedGroups, GROUP_LABEL, KIND_LABEL, orderGroups, REASON_LABEL, rowAccessibleName, sameLink, shownGroups } from './linkPickerLogic';

function ResultRow({ row, selected, onSelect }: { row: LinkTargetRow; selected: boolean; onSelect: (r: LinkTargetRow) => void }) {
  return (
    <label className="glossary-candidate glossary-link-row">
      <input type="radio" name="glossary-link" checked={selected} aria-label={rowAccessibleName(row)} onChange={() => onSelect(row)} />
      <span className="glossary-link-main">
        <strong>{row.label}</strong>{' '}
        <span className="glossary-chip">{KIND_LABEL[row.kind]}{row.kind === 'entity' && row.entityType ? ` · ${row.entityType}` : ''}</span>{' '}
        <span className="glossary-muted">{REASON_LABEL[row.matchReason]}</span>
        {row.description && <span className="glossary-clip">{row.description}</span>}
      </span>
    </label>
  );
}

function Groups({ groups, current, selected, onSelect }: { groups: ReturnType<typeof shownGroupsOf>; current: LinkTargetRow | null; selected: LinkRef | null; onSelect: (r: LinkTargetRow) => void }) {
  const [expanded, setExpanded] = useState<ReadonlySet<GlossaryLinkKind>>(new Set());
  const shown = shownGroups(groups, expanded);
  return (
    <div role="radiogroup" aria-label="Link targets" className="glossary-candidates">
      {current && (
        <div className="glossary-link-group">
          <h4 className="glossary-link-heading">Current link</h4>
          <ResultRow row={current} selected={sameLink(current, selected)} onSelect={onSelect} />
        </div>
      )}
      {shown.map(g => (
        <div key={g.kind} className="glossary-link-group">
          <h4 className="glossary-link-heading">{GROUP_LABEL[g.kind]}</h4>
          {g.rows.map(r => <ResultRow key={`${r.kind}:${r.id}`} row={r} selected={sameLink(r, selected)} onSelect={onSelect} />)}
          {g.hidden > 0 && (
            <button type="button" className="glossary-link glossary-show-more" onClick={() => setExpanded(new Set([...expanded, g.kind]))}>Show {g.hidden} more</button>
          )}
        </div>
      ))}
    </div>
  );
}
const shownGroupsOf = orderGroups;

function Notices({ state, groups, empty, onRetry, onWrite }: { state: LinkSearchState; groups: readonly LinkTargetGroup[]; empty: boolean; onRetry: () => void; onWrite: () => void }) {
  const failed = failedGroups(groups);
  if (state.kind === 'failed' || (failed.length > 0 && failed.length === groups.length)) {
    return (
      <p role="alert" className="glossary-error">Couldn&rsquo;t search. Write a definition instead, or try again.{' '}
        <button type="button" className="glossary-link" onClick={onRetry}>Try again</button></p>
    );
  }
  return (
    <>
      {failed.map(f => (
        <p key={f.kind} className="glossary-muted">Couldn&rsquo;t search {GROUP_LABEL[f.kind].toLowerCase()}.{' '}
          <button type="button" className="glossary-link" onClick={onRetry}>Try again</button></p>
      ))}
      {state.kind === 'done' && empty && (
        <>
          <p>No match. <button type="button" className="glossary-link" onClick={onWrite}>Write a definition instead</button></p>
          <p className="glossary-muted">Try the full name or a short form of it.</p>
        </>
      )}
    </>
  );
}

export function LinkPicker({ state, groups, query, onQuery, onRun, selected, current, onSelect, onWrite }: {
  state: LinkSearchState; groups: readonly LinkTargetGroup[]; query: string; onQuery: (q: string) => void; onRun: (q: string) => void;
  selected: LinkRef | null; current: LinkTargetRow | null; onSelect: (r: LinkTargetRow) => void; onWrite: () => void;
}) {
  const ordered = orderGroups(groups);
  const total = ordered.reduce((n, g) => n + g.rows.length, 0);
  const root = useRef<HTMLFieldSetElement>(null);
  const legendId = useId();
  const inResults = current ? ordered.some(g => g.rows.some(r => sameLink(r, current))) : false;
  const shownCurrent = current && !inResults ? current : null;
  const announce = state.kind === 'searching' ? 'Searching…' : state.kind === 'done' ? (total ? `${total} result${total === 1 ? '' : 's'}` : 'No results') : '';
  return (
    <fieldset ref={root} className="glossary-panel glossary-picker" aria-labelledby={legendId}>
      <legend id={legendId}>Choose what to link to</legend>
      <label className="glossary-field">
        <span>Search by another name</span>
        <input type="text" value={query} onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); onRun(query); }
            if (e.key === 'ArrowDown') { e.preventDefault(); root.current?.querySelector<HTMLInputElement>('input[type=radio]')?.focus(); }
          }} />
      </label>
      <p role="status" className="glossary-muted">{announce}</p>
      <Notices state={state} groups={groups} empty={total === 0 && !shownCurrent} onRetry={() => onRun(query)} onWrite={onWrite} />
      {(total > 0 || shownCurrent) && <Groups groups={ordered} current={shownCurrent} selected={selected} onSelect={onSelect} />}
    </fieldset>
  );
}

/** A card-shaped look at the chosen item: name, kind chip, and the one description the search returned (allowlisted: nothing else is drawn). */
export function LinkPreviewBody({ row }: { row: LinkTargetRow | undefined }) {
  if (!row) return <p className="glossary-muted">Choose something to preview it.</p>;
  return (
    <>
      <span className="glossary-chip">{KIND_LABEL[row.kind]}{row.kind === 'entity' && row.entityType ? ` · ${row.entityType}` : ''}</span>
      {row.description && <p className="glossary-card-body">{row.description}</p>}
    </>
  );
}
