// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1625 (t/1616 G; HLD §5, §10.3): the reader card of a term linked to an organization, vocabulary term or lineage item, built from the
// resolved link card (allowlisted fields only: name, kind chip, one definition or description). A card the server could not resolve says so.
// Strings are React text children, never HTML.
import type { LinkCard } from '@lib/debate/glossaryLinks';
import type { GlossaryLinkKind } from '../../../bridge/debateGlossaryTypes';
import { KIND_LABEL } from './linkPickerLogic';

export function LinkCardBody({ kind, card }: { kind: GlossaryLinkKind; card: LinkCard | undefined }) {
  const chip = <span className="glossary-chip">{KIND_LABEL[kind]}{card?.fields?.entity_type ? ` · ${card.fields.entity_type}` : ''}</span>;
  if (!card) return <><strong className="glossary-card-term">{KIND_LABEL[kind]}</strong><p className="glossary-muted">Couldn&rsquo;t load this item.</p></>;
  if (!card.found) return <><strong className="glossary-card-term">{card.label}</strong>{chip}<p className="glossary-muted">This {KIND_LABEL[kind].toLowerCase()} no longer exists.</p></>;
  return (
    <>
      <strong className="glossary-card-term">{card.label}</strong>{chip}
      {card.summary && <p className="glossary-card-body">{card.summary}</p>}
    </>
  );
}
