// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 (docs/ux/debate-evidence-line.md §2b): a cited title in running text is a button (persistent underline) that opens that document's card
// as a disclosure under the text. The link renderer for hrefs made by linkTitlesInText.

import { Children, isValidElement, useId, useState, type ReactNode } from 'react';
import { SourceDocCard } from './StatementSourcesLine';
import { parseSourceHref } from './sourcesOfferedCited';
import './StatementSourcesLine.css';

/** The plain text of a node. A glossary mark (or any other mark) wrapped around the title is flattened, so the button holds no nested control and the doc's rule holds: the glossary yields to the source button. */
export function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return Children.toArray(node).map(textOf).join('');
  return isValidElement(node) ? textOf((node.props as { children?: ReactNode }).children) : '';
}

export const isSourceHref = (href: string | undefined): boolean => parseSourceHref(href) !== null;

export function SourceTitleButton({ href, children }: { href: string | undefined; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const cardId = useId();
  const parsed = parseSourceHref(href);
  if (!parsed) return <>{children}</>;
  return (
    <>
      <button type="button" className="sources-text-title" aria-expanded={open} aria-controls={open ? cardId : undefined} onClick={() => setOpen(o => !o)}>{parsed.label || textOf(children)}</button>
      {open && <SourceDocCard doc={{ docId: parsed.docId, title: parsed.title, titleSource: 'doc_meta', idLike: false, url: parsed.url, year: null }} id={cardId} />}
    </>
  );
}
