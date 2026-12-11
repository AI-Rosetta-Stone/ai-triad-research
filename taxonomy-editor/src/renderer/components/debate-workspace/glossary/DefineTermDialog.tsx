// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (docs/ux/debate-glossary.md §5): the 'Define this term' editor. Entity search first (best candidate preselected),
// else write a definition or draft one with AI. Definitions are plain text everywhere, preview included (SO condition 6).

import { useCallback, useMemo, useRef, useState, type RefObject } from 'react';
import { useDialog } from '../../shared/useDialog';
import { useGlossary, type GlossaryState } from './GlossaryContext';
import { glossaryBridge } from './glossaryBridge';
import type { LinkTargetRow } from '../../../bridge/debateGlossaryTypes';
import { GLOSSARY_LIMITS, type DebateGlossaryEntry } from './types';
import { normTerm, turnsMentioning } from './matcher';
import { linkProblem } from './moreInfoLinkLogic';
import { appearsInLine, blockedNames, formFromEntry, isDirty, originLine, validateForm, type EditorForm, type SaveFailure } from './editorLogic';
import { AliasField, ChoiceRadios, DefinitionPanel, PreviewCard } from './EditorPanels';
import { LinkPicker } from './LinkPicker';
import { useLinkEditor } from './useLinkEditor';
import { useFocusLinkOnRefusal } from './useFocusLinkOnRefusal';
import { AlsoAddPanel, RefusalList } from './AlsoAddPanel';
import { RejectedWarning } from './RejectedWarning';
import { useRejectedCheck } from './useRejectedCheck';
import type { RejectedMatch } from '../../../../../../lib/linkTargets/rejectedMatches';
import { useTermDraft, useTermSave } from './useTermEditor';
import '../../shared/DialogOverlay.css';
import './glossary.css';

export interface TurnText { turn: number; text: string }

interface Props {
  /** Prefilled term (from a selection); empty from 'Add term'. */
  initialTerm: string;
  /** The entry being edited (admin or generated); undefined for a new term. */
  existing?: DebateGlossaryEntry;
  turnTexts: readonly TurnText[];
  onClose: () => void;
  onDone: (message: string) => void;
}

type Confirm = null | 'discard' | 'hide' | 'revert' | 'redraft';

/** The intro line, with 'This replaces the generated definition.' when an admin entry covers a generated one. */
function introLine(glossary: GlossaryState | null, form: EditorForm, existing?: DebateGlossaryEntry): string {
  const generatedTwin = !!glossary?.generated.some(g => normTerm(g.term) === normTerm(form.term));
  const replaces = generatedTwin && existing?.origin !== 'ai';
  return `Everyone who opens this debate will see this definition.${replaces ? ' This replaces the generated definition.' : ''}`;
}

const CONFIRM_TEXT = {
  discard: 'Discard your changes?', hide: 'Readers will no longer see a popup for this term.',
  revert: 'Remove your definition and show the generated one again?', redraft: 'Replace your edits with a new draft?',
} as const;
const CONFIRM_YES = { discard: 'Discard', hide: 'Hide', revert: 'Revert', redraft: 'Replace' } as const;

function ConfirmLine({ confirm, onYes, onNo }: { confirm: Exclude<Confirm, null>; onYes: () => void; onNo: () => void }) {
  return (
    <p role="alert" className="glossary-confirm">{CONFIRM_TEXT[confirm]}{' '}
      <button type="button" className={confirm === 'discard' ? 'btn btn-danger' : 'btn'} onClick={onYes}>{CONFIRM_YES[confirm]}</button>{' '}
      <button type="button" className="btn" onClick={onNo}>{confirm === 'discard' ? 'Keep editing' : 'Keep'}</button></p>
  );
}

function FailureLine({ failure, onReload }: { failure: SaveFailure; onReload: () => void }) {
  return (
    <p role="alert" className="glossary-error">{failure.message}{' '}
      {failure.kind === 'conflict' && <button type="button" className="glossary-link" onClick={onReload}>Reload glossary</button>}</p>
  );
}

function EditActions({ adminOverGenerated, onAsk }: { adminOverGenerated: boolean; onAsk: (c: 'hide' | 'revert') => void }) {
  return (
    <div className="glossary-row">
      <button type="button" className="glossary-link" onClick={() => onAsk('hide')}>Hide this term</button>
      {adminOverGenerated && <button type="button" className="glossary-link" onClick={() => onAsk('revert')}>Revert to the generated definition</button>}
    </div>
  );
}

const termBlock = (blocked: Record<string, string>, term: string): string | null => blocked[term.trim()] ?? null;

function TermField({ inputRef, value, error, onChange }: { inputRef: RefObject<HTMLInputElement | null>; value: string; error: string | null; onChange: (v: string) => void }) {
  const len = value.trim().length;
  return (
    <>
      <label className="glossary-field">
        <span>Term</span>
        <input ref={inputRef} type="text" value={value} maxLength={200} aria-invalid={len > GLOSSARY_LIMITS.termMax || undefined} onChange={(e) => onChange(e.target.value)} />
        <span className={`glossary-count glossary-tone-${len >= 70 ? 'warn' : 'muted'}`}>{len} / {GLOSSARY_LIMITS.termMax}</span>
      </label>
      {error && <p role="alert" className="glossary-error">{error}</p>}
    </>
  );
}

function EditorTail(p: {
  turns: number[]; form: EditorForm; row: LinkTargetRow | undefined; existing?: DebateGlossaryEntry; adminOverGenerated: boolean;
  confirm: Confirm; onAsk: (c: 'hide' | 'revert') => void; onAnswer: (yes: boolean) => void;
}) {
  const line = appearsInLine(p.turns);
  return (
    <>
      {line && <p className="glossary-muted">{line}</p>}
      <p className="glossary-muted">{p.form.choice === 'link' ? 'Preview' : 'Preview: this is what readers will see'}</p>
      <PreviewCard term={p.form.term} form={p.form} row={p.row} />
      {p.existing && <p className="glossary-muted">{originLine(p.existing)}</p>}
      {p.existing && <EditActions adminOverGenerated={p.adminOverGenerated} onAsk={p.onAsk} />}
      {p.confirm && <ConfirmLine confirm={p.confirm} onYes={() => p.onAnswer(true)} onNo={() => p.onAnswer(false)} />}
    </>
  );
}

/** Outside the scrolling body, so it never covers the preview (Design t/1532#6). */
function EditorFooter({ disabled, saving, saveRef, onCancel, onSave }: { disabled: boolean; saving: boolean; saveRef: RefObject<HTMLButtonElement | null>; onCancel: () => void; onSave: () => void }) {
  return (
    <div className="dialog-actions glossary-footer">
      <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      <button type="button" ref={saveRef} className="btn btn-primary" disabled={disabled} onClick={onSave}>{saving ? 'Saving…' : 'Save'}</button>
    </div>
  );
}

const inertWhen = (on: boolean): true | undefined => (on ? true : undefined);

/** The Save button's state: busy while it saves or checks the rejected names. */
const footerFlags = (o: { canEdit: boolean; problem: unknown; saving: boolean; checking: boolean; forbidden: boolean }) => ({
  busy: o.saving || o.checking, disabled: !o.canEdit || !!o.problem || o.saving || o.checking || o.forbidden,
});

/** The footer, or (t/1783) the rejected-name warning step in its place. */
function EditorBottom(p: {
  rejected: RejectedMatch[] | null; back: () => void; addAnyway: () => void; flags: { busy: boolean; disabled: boolean };
  saveRef: RefObject<HTMLButtonElement | null>; onCancel: () => void; onSave: () => void;
}) {
  if (p.rejected) return <RejectedWarning matches={p.rejected} onBack={p.back} onAddAnyway={p.addAnyway} />;
  return <EditorFooter disabled={p.flags.disabled} saving={p.flags.busy} saveRef={p.saveRef} onCancel={p.onCancel} onSave={p.onSave} />;
}

export function DefineTermDialog({ initialTerm, existing, turnTexts, onClose, onDone }: Props) {
  const glossary = useGlossary();
  const bridge = useMemo(() => glossaryBridge(), []);
  const initial = useMemo(() => formFromEntry(existing, initialTerm), [existing, initialTerm]);
  const [form, setForm] = useState<EditorForm>(initial);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const termRef = useRef<HTMLInputElement>(null);
  const le = useLinkEditor({ bridge, glossary, form, setForm, existing });
  const choose = (c: EditorForm['choice']) => { le.choseByHand.current = true; setForm(f => ({ ...f, choice: c })); };

  // t/1783: 'Also add' an entity whose name matches a REJECTED one shows a warning step (matches) in place of the footer; Esc and 'Back to the editor' return to the form.
  const { rejected, checking, saveRef, check, back } = useRejectedCheck(bridge, form);
  const requestClose = useCallback(() => {
    if (rejected) back();
    else if (isDirty(form, initial)) setConfirm('discard');
    else onClose();
  }, [form, initial, onClose, rejected, back]);
  const { dialogRef, titleId } = useDialog({ onCancel: requestClose, initialFocusRef: termRef, closeOnEscape: confirm === null });

  const turns = useMemo(() => turnsMentioning(turnTexts, form.term, form.aliases), [turnTexts, form.term, form.aliases]);
  const problem = validateForm(form);
  const blocked = blockedNames(form);
  const { draft, run: runDraft, edited, meta } = useTermDraft(bridge, glossary, form.term, turns, setForm);
  const { saving, failure, setFailure, save, hide, revert, refusals } = useTermSave({ glossary, form, existing, turns, draftMeta: meta, valid: !problem, onDone, onClose });
  useFocusLinkOnRefusal(failure, form.choice);

  const canEdit = !!glossary && !!bridge;
  /** Save, first checking an entity add against the rejected names (a warning, never a block: a failed check saves anyway, with a WARN). */
  // t/1861: an invalid 'More info link' blocks Save (Design): its errors show and focus moves to the first invalid field; a clean or empty link saves as before.
  const [linkErrorsShown, setLinkErrorsShown] = useState(false);
  const linkIssue = form.alsoAdd && form.termKind === 'entity' ? linkProblem(form.addFields) : null;
  const trySave = async () => {
    if (linkIssue) {
      setLinkErrorsShown(true);
      const target = dialogRef.current?.querySelector<HTMLElement>(`.glossary-more-info input[aria-invalid="true"]`) ?? dialogRef.current?.querySelector<HTMLElement>('.glossary-more-info input');
      target?.focus({ preventScroll: true });
      return;
    }
    if (!(await check())) void save();
  };
  const adminOverGenerated = existing?.origin === 'admin' && !!glossary?.generated.some(g => normTerm(g.term) === normTerm(existing.term));
  const fieldError = (f: string) => (failure?.kind === 'field' && failure.field === f ? failure.message : null);
  const answer = (yes: boolean) => {
    const c = confirm; setConfirm(null);
    if (!yes || !c) return;
    if (c === 'discard') onClose(); else if (c === 'hide') hide(); else if (c === 'revert') revert(); else void runDraft();
  };

  return (
    <div className="dialog-overlay" onClick={requestClose}>
      <div ref={dialogRef} className="dialog glossary-dialog" role="dialog" aria-modal aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <h3 id={titleId}>{existing ? 'Edit term' : 'Define this term'}</h3>
        <div className="glossary-dialog-body" inert={inertWhen(!!rejected)}>
        <p className="glossary-muted">{introLine(glossary, form, existing)}</p>
        {!canEdit && <p role="alert" className="glossary-error">Glossary editing is not available in this build.</p>}

        <TermField inputRef={termRef} value={form.term} error={fieldError('term') ?? termBlock(blocked, form.term)} onChange={(term) => setForm(f => ({ ...f, term }))} />

        <AliasField aliases={form.aliases} reasons={blocked} rejected={refusals.flatMap(r => r.rejectedAliases ?? [])} onChange={(aliases) => setForm(f => ({ ...f, aliases }))} />
        <ChoiceRadios choice={form.choice} onChoose={choose}
          linkPanel={(
            <LinkPicker state={le.search.state} groups={le.search.groups} query={le.search.query} onQuery={le.search.setQuery} onRun={(q) => void le.search.run(q)} selected={form.link} current={le.current}
              onSelect={le.choose}
              onWrite={() => choose('text')} />
          )}
          textPanel={(
            <>
              <DefinitionPanel value={form.definition} draft={draft} turns={turns} canDraft={canEdit && !!form.term.trim()} fieldError={fieldError('definition')}
                onChange={(definition) => { edited.current = true; setForm(f => ({ ...f, definition })); }}
                onDraft={() => { if (draft.kind === 'drafted' && edited.current) setConfirm('redraft'); else void runDraft(); }} />
              <AlsoAddPanel form={form} caps={le.caps} duplicate={le.duplicate} typeError={problem?.field === 'type' ? problem.message : null} showLinkErrors={linkErrorsShown}
                onForm={(p) => setForm(f => ({ ...f, ...p }))}
                onLinkInstead={(row) => le.linkTo(row.kind, row.id, row)} />
            </>
          )} />
        <RefusalList refusals={refusals} onLinkInstead={(kind, id) => le.linkTo(kind, id)} />

        <EditorTail turns={turns} form={form} row={le.selectedRow} existing={existing} adminOverGenerated={adminOverGenerated}
          confirm={confirm} onAsk={setConfirm} onAnswer={answer} />
        </div>
        {/* t/1885: outside the scrolling body, so a refusal's reason is on screen wherever the body is scrolled (focus moves to the link choice, Design p/14#564). */}
        {failure && <div className="glossary-failure"><FailureLine failure={failure} onReload={() => void glossary?.reload().then(() => setFailure(null))} /></div>}
        <EditorBottom rejected={rejected} back={back} addAnyway={() => { back(); void save(); }} saveRef={saveRef} onCancel={requestClose} onSave={() => void trySave()}
          flags={footerFlags({ canEdit, problem, saving, checking, forbidden: failure?.kind === 'forbidden' })} />
      </div>
    </div>
  );
}
