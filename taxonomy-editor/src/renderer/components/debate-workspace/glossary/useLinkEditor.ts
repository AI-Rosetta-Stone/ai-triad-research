// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625: the link side of the Edit term dialog as one hook: the search, the capabilities, the duplicate check, the current link's card, the row
// the preview shows, and the choose / link-instead handlers. Keeps the dialog itself small.
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { entryLink } from '@lib/debate/glossaryLinks';
import type { GlossaryLinkCapabilities, GlossaryLinkKind, LinkTargetGroup, LinkTargetRow } from '../../../bridge/debateGlossaryTypes';
import type { GlossaryBridge } from './glossaryBridge';
import type { GlossaryState } from './GlossaryContext';
import type { EditorForm } from './editorLogic';
import type { DebateGlossaryEntry } from './types';
import { sameLink } from './linkPickerLogic';
import { useLinkCapabilities, useLinkSearch, useRegistryDuplicate, type LinkRef } from './useLinkSearch';

/** t/1885: the link kinds this build lets a save use. Only entities until the capabilities say otherwise (null = not known yet), so the dialog never offers a link the save refuses. */
export function offeredGroups(groups: LinkTargetGroup[], caps: GlossaryLinkCapabilities | null): LinkTargetGroup[] {
  return caps?.nonEntityLinks ? groups : groups.filter(g => g.kind === 'entity');
}

export function useLinkEditor(o: {
  bridge: GlossaryBridge | null; glossary: GlossaryState | null; form: EditorForm; setForm: Dispatch<SetStateAction<EditorForm>>; existing?: DebateGlossaryEntry;
}) {
  const { bridge, glossary, form, setForm, existing } = o;
  const choseByHand = useRef(existing?.kind === 'entity');
  const [preview, setPreview] = useState<LinkTargetRow | undefined>(undefined);
  const caps = useLinkCapabilities(bridge);
  const capsRef = useRef(caps);
  capsRef.current = caps;
  const onPreselect = useCallback((link: LinkRef) => {
    if (link.kind !== 'entity' && !capsRef.current?.nonEntityLinks) return; // t/1885: never preselect a kind the build refuses
    setForm(f => (f.link ? f : { ...f, choice: 'link', link }));
  }, [setForm]);
  const found = useLinkSearch({ bridge, term: form.term, aliases: form.aliases, skipAuto: existing?.kind === 'text', choseByHand, onPreselect });
  const search = { ...found, groups: offeredGroups(found.groups, caps) };
  const duplicate = useRegistryDuplicate(bridge, form.choice === 'text' ? form.termKind : null, form.term, form.aliases);
  const card = existing ? glossary?.cards[existing.id] : undefined;
  const link = existing ? entryLink(existing) : undefined;
  const current: LinkTargetRow | null = link && card?.found ? { kind: link.kind, id: link.id, label: card.label, matchReason: 'exact', description: card.summary } : null;
  const rows = search.groups.flatMap(g => ('rows' in g ? g.rows : []));
  const selectedRow = rows.find(r => sameLink(r, form.link)) ?? (sameLink(current, form.link) ? current ?? undefined : preview);
  const choose = (row: LinkTargetRow) => { choseByHand.current = true; setPreview(row); setForm(f => ({ ...f, link: { kind: row.kind, id: row.id } })); };
  const linkTo = (kind: GlossaryLinkKind, id: string, row?: LinkTargetRow) => {
    choseByHand.current = true; setPreview(row);
    setForm(f => ({ ...f, choice: 'link', link: { kind, id }, alsoAdd: false }));
  };
  return { choseByHand, search, caps, duplicate, current, selectedRow, choose, linkTo };
}
