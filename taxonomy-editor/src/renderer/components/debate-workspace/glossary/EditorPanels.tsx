// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (docs/ux/debate-glossary.md §5): the panels of the Define-this-term editor. Presentational; state lives in the dialog.
// Everything user-written is a React text child, never HTML.

import { useState, type ReactNode } from 'react';
import type { SimilarEntity } from './glossaryBridge';
import type { DraftState, SearchState } from './useTermEditor';
import { countWords, GLOSSARY_LIMITS } from './types';
import { normTerm } from './matcher';
import { formatTurns, wordTone, type EditorForm } from './editorLogic';

export function AliasField({ aliases, onChange }: { aliases: string[]; onChange: (next: string[]) => void }) {
  const [input, setInput] = useState('');
  const full = aliases.length >= GLOSSARY_LIMITS.aliasMax;
  const add = (raw: string) => {
    const a = raw.trim();
    if (!a || full || aliases.some(x => normTerm(x) === normTerm(a))) return;
    onChange([...aliases, a]);
    setInput('');
  };
  return (
    <div className="glossary-field">
      <label htmlFor="glossary-alias">Also known as</label>
      <div className="glossary-chips">
        {aliases.map(a => (
          <span key={a} className="glossary-chip">{a}
            <button type="button" aria-label={`Remove ${a}`} onClick={() => onChange(aliases.filter(x => x !== a))}>×</button>
          </span>
        ))}
        <input id="glossary-alias" type="text" value={input} placeholder="add another…" disabled={full}
          onChange={(e) => setInput(e.target.value.replace(',', ''))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input); } }}
          onBlur={() => add(input)} />
      </div>
      <p className="glossary-muted">{full ? 'Up to 10 names.' : 'Other ways this debate refers to it. Matched ignoring case, whole words only.'}</p>
    </div>
  );
}

/** The two ways to define a term; the chosen way's panel is nested under its radio (Design t/1532#6). */
export function ChoiceRadios({ choice, onChoose, entityPanel, textPanel }: {
  choice: EditorForm['choice']; onChoose: (c: EditorForm['choice']) => void; entityPanel: ReactNode; textPanel: ReactNode;
}) {
  return (
    <fieldset className="glossary-field">
      <legend>How to define it</legend>
      <label><input type="radio" name="glossary-choice" checked={choice === 'entity'} onChange={() => onChoose('entity')} /> Link to an existing entity</label>
      {choice === 'entity' && <div className="glossary-nested">{entityPanel}</div>}
      <label><input type="radio" name="glossary-choice" checked={choice === 'text'} onChange={() => onChoose('text')} /> Write a definition</label>
      {choice === 'text' && <div className="glossary-nested">{textPanel}</div>}
    </fieldset>
  );
}

function SearchNotice({ state, empty, onRetry, onWrite }: { state: SearchState; empty: boolean; onRetry: () => void; onWrite: () => void }) {
  if (state.kind === 'searching') return <p role="status" className="glossary-muted">Looking for a similar entity…</p>;
  if (state.kind === 'failed') {
    return (
      <p role="alert" className="glossary-error">Couldn&rsquo;t search the entity list. Write a definition instead, or try again.{' '}
        <button type="button" className="glossary-link" onClick={onRetry}>Try again</button></p>
    );
  }
  if (state.kind === 'done' && empty) {
    return <p>No similar entity found. <button type="button" className="glossary-link" onClick={onWrite}>Write a definition instead</button></p>;
  }
  return null;
}

export function EntityPanel({ search, candidates, selected, onSelect, onSearch, onWrite, defaultQuery }: {
  search: SearchState; candidates: SimilarEntity[]; selected: string | null;
  onSelect: (ref: string) => void; onSearch: (q: string) => void; onWrite: () => void; defaultQuery: string;
}) {
  const [other, setOther] = useState('');
  return (
    <div className="glossary-panel">
      <SearchNotice state={search} empty={candidates.length === 0} onRetry={() => onSearch(other || defaultQuery)} onWrite={onWrite} />
      {candidates.length > 0 && (
        <div role="radiogroup" aria-label="Similar entities" className="glossary-candidates">
          {candidates.map(c => (
            <label key={c.ref} className="glossary-candidate">
              <input type="radio" name="glossary-entity" checked={selected === c.ref} onChange={() => onSelect(c.ref)} />
              <span><strong>{c.name}</strong> <span className="glossary-chip">{c.type}</span>
                <span className="glossary-clip">{c.description}</span>
                <span className="glossary-muted">similarity {c.score.toFixed(2)}</span></span>
            </label>
          ))}
        </div>
      )}
      <label className="glossary-field">
        <span>Search by another name</span>
        <input type="text" value={other} onChange={(e) => setOther(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); onSearch(other); } }} />
      </label>
    </div>
  );
}

function DraftButton({ draft, turns, disabled, onDraft }: { draft: DraftState; turns: number[]; disabled: boolean; onDraft: () => void }) {
  if (draft.kind === 'drafting') {
    return <button type="button" className="btn" disabled>Drafting{turns.length ? ` from turns ${formatTurns(turns)}` : ''}…</button>;
  }
  return <button type="button" className="btn" disabled={disabled} onClick={onDraft}>{draft.kind === 'drafted' ? 'Draft again' : 'Draft with AI'}</button>;
}

export function DefinitionPanel({ value, draft, turns, canDraft, fieldError, onChange, onDraft }: {
  value: string; draft: DraftState; turns: number[]; canDraft: boolean; fieldError: string | null;
  onChange: (v: string) => void; onDraft: () => void;
}) {
  const words = countWords(value);
  const over = words > GLOSSARY_LIMITS.definitionWords;
  return (
    <div className="glossary-panel">
      <label className="glossary-field" htmlFor="glossary-def"><span>Definition</span></label>
      <textarea id="glossary-def" rows={4} value={value} aria-busy={draft.kind === 'drafting' || undefined} onChange={(e) => onChange(e.target.value)} />
      <div className="glossary-row">
        <span role="status" className={`glossary-count glossary-tone-${wordTone(words)}`}>
          {words} / {GLOSSARY_LIMITS.definitionWords} words{over ? ' · The limit is 60 words.' : ''}
        </span>
        <span className="glossary-muted">Plain text, no formatting.</span>
        <DraftButton draft={draft} turns={turns} disabled={!canDraft} onDraft={onDraft} />
      </div>
      {draft.kind === 'drafted' && <p role="status" className="glossary-muted">AI draft: read it and edit before saving.</p>}
      {draft.kind === 'failed' && (
        <p role="alert" className="glossary-error">Couldn&rsquo;t draft this term: {draft.reason}. Write it yourself, or try again.{' '}
          <button type="button" className="glossary-link" onClick={onDraft}>Try again</button></p>
      )}
      {fieldError && <p role="alert" className="glossary-error">{fieldError}</p>}
    </div>
  );
}

/** A card-shaped preview of what readers will see. Text only: the strings are React children, never HTML. */
export function PreviewCard({ term, form, entity }: { term: string; form: EditorForm; entity: SimilarEntity | undefined }) {
  let body;
  if (form.choice === 'entity') {
    body = entity
      ? <><span className="glossary-chip">{entity.type}</span><p className="glossary-card-body">{entity.description}</p></>
      : <p className="glossary-muted">Choose an entity to preview it.</p>;
  } else {
    body = <p className="glossary-card-body">{form.definition || <span className="glossary-muted">Your definition appears here.</span>}</p>;
  }
  return (
    <div className="glossary-preview" aria-label="Preview: this is what readers will see">
      <strong className="glossary-card-term">{term.trim() || 'Term'}</strong>
      {body}
    </div>
  );
}
