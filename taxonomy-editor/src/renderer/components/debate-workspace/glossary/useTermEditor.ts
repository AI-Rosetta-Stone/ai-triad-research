// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the three async parts of the Define-this-term editor as hooks (search, draft, save). Each catch records its error
// literally (ADR-003).

import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { GlossaryBridge, SimilarEntity } from './glossaryBridge';
import type { GlossaryState } from './GlossaryContext';
import { buildAdminEntry, entryId, mapSaveError, type EditorForm, type SaveFailure } from './editorLogic';
import { normTerm } from './matcher';
import type { DebateGlossaryEntry } from './types';

type FormSetter = Dispatch<SetStateAction<EditorForm>>;
export type SearchState = { kind: 'idle' } | { kind: 'searching' } | { kind: 'done' } | { kind: 'failed' };
export type DraftState = { kind: 'idle' } | { kind: 'drafting' } | { kind: 'drafted' } | { kind: 'failed'; reason: string };

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** Entity search: on open with a term, and again (debounced 400 ms) when the term changes. The best candidate is preselected
 *  until the admin chooses by hand. */
export function useTermSearch(bridge: GlossaryBridge | null, term: string, skipAuto: boolean, choseByHand: { current: boolean }, setForm: FormSetter) {
  const [search, setSearch] = useState<SearchState>({ kind: 'idle' });
  const [candidates, setCandidates] = useState<SimilarEntity[]>([]);
  const seq = useRef(0);
  const first = useRef(true);

  const run = useCallback(async (q: string) => {
    const query = q.trim();
    if (!query || !bridge) { setCandidates([]); setSearch({ kind: 'done' }); return; }
    const mine = ++seq.current;
    setSearch({ kind: 'searching' });
    try {
      const items = await bridge.findSimilarEntities(query);
      if (mine !== seq.current) return;
      setCandidates(items);
      setSearch({ kind: 'done' });
      const best = items.find(i => i.best);
      if (!choseByHand.current && best) {
        setForm(f => (items.some(i => i.ref === f.entityRef) ? f : { ...f, choice: 'entity', entityRef: best.ref }));
      }
    } catch (err) {
      const e = asError(err);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'error', message: 'Entity search failed in the glossary editor', error: { name: e.name, message: e.message, stack: e.stack } });
      if (mine === seq.current) setSearch({ kind: 'failed' });
    }
  }, [bridge, choseByHand, setForm]);

  useEffect(() => {
    if (skipAuto) return;
    const delay = first.current ? 0 : 400;
    first.current = false;
    const t = setTimeout(() => { void run(term); }, delay);
    return () => clearTimeout(t);
  }, [term, run, skipAuto]);

  return { search, candidates, run };
}

export function useTermDraft(bridge: GlossaryBridge | null, glossary: GlossaryState | null, term: string, turns: number[], setForm: FormSetter) {
  const [draft, setDraft] = useState<DraftState>({ kind: 'idle' });
  const edited = useRef(false);
  const meta = useRef<{ model?: string; promptVersion?: string }>({});

  const run = useCallback(async () => {
    if (!bridge || !glossary) return;
    setDraft({ kind: 'drafting' });
    try {
      const r = await bridge.draftGlossaryDefinition(glossary.debateId, { term: term.trim(), turns: turns.length ? turns : undefined });
      edited.current = false;
      meta.current = { model: r.model, promptVersion: r.prompt_version };
      setForm(f => ({ ...f, definition: r.definition, draftedByAi: true }));
      setDraft({ kind: 'drafted' });
    } catch (err) {
      const e = asError(err);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'error', message: 'Glossary definition draft failed', error: { name: e.name, message: e.message, stack: e.stack } });
      setDraft({ kind: 'failed', reason: e.message || 'the draft service did not answer' });
    }
  }, [bridge, glossary, term, turns, setForm]);

  return { draft, run, edited, meta };
}

export function useTermSave(o: {
  glossary: GlossaryState | null; form: EditorForm; existing?: DebateGlossaryEntry; turns: number[];
  draftMeta: { current: { model?: string; promptVersion?: string } }; valid: boolean;
  onDone: (m: string) => void; onClose: () => void;
}) {
  const { glossary, form, existing, turns, draftMeta, valid, onDone, onClose } = o;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);

  const write = async (next: DebateGlossaryEntry[], message: string) => {
    if (!glossary) return;
    setSaving(true); setFailure(null);
    try {
      await glossary.saveAdmin(next);
      onDone(message);
      onClose();
    } catch (err) {
      const e = asError(err);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'error', message: 'Glossary save failed', error: { name: e.name, message: e.message, stack: e.stack } });
      setFailure(mapSaveError(err));
    } finally { setSaving(false); }
  };

  const save = async () => {
    if (!glossary || !valid || saving) return;
    const sameTerm = glossary.admin.find(e => normTerm(e.term) === normTerm(form.term));
    const reuse = existing?.origin === 'admin' ? existing.id : sameTerm?.id;
    const id = reuse ?? entryId(form.term, new Set(glossary.admin.map(e => e.id)));
    const next = buildAdminEntry(form, { id, turns: turns.length ? turns : existing?.source_turns ?? [], now: new Date().toISOString(), ...draftMeta.current });
    await write([...glossary.admin.filter(e => e.id !== id), next], `${existing ? 'Updated' : 'Defined'} “${next.term}”.${existing ? '' : ' Everyone sees it now.'}`);
  };

  const hide = () => {
    if (!glossary || !existing) return;
    const hidden: DebateGlossaryEntry = { ...existing, origin: 'admin', suppressed: true, updated_at: new Date().toISOString() };
    void write([...glossary.admin.filter(e => e.id !== existing.id), hidden], `Hid “${existing.term}”.`);
  };
  const revert = () => {
    if (!glossary || !existing) return;
    void write(glossary.admin.filter(e => e.id !== existing.id), `Showing the generated definition of “${existing.term}” again.`);
  };

  return { saving, failure, setFailure, save, hide, revert };
}
