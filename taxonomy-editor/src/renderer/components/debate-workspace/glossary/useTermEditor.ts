// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: the three async parts of the Define-this-term editor as hooks (search, draft, save). Each catch records its error
// literally (ADR-003).

import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { GlossaryBridge } from './glossaryBridge';
import type { RegistryRefusal } from '../../../bridge/debateGlossaryTypes';
import { GROUP_LABEL } from './linkPickerLogic';
import type { GlossaryState } from './GlossaryContext';
import { buildAdminEntry, buildRegistryAdd, entryId, mapSaveError, type EditorForm, type SaveFailure } from './editorLogic';
import { normTerm } from './matcher';
import type { DebateGlossaryEntry } from './types';

type FormSetter = Dispatch<SetStateAction<EditorForm>>;
export type DraftState = { kind: 'idle' } | { kind: 'drafting' } | { kind: 'drafted' } | { kind: 'failed'; reason: string };

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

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

/** A failed registry-add names the registry and says nothing was saved (the admin's text is kept); other failures map as before. */
function registryAwareFailure(err: unknown, add: ReturnType<typeof buildRegistryAdd>, addName: string): SaveFailure {
  const f = mapSaveError(err);
  if (!add) return f;
  if (f.kind === 'forbidden') return { kind: 'forbidden', message: "You don't have permission to add to this registry." };
  if (f.kind !== 'network') return f;
  const reason = asError(err).message || 'the save failed';
  return { kind: 'network', message: `Couldn't add “${addName}” to ${GROUP_LABEL[add.kind]}: ${reason}. Nothing was saved. Untick the box to save it as a debate term only.` };
}

const REGISTRY_WORD = { entity: 'Entities', organization: 'Organizations', vocabulary: 'Vocabulary' } as const;

export function useTermSave(o: {
  glossary: GlossaryState | null; form: EditorForm; existing?: DebateGlossaryEntry; turns: number[];
  draftMeta: { current: { model?: string; promptVersion?: string } }; valid: boolean;
  onDone: (m: string) => void; onClose: () => void;
}) {
  const { glossary, form, existing, turns, draftMeta, valid, onDone, onClose } = o;
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [refusals, setRefusals] = useState<RegistryRefusal[]>([]);

  const write = async (next: DebateGlossaryEntry[], message: string, add: ReturnType<typeof buildRegistryAdd> = null, addName = '') => {
    if (!glossary) return;
    setSaving(true); setFailure(null); setRefusals([]);
    try {
      const r = await glossary.saveAdmin(next, add ? { registryAdd: [add] } : undefined);
      // A guard refusal resolves with nothing written: stay open and show each one in place.
      if (r.refused?.length) { setRefusals(r.refused); return; }
      const word = add ? REGISTRY_WORD[add.kind] : '';
      onDone(r.created?.length ? `${message} Added to ${word}.` : message);
      onClose();
    } catch (err) {
      const e = asError(err);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary-editor', level: 'error', message: 'Glossary save failed', error: { name: e.name, message: e.message, stack: e.stack } });
      setFailure(registryAwareFailure(err, add, addName));
    } finally { setSaving(false); }
  };

  const save = async () => {
    if (!glossary || !valid || saving) return;
    const sameTerm = glossary.admin.find(e => normTerm(e.term) === normTerm(form.term));
    const reuse = existing?.origin === 'admin' ? existing.id : sameTerm?.id;
    const id = reuse ?? entryId(form.term, new Set(glossary.admin.map(e => e.id)));
    const next = buildAdminEntry(form, { id, turns: turns.length ? turns : existing?.source_turns ?? [], now: new Date().toISOString(), ...draftMeta.current });
    const add = buildRegistryAdd(form, id);
    await write([...glossary.admin.filter(e => e.id !== id), next], `${existing ? 'Updated' : 'Defined'} “${next.term}”.${existing || add ? '' : ' Everyone sees it now.'}`, add, next.term);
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

  return { saving, failure, setFailure, save, hide, revert, refusals, setRefusals };
}
