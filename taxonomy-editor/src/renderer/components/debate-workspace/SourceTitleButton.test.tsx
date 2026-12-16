// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2333 §2b: a cited title in running text renders as a button that opens the document's card, with the text around it unchanged.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import Markdown from 'react-markdown';

const openExternal = vi.hoisted(() => vi.fn());
vi.mock('@bridge', () => ({ api: { openExternal } }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: () => undefined }));

import { SourceTitleButton, isSourceHref } from './SourceTitleButton';
import { linkTitlesInText, offeredDocsOf } from './sourcesOfferedCited';

const offered = (url: string | null) => offeredDocsOf(
  [{ stage: 'evidence', raw_response: '', work_product: { facts: [{ doc_id: 'd1' }], keyPoints: [] } }],
  { d1: { title: 'Frontier AI Auditing', resolved_url: url } },
);
const view = (url: string | null) => render(
  <Markdown components={{ a: ({ node: _n, ...p }) => (isSourceHref(p.href) ? <SourceTitleButton href={p.href}>{p.children}</SourceTitleButton> : <a {...p} />) }}>
    {linkTitlesInText("The paper 'Frontier AI Auditing' warns of shopping.", offered(url))}
  </Markdown>,
);

describe('SourceTitleButton in rendered markdown', () => {
  it('the title is a button inside the paragraph, the words around it unchanged, collapsed by default', () => {
    const { container } = view('https://example.org/p');
    const btn = screen.getByRole('button', { name: 'Frontier AI Auditing' });
    expect(btn).toHaveAttribute('aria-expanded', 'false');
    expect(container.querySelector('p')?.textContent).toBe("The paper 'Frontier AI Auditing' warns of shopping.");
  });
  it('opens the card in place: Open document with a URL', () => {
    view('https://example.org/p');
    fireEvent.click(screen.getByRole('button', { name: 'Frontier AI Auditing' }));
    fireEvent.click(screen.getByRole('button', { name: /Open document/ }));
    expect(openExternal).toHaveBeenCalledWith('https://example.org/p');
  });
  it('with no URL the card offers Search for it, so the title is never a dead word', () => {
    view(null);
    fireEvent.click(screen.getByRole('button', { name: 'Frontier AI Auditing' }));
    expect(screen.getByRole('button', { name: /Search for it/ })).toBeTruthy();
  });
});

describe('textOf and a mark wrapped around the title', () => {
  it('a glossary-like element inside the link text is flattened: one button, the right label, the full title on the card', () => {
    const wrapped = (
      <Markdown components={{ a: ({ node: _n, ...p }) => (isSourceHref(p.href) ? <SourceTitleButton href={p.href}><span className="glossary-match"><button type="button">Frontier AI</button></span> Auditing</SourceTitleButton> : <a {...p} />) }}>
        {linkTitlesInText("The paper 'Frontier AI Auditing' warns of shopping.", offered('https://example.org/p'))}
      </Markdown>
    );
    const { container } = render(wrapped);
    expect(container.querySelectorAll('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Frontier AI Auditing' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Frontier AI Auditing' }));
    expect(screen.getByText('Frontier AI Auditing', { selector: '.sources-doc-card-title' })).toBeTruthy();
  });
});
