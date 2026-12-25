// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532: one marked glossary term in running text: the shared `Term` with the debate's entry (Rosetta Stone, t/1531: preview and pinned
// card, text definition as text, entity card). The workspace supplies the actions: Edit opens the editor (admin), Open entity opens the
// DetailPane, a turn link scrolls the transcript to that entry. An entry that no longer resolves shows the term with no popup (SO condition 4).

import { useCallback, type ReactNode } from 'react';
import { parseEntityRefIn } from '@lib/entities/types';
import { useTopic } from '../../../topic/TopicProvider';
import { Term } from '../../shared/Term';
import { useDebateStore } from '../../../hooks/useDebateStore';
import { useGlossaryActions } from './GlossaryHost';
import { useGlossary, useGlossaryEntry } from './GlossaryContext';
import { entryLink } from '@lib/debate/glossaryLinks';
import { openLinkTarget } from '../../../utils/openLinkTarget';
import { LinkCardBody } from './LinkCardBody';
import { KIND_LABEL } from './linkPickerLogic';
import { turnLabel } from './editorLogic';
import { isEntityMarkId, isOrgMarkId, ORG_MARK_PREFIX } from './entityMarks';
import { EntityMoreInfo } from '../../shared/EntityMoreInfo';
import type { Organization } from '@lib/organizations/types';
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
  const topic = useTopic();
  const onOpenEntity = useCallback((ref: string) => {
    const parsed = parseEntityRefIn(topic, ref);
    if (parsed) useDebateStore.getState().setSelectedRef(parsed);
  }, [topic]);
  return <Term entry={entry} onOpenEntity={onOpenEntity} onTurnClick={scrollToTurn} turnLabel={turnLabel}>{children}</Term>;
}

const orgTypeLabel = (t: string): string => t.replace(/_/g, ' ');

/** The More info link of an organization: its website, or its first external link (EntityMoreInfo validates http/https and shows nothing otherwise). */
export function orgRefs(org: Organization): { label: string; url: string }[] {
  const out: { label: string; url: string }[] = [];
  if (org.url) out.push({ label: 'Website', url: org.url });
  for (const l of org.external_links ?? []) if (typeof l === 'object' && l.url) out.push({ label: l.title || l.type || 'Link', url: l.url });
  return out;
}

/** t/1921 (t/1886): an organization the debate names: the card carries the 'Organization' chip with its sub-type, its description, a More info row, and Open organization. No facts block, no Edit. */
export function OrganizationMentionTerm({ entry, org, children }: { entry: DebateGlossaryEntry; org: Organization; children: ReactNode }) {
  const card = {
    body: (
      <>
        <strong className="debate-term-title">{org.name}</strong>
        <span className="debate-term-chips"><span className="debate-term-chip">Organization</span></span>
        {org.type && <span className="debate-term-meta">{orgTypeLabel(org.type)}</span>}
        {org.description && <span className="debate-term-desc">{org.description}</span>}
        <EntityMoreInfo entity={{ external_refs: orgRefs(org) }} />
      </>
    ),
    actions: (close: (refocus?: boolean) => void) => (
      <button type="button" className="debate-term-btn" onClick={() => { close(); void openLinkTarget({ kind: 'organization', id: org.id }); }}>Open organization</button>
    ),
  };
  return <Term entry={entry} card={card} onTurnClick={scrollToTurn} turnLabel={turnLabel}>{children}</Term>;
}

/** The organization an 'org:' mark names, once the organizations have loaded. */
function orgOfMark(glossary: { orgRows: ReadonlyMap<string, Organization> } | null, id: string): Organization | undefined {
  return isOrgMarkId(id) ? glossary?.orgRows.get(id.slice(ORG_MARK_PREFIX.length)) : undefined;
}

export function GlossaryTermView({ entryId, children }: { entryId: string; children: ReactNode }) {
  const entry = useGlossaryEntry(entryId);
  const glossary = useGlossary();
  const cards = glossary?.cards;
  const actions = useGlossaryActions();
  const onEdit = useCallback((e: DebateGlossaryEntry) => actions?.openEditor(e), [actions]);
  const topic = useTopic();
  const onOpenEntity = useCallback((ref: string) => {
    const parsed = parseEntityRefIn(topic, ref);
    if (parsed) useDebateStore.getState().setSelectedRef(parsed);
  }, [topic]);
  if (!entry || (entry.kind === 'text' && !entry.definition)) return <>{children}</>;
  // The trigger is an inline-block button, which drops the spaces at the edges of its text. A find match can clip a term mid-phrase
  // (' merged '), so the edge spaces are kept outside the button (t/1609).
  const edge = typeof children === 'string' ? /^(\s*)([\s\S]*?)(\s*)$/.exec(children) : null;
  const [lead, core, trail] = edge ? [edge[1], edge[2], edge[3]] : ['', children, ''];
  // t/1697: a registry entity named in the text: the entity card (no Edit: there is no glossary entry to edit).
  const org = orgOfMark(glossary, entry.id);
  if (org) return <>{lead}<OrganizationMentionTerm entry={entry} org={org}>{core}</OrganizationMentionTerm>{trail}</>;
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
