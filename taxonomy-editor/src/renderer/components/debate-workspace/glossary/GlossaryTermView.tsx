// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: one marked glossary term in running text: the shared `Term` with the debate's entry (Rosetta Stone, t/1531: preview and pinned
// card, text definition as text, entity card). The workspace supplies the actions: Edit opens the editor (admin), Open entity opens the
// DetailPane, a turn link scrolls the transcript to that entry. An entry that no longer resolves shows the term with no popup (SO condition 4).

import { useCallback, type ReactNode } from 'react';
import { parseEntityRef } from '@lib/entities/types';
import { Term } from '../../shared/Term';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { useGlossaryActions } from './GlossaryHost';
import { useGlossary, useGlossaryEntry } from './GlossaryContext';
import { entryLink } from '@lib/debate/glossaryLinks';
import { openLinkTarget } from '../../../utils/openLinkTarget';
import { LinkCardBody } from './LinkCardBody';
import { KIND_LABEL } from './linkPickerLogic';
import { turnLabel } from './editorLogic';
import { isEntityMarkId } from './entityMarks';
import type { DebateGlossaryEntry } from './types';
import { landOnStatement } from '../landOnStatement';

/** Land on the entry at stored index `turn` (t/1678): open it, scroll it to the top, outline it for 2 s and focus its header. */
export function scrollToTurn(turn: number): void {
  const debate = useDebateStore.getState().activeDebate;
  const entry = debate?.transcript[turn];
  if (entry) landOnStatement(debate?.id, entry.id);
}

/** A registry entity the debate mentions (no glossary entry): the same entity card, with Open entity and the turn links (t/1602). */
export function EntityMentionTerm({ entry, children }: { entry: DebateGlossaryEntry; children: ReactNode }) {
  const onOpenEntity = useCallback((ref: string) => {
    const parsed = parseEntityRef(ref);
    if (parsed) useDebateStore.getState().setSelectedRef(parsed);
  }, []);
  return <Term entry={entry} onOpenEntity={onOpenEntity} onTurnClick={scrollToTurn} turnLabel={turnLabel}>{children}</Term>;
}

export function GlossaryTermView({ entryId, children }: { entryId: string; children: ReactNode }) {
  const entry = useGlossaryEntry(entryId);
  const cards = useGlossary()?.cards;
  const actions = useGlossaryActions();
  const onEdit = useCallback((e: DebateGlossaryEntry) => actions?.openEditor(e), [actions]);
  const onOpenEntity = useCallback((ref: string) => {
    const parsed = parseEntityRef(ref);
    if (parsed) useDebateStore.getState().setSelectedRef(parsed);
  }, []);
  if (!entry || (entry.kind === 'text' && !entry.definition)) return <>{children}</>;
  // The trigger is an inline-block button, which drops the spaces at the edges of its text. A find match can clip a term mid-phrase
  // (' merged '), so the edge spaces are kept outside the button (t/1609).
  const edge = typeof children === 'string' ? /^(\s*)([\s\S]*?)(\s*)$/.exec(children) : null;
  const [lead, core, trail] = edge ? [edge[1], edge[2], edge[3]] : ['', children, ''];
  // t/1697: a registry entity named in the text: the entity card (no Edit: there is no glossary entry to edit).
  if (isEntityMarkId(entry.id)) return <>{lead}<EntityMentionTerm entry={entry}>{core}</EntityMentionTerm>{trail}</>;
  // A term linked to an organization, vocabulary term or lineage item shows the resolved link card (an entity link keeps the entity card).
  const link = entryLink(entry);
  const card = link && link.kind !== 'entity' ? {
    body: <LinkCardBody kind={link.kind} card={cards?.[entry.id]} />,
    actions: (close: (refocus?: boolean) => void) => (
      <button type="button" className="glossary-link" onClick={() => { void openLinkTarget(link, { onOpenEntity }); close(false); }}>Open {KIND_LABEL[link.kind].toLowerCase()}</button>
    ),
  } : undefined;
  return (
    <>
      {lead}
      <Term entry={entry} card={card} isAdmin={actions?.isAdmin} onEdit={actions?.isAdmin ? onEdit : undefined} onOpenEntity={onOpenEntity} onTurnClick={scrollToTurn} turnLabel={turnLabel}>
        {core}
      </Term>
      {trail}
    </>
  );
}
