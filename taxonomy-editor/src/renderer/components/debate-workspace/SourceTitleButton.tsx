// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2b): a cited title in running text is a button (persistent underline) that opens that document's card
// as a disclosure. The card is a BLOCK directly after the paragraph holding the title (Design, p/14#634): it never sits inside the sentence.
// The link renderer for hrefs made by linkTitlesInText; withSourceCards wraps the markdown paragraph so it can render the cards after itself.

import { Children, createContext, isValidElement, useCallback, useContext, useId, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { SourceDocCard } from './StatementSourcesLine';
import { parseSourceHref } from './sourcesOfferedCited';
import type { OfferedDoc } from './sourcesOfferedCited';
import './StatementSourcesLine.css';

/** The plain text of a node. A glossary mark (or any other mark) wrapped around the title is flattened, so the button holds no nested control and the doc's rule holds: the glossary yields to the source button. */
export function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return Children.toArray(node).map(textOf).join('');
  return isValidElement(node) ? textOf((node.props as { children?: ReactNode }).children) : '';
}

export const isSourceHref = (href: string | undefined): boolean => parseSourceHref(href) !== null;

interface OpenCard { id: string; doc: OfferedDoc }
const CardsContext = createContext<{ open: OpenCard[]; toggle: (card: OpenCard) => void } | null>(null);

/** Wraps a markdown paragraph component: the source cards opened from titles inside it render as blocks right after it. */
export function withSourceCards<P extends object>(Paragraph: ComponentType<P> | undefined): ComponentType<P> {
  const Base = (Paragraph ?? 'p') as ComponentType<P>;
  return function ParagraphWithSourceCards(props: P) {
    const [open, setOpen] = useState<OpenCard[]>([]);
    const toggle = useCallback((card: OpenCard) => setOpen(o => (o.some(c => c.id === card.id) ? o.filter(c => c.id !== card.id) : [...o, card])), []);
    const value = useMemo(() => ({ open, toggle }), [open, toggle]);
    return (
      <CardsContext.Provider value={value}>
        <Base {...props} />
        {open.map(c => <SourceDocCard key={c.id} doc={c.doc} id={c.id} />)}
      </CardsContext.Provider>
    );
  };
}

export function SourceTitleButton({ href, children }: { href: string | undefined; children?: ReactNode }) {
  const host = useContext(CardsContext);
  const [localOpen, setLocalOpen] = useState(false);
  const cardId = useId();
  const parsed = parseSourceHref(href);
  if (!parsed) return <>{children}</>;
  const doc: OfferedDoc = { docId: parsed.docId, title: parsed.title, titleSource: 'doc_meta', idLike: false, url: parsed.url, year: null };
  const open = host ? host.open.some(c => c.id === cardId) : localOpen;
  const onClick = () => (host ? host.toggle({ id: cardId, doc }) : setLocalOpen(o => !o));
  return (
    <>
      <button type="button" className="sources-text-title" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={onClick}>{parsed.label || textOf(children)}</button>
      {!host && localOpen && <SourceDocCard doc={doc} id={cardId} />}
    </>
  );
}
