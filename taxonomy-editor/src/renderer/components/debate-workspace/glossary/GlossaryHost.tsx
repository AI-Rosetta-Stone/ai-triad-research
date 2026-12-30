// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: admin surfaces of the glossary, mounted once under the provider: the floating 'Define this term' button on a
// selection (spec §4.1), the editor, the Terms list and the toast. Admin only: a non-admin sees none of it. The Terms button
// for the action bar is `GlossaryTermsButton`, which opens the list through the actions context.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useIsAdmin } from '../../../hooks/useIsAdmin';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { TermsRowsProvider, synthesisOf } from './TermsRowsContext';
import { GlossaryProvider, useGlossary } from './GlossaryContext';
import { DefineTermDialog, type TurnText } from './DefineTermDialog';
import { TermsListDialog, termRows } from './TermsListDialog';
import type { DebateGlossaryEntry } from './types';
import './glossary.css';

interface Actions { openTerms: () => void; openEditor: (entry: DebateGlossaryEntry) => void; count: number; isAdmin: boolean }
const ActionsContext = createContext<Actions | null>(null);

type Editor = { term: string; existing?: DebateGlossaryEntry } | null;

/** A selection worth a 'Define this term' button: 2-80 characters after trimming, inside one block of the debate. */
export function selectionTerm(sel: Selection | null, root: Element | null): { term: string; rect: DOMRect } | null {
  if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !root) return null;
  const term = sel.toString().replace(/\s+/g, ' ').trim();
  if (term.length < 2 || term.length > 80) return null;
  const range = sel.getRangeAt(0);
  const el = (n: Node | null): Element | null => (n instanceof Element ? n : n?.parentElement ?? null);
  const a = el(range.startContainer), b = el(range.endContainer);
  if (!a || !b || !root.contains(a) || !root.contains(b)) return null;
  const block = (e: Element) => e.closest('p, li, h4, [id^="debate-statement-body-"]');
  const ba = block(a), bb = block(b);
  if (!ba || ba !== bb) return null;
  return { term, rect: range.getBoundingClientRect() };
}

/** The provider plus the admin surfaces for one debate. `session.glossary` is the generated layer (Debate Engine, t/1527). */
export function GlossaryScope({ debate, community, children }: { debate: { id: string }; community: boolean; children: ReactNode }) {
  const generated = (debate as { glossary?: { entries?: DebateGlossaryEntry[] } }).glossary?.entries;
  return (
    <GlossaryProvider debateId={debate.id} generated={generated} community={community} entityMarks>
      <GlossaryHost>{children}</GlossaryHost>
    </GlossaryProvider>
  );
}

function GlossaryHost({ children }: { children: ReactNode }) {
  const glossary = useGlossary();
  // An admin can define terms on a community debate too (t/1567): the server returns the admin the unmerged layers and the save goes to the community route.
  // A non-admin never reaches the editor: no Define this term, no Terms list, no Edit.
  // t/3818: defining a term sends the transcript to the glossary model and searches by embedding, past a draft author's chosen company.
  const admin = useIsAdmin();
  const draftDebate = useDebateStore(s => !!s.activeDebate?.draft_test);
  const isAdmin = admin && !draftDebate;
  const transcript = useDebateStore(s => s.activeDebate?.transcript);
  const synthesis = useMemo(() => synthesisOf(transcript as never), [transcript]);
  const [editor, setEditor] = useState<Editor>(null);
  const [terms, setTerms] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [selection, setSelection] = useState<{ term: string; rect: DOMRect } | null>(null);

  const turnTexts = useMemo<TurnText[]>(
    () => (transcript ?? []).map((e, i) => ({ turn: i, text: typeof (e as { content?: unknown }).content === 'string' ? (e as { content: string }).content : '' })),
    [transcript],
  );

  useEffect(() => {
    if (!isAdmin || !glossary) { setSelection(null); return; }
    const update = () => setSelection(selectionTerm(window.getSelection(), document.querySelector('.debate-scroll-content')));
    const clear = () => setSelection(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') clear(); };
    document.addEventListener('mouseup', update);
    document.addEventListener('keyup', update);
    document.addEventListener('touchend', update);
    document.addEventListener('keydown', onKey);
    document.addEventListener('scroll', clear, true);
    return () => {
      document.removeEventListener('mouseup', update);
      document.removeEventListener('keyup', update);
      document.removeEventListener('touchend', update);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('scroll', clear, true);
    };
  }, [isAdmin, glossary]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  const openTerms = useCallback(() => setTerms(true), []);
  const openEditor = useCallback((e: DebateGlossaryEntry) => setEditor({ term: e.term, existing: e }), []);
  const actions = useMemo<Actions>(() => ({ openTerms, openEditor, count: glossary ? termRows(glossary.generated, glossary.admin).length : 0, isAdmin }), [openTerms, openEditor, glossary, isAdmin]);

  return (
    <ActionsContext.Provider value={actions}>
      <TermsRowsProvider turnTexts={turnTexts} synthesis={synthesis}>{children}</TermsRowsProvider>
      {isAdmin && glossary && selection && !editor && (
        // eslint-disable-next-line local/no-inline-style -- placed at the selection's viewport rectangle
        <button type="button" className="glossary-select-btn" style={{ top: Math.max(8, selection.rect.top - 36), left: Math.max(8, selection.rect.left) }}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { setEditor({ term: selection.term }); setSelection(null); window.getSelection()?.removeAllRanges(); }}>
          Define this term
        </button>
      )}
      {isAdmin && terms && (
        <TermsListDialog
          onClose={() => setTerms(false)}
          onAdd={() => { setTerms(false); setEditor({ term: '' }); }}
          onEdit={(e) => { setTerms(false); setEditor({ term: e.term, existing: e }); }}
          onDone={setToast}
        />
      )}
      {isAdmin && editor && (
        <DefineTermDialog initialTerm={editor.term} existing={editor.existing} turnTexts={turnTexts} onClose={() => setEditor(null)} onDone={setToast} />
      )}
      {toast && <div role="status" className="glossary-toast">{toast}</div>}
    </ActionsContext.Provider>
  );
}

export function useGlossaryActions(): Actions | null { return useContext(ActionsContext); }

/** The action bar's 'Terms' button (admin only), with the count as a muted number. */
export function GlossaryTermsButton() {
  const a = useContext(ActionsContext);
  if (!a || !a.isAdmin) return null;
  return (
    <button type="button" className="btn" onClick={a.openTerms}>
      Manage terms{a.count > 0 && <span className="glossary-muted"> {a.count}</span>}
    </button>
  );
}
