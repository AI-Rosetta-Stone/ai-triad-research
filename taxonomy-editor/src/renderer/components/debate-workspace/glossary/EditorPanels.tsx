// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (docs/ux/debate-glossary.md §5): the panels of the Define-this-term editor. Presentational; state lives in the dialog.
// Everything user-written is a React text child, never HTML.

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { LinkTargetRow } from '../../../bridge/debateGlossaryTypes';
import { LinkPreviewBody } from './LinkPicker';
import type { DraftState } from './useTermEditor';
import { countWords, GLOSSARY_LIMITS } from './types';
import { normTerm } from './matcher';
import { formatTurns, wordTone, type EditorForm } from './editorLogic';

export function AliasField({ aliases, rejected = [], reasons = {}, onChange }: { aliases: string[]; rejected?: readonly string[]; reasons?: Record<string, string>; onChange: (next: string[]) => void }) {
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
          <span key={a} className={`glossary-chip${rejected.includes(a) || reasons[a] ? ' glossary-chip-invalid' : ''}`} aria-invalid={rejected.includes(a) || !!reasons[a] || undefined}>{a}
            <button type="button" aria-label={`Remove ${a}`} onClick={() => onChange(aliases.filter(x => x !== a))}>×</button>
          </span>
        ))}
        <input id="glossary-alias" type="text" value={input} placeholder="add another…" disabled={full}
          onChange={(e) => setInput(e.target.value.replace(',', ''))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(input); } }}
          onBlur={() => add(input)} />
      </div>
      {aliases.filter(a => reasons[a]).map(a => <p key={a} role="alert" className="glossary-error">{reasons[a]}</p>)}
      <p className="glossary-muted">{full ? 'Up to 10 names.' : 'Other ways this debate refers to it. Matched ignoring case, whole words only.'}</p>
    </div>
  );
}

/** The two ways to define a term; the chosen way's panel is nested under its radio (Design t/1532#6). */
export function ChoiceRadios({ choice, onChoose, linkPanel, textPanel }: {
  choice: EditorForm['choice']; onChoose: (c: EditorForm['choice']) => void; linkPanel: ReactNode; textPanel: ReactNode;
}) {
  return (
    <fieldset className="glossary-field">
      <legend>How to define it</legend>
      <label><input type="radio" name="glossary-choice" checked={choice === 'link'} onChange={() => onChoose('link')} /> Link to an existing item</label>
      {choice === 'link' && <div className="glossary-nested">{linkPanel}</div>}
      <label><input type="radio" name="glossary-choice" checked={choice === 'text'} onChange={() => onChoose('text')} /> Write a definition</label>
      {choice === 'text' && <div className="glossary-nested">{textPanel}</div>}
    </fieldset>
  );
}

function DraftButton({ draft, turns, disabled, onDraft }: { draft: DraftState; turns: number[]; disabled: boolean; onDraft: () => void }) {
  if (draft.kind === 'drafting') {
    return <button type="button" className="btn" disabled>Drafting{turns.length ? ` from turns ${formatTurns(turns)}` : ''}…</button>;
  }
  return <button type="button" className="btn" disabled={disabled} onClick={onDraft}>{draft.kind === 'drafted' ? 'Draft again' : 'Draft with AI'}</button>;
}

/** t/1818 (PI request): the Definition box never scrolls inside; this is its floor in rows. */
export const DEFINITION_MIN_ROWS = 6;

/**
 * t/1818: sizes a textarea to its whole content, never below its `rows` floor, so the reader never
 * scrolls inside it (the dialog body scrolls instead). Re-fits when the text changes (typing,
 * Draft again) and when the window resizes (the width sets the line count).
 */
function useGrowToFit(ref: RefObject<HTMLTextAreaElement | null>, value: string): void {
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto'; // back to the rows floor, so scrollHeight measures the content
    const cs = window.getComputedStyle(el);
    const borders = (parseFloat(cs.borderTopWidth) || 0) + (parseFloat(cs.borderBottomWidth) || 0);
    if (el.scrollHeight > el.clientHeight) el.style.height = `${el.scrollHeight + borders}px`;
  };
  useLayoutEffect(fit, [value]); // value is the trigger; fit reads only the ref
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
}

export function DefinitionPanel({ value, draft, turns, canDraft, fieldError, onChange, onDraft }: {
  value: string; draft: DraftState; turns: number[]; canDraft: boolean; fieldError: string | null;
  onChange: (v: string) => void; onDraft: () => void;
}) {
  const words = countWords(value);
  const over = words > GLOSSARY_LIMITS.definitionWords;
  const boxRef = useRef<HTMLTextAreaElement>(null);
  useGrowToFit(boxRef, value);
  return (
    <div className="glossary-panel">
      <label className="glossary-field" htmlFor="glossary-def"><span>Definition</span></label>
      <textarea ref={boxRef} id="glossary-def" rows={DEFINITION_MIN_ROWS} value={value} aria-busy={draft.kind === 'drafting' || undefined} onChange={(e) => onChange(e.target.value)} />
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
export function PreviewCard({ term, form, row }: { term: string; form: EditorForm; row: LinkTargetRow | undefined }) {
  const body = form.choice === 'link'
    ? <LinkPreviewBody row={row} />
    : <p className="glossary-card-body">{form.definition || <span className="glossary-muted">Your definition appears here.</span>}</p>;
  return (
    <div className="glossary-preview" aria-label={form.choice === 'link' ? 'Preview' : 'Preview: this is what readers will see'}>
      <strong className="glossary-card-term">{term.trim() || 'Term'}</strong>
      {body}
    </div>
  );
}
