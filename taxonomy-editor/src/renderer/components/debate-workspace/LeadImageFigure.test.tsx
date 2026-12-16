// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { LeadImage } from '@lib/debate/leadImageCredit';
import { LeadImageFigure, creditParts } from './LeadImageFigure';

const li: LeadImage = {
  source: 'openverse', openverse_id: 'x1', title: 'Policy workshop', creator: 'Data Innovation', creator_url: 'https://example.org/c',
  license: 'by', license_version: '2.0', license_url: 'https://creativecommons.org/licenses/by/2.0/', landing_url: 'https://example.org/p',
  query: 'ai policy', matched_terms: ['ai', 'policy'], alt: 'A panel at a policy workshop', content_type: 'image/jpeg', bytes: 1000,
  width: 1024, height: 681, sha256: 'a'.repeat(64), blob_key: 'debate-d1.lead.jpg', stored_at: '2026-12-15T00:00:00.000Z',
};

describe('LeadImageFigure (t/2276)', () => {
  it('renders the image with the stored alt and size, and the credit with its parts as external anchors', () => {
    render(<LeadImageFigure leadImage={li} src="data:image/jpeg;base64,AAAA" />);
    const img = screen.getByRole('img', { name: 'A panel at a policy workshop' });
    expect(img).toHaveAttribute('width', '1024');
    expect(img).toHaveAttribute('height', '681');
    const caption = screen.getByTestId('debate-lead-image').querySelector('figcaption')!;
    expect(caption.textContent).toContain('Cropped for display.');
    const links = [...caption.querySelectorAll('a')];
    expect(links.map(a => a.textContent)).toEqual(['“Policy workshop”', 'Data Innovation', 'CC BY 2.0']);
    for (const a of links) { expect(a).toHaveAttribute('target', '_blank'); expect(a).toHaveAttribute('rel', 'noopener noreferrer'); }
    expect(links[2]).toHaveAttribute('href', 'https://creativecommons.org/licenses/by/2.0/');
  });

  it('renders nothing without a lead_image or without bytes', () => {
    const { container, rerender } = render(<LeadImageFigure leadImage={undefined} src="data:x" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<LeadImageFigure leadImage={li} src={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('collapses the whole figure, caption included, when the image fails to load', () => {
    const { container } = render(<LeadImageFigure leadImage={li} src="data:image/jpeg;base64,AAAA" />);
    fireEvent.error(screen.getByRole('img'));
    expect(container).toBeEmptyDOMElement();
  });

  it('reserves the frame from the stored size while the bytes load, with no caption and nothing for assistive tech', () => {
    render(<LeadImageFigure leadImage={li} src={undefined} />);
    const pending = screen.getByTestId('debate-lead-image-pending');
    expect(pending).toHaveAttribute('aria-hidden', 'true');
    expect(pending.querySelector('.lead-image-frame')).toHaveStyle({ aspectRatio: '1024 / 681' });
    expect(pending.querySelector('figcaption')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('a failed image does not stick: after A fails, a different image B shows', () => {
    const { rerender } = render(<LeadImageFigure leadImage={li} src="data:image/jpeg;base64,AAAA" />);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.queryByTestId('debate-lead-image')).toBeNull();
    rerender(<LeadImageFigure leadImage={{ ...li, alt: 'B alt' }} src="data:image/jpeg;base64,BBBB" />);
    expect(screen.getByRole('img', { name: 'B alt' })).toHaveAttribute('src', 'data:image/jpeg;base64,BBBB');
  });

  it('links only https URLs: javascript:, data:, http: and malformed ones render as plain text', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://example.org/x', 'https://', 'https://a b.org', '//example.org']) {
      const { container } = render(<>{creditParts('Photo by Ann.', [{ label: 'Ann', url: bad }])}</>);
      expect(container.textContent).toBe('Photo by Ann.');
      expect(container.querySelector('a')).toBeNull();
    }
    const ok = render(<>{creditParts('Photo by Ann.', [{ label: 'Ann', url: 'https://example.org/a' }])}</>);
    expect(ok.container.querySelector('a')).toHaveAttribute('href', 'https://example.org/a');
  });

  it('never loses credit text when a label is not found', () => {
    const parts = creditParts('Photo by Ann.', [{ label: 'Bob', url: 'https://x.org' }, { label: 'Ann', url: 'https://y.org' }]);
    const { container } = render(<>{parts}</>);
    expect(container.textContent).toBe('Photo by Ann.');
    expect(container.querySelectorAll('a')).toHaveLength(1);
  });
});

describe('long credit labels (t/2367)', () => {
  const longTitle = 'Photograph of a very long catalogue caption that a library wrote as a full sentence, with dates, places and the names of everyone in the picture';

  it('shortLabel leaves a label up to the limit alone and cuts a longer one, keeping the closing quote', async () => {
    const { shownLabel, CREDIT_LABEL_MAX } = await import('./LeadImageFigure');
    const exact = `“${'a'.repeat(CREDIT_LABEL_MAX - 2)}”`;
    expect(exact.length).toBe(CREDIT_LABEL_MAX);
    expect(shownLabel(exact)).toBe(exact);
    const cut = shownLabel(`“${'b'.repeat(CREDIT_LABEL_MAX)}”`);
    expect(cut.endsWith('…”')).toBe(true);
    expect(cut.length).toBeLessThan(CREDIT_LABEL_MAX);
    expect(shownLabel('c'.repeat(CREDIT_LABEL_MAX + 1)).endsWith('…')).toBe(true);
  });

  it('the credit line shows the title cut, the full title in the link tooltip, the link target unchanged, and the other parts untouched', () => {
    render(<LeadImageFigure leadImage={{ ...li, title: longTitle }} src="data:image/jpeg;base64,AAAA" />);
    const caption = screen.getByTestId('debate-lead-image').querySelector('figcaption')!;
    const first = caption.querySelector('a')!;
    expect(first.textContent!.length).toBeLessThan(longTitle.length);
    expect(first.textContent!.endsWith('…”')).toBe(true);
    expect(first).toHaveAttribute('title', `“${longTitle}”`);
    expect(first).toHaveAttribute('href', 'https://example.org/p');
    expect([...caption.querySelectorAll('a')].slice(1).map(a => a.textContent)).toEqual(['Data Innovation', 'CC BY 2.0']);
    expect(caption.querySelectorAll('a[title]').length).toBe(1);
  });

  it('a short title has no tooltip and is not cut', () => {
    render(<LeadImageFigure leadImage={li} src="data:image/jpeg;base64,AAAA" />);
    const first = screen.getByTestId('debate-lead-image').querySelector('figcaption a')!;
    expect(first.textContent).toBe('“Policy workshop”');
    expect(first.hasAttribute('title')).toBe(false);
  });

  it('a long label whose link is not https is cut in a span with the tooltip, never lost', () => {
    const { container } = render(<>{creditParts(`“${longTitle}” by Ann.`, [{ label: `“${longTitle}”`, url: 'javascript:alert(1)' }], `“${longTitle}”`)}</>);
    const span = container.querySelector('span[title]')!;
    expect(span.getAttribute('title')).toBe(`“${longTitle}”`);
    expect(container.querySelector('a')).toBeNull();
  });

  it('cuts at a word boundary, not in the middle of a word', () => {
    render(<LeadImageFigure leadImage={{ ...li, title: longTitle }} src="data:image/jpeg;base64,AAAA" />);
    const shown = screen.getByTestId('debate-lead-image').querySelector('figcaption a')!.textContent!;
    expect(shown).toBe('“Photograph of a very long catalogue caption that a library wrote as a full…”');
  });

  it('never cuts the creator or the licence label, however long (attribution stays in full)', () => {
    const creator = 'A Very Long Creator Name '.repeat(8).trim();
    render(<LeadImageFigure leadImage={{ ...li, title: longTitle, creator }} src="data:image/jpeg;base64,AAAA" />);
    const links = [...screen.getByTestId('debate-lead-image').querySelectorAll('figcaption a')];
    expect(links[1].textContent).toBe(creator);
    expect(links[1].hasAttribute('title')).toBe(false);
    expect(links[2].textContent).toBe('CC BY 2.0');
  });
});
