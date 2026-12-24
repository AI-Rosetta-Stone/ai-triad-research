// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4640#40 item 3: the breadcrumb's markup per docs/ux/navigation-location-bar.md — a Breadcrumb
// landmark with a list, every crumb with an action clickable (the current one too, t/1851), a crumb with none plain text.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import { LocationBar } from './LocationBar';
import type { Crumb } from '../../navigation/types';
import { __resetPageTopicForTests } from '../../lib/siteAddress';

const itemCrumbs: Crumb[] = [
  { text: 'Chat', href: '/chat' },
  { text: 'How would a Safetyist see compute caps?' },
];

describe('LocationBar', () => {
  it('is a Breadcrumb nav landmark with an ordered list, one item per crumb', () => {
    render(<LocationBar crumbs={itemCrumbs} tool="chat" onUp={vi.fn()} />);
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    const list = within(nav).getByRole('list');
    expect(list.tagName).toBe('OL');
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('renders a current crumb with no action as plain text with aria-current="location"', () => {
    render(<LocationBar crumbs={itemCrumbs} tool="chat" onUp={vi.fn()} />);
    const current = screen.getByText('How would a Safetyist see compute caps?').closest('li')!;
    expect(current).toHaveAttribute('aria-current', 'location');
    expect(within(current).queryByRole('link')).toBeNull();
    expect(within(current).queryByRole('button')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('a current crumb with an onSelect is a button that keeps aria-current on its item and fires onSelect', () => {
    const onSelect = vi.fn();
    render(<LocationBar crumbs={[{ text: 'Chat', href: '/chat' }, { text: 'Round 1', onSelect }]} tool="chat" onUp={vi.fn()} />);
    const button = screen.getByRole('button', { name: 'Round 1' });
    expect(button.closest('li')).toHaveAttribute('aria-current', 'location');
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  describe('on a page under a topic prefix (t/2713)', () => {
    afterEach(() => { vi.unstubAllEnvs(); window.history.pushState(null, '', '/'); __resetPageTopicForTests(); });

    it("a crumb's link address carries the page's prefix; a click still hands onUp the unprefixed path", () => {
      vi.stubEnv('VITE_TARGET', 'web');
      __resetPageTopicForTests();
      window.history.pushState(null, '', '/t/orchard-trade/taxonomy/grw');
      const onUp = vi.fn();
      render(<LocationBar crumbs={[{ text: 'Grower', href: '/taxonomy/grw' }, { text: 'Node' }]} tool="taxonomy" onUp={onUp} />);
      const link = screen.getByRole('link', { name: 'Grower' });
      expect(link).toHaveAttribute('href', '/t/orchard-trade/taxonomy/grw');
      fireEvent.click(link);
      expect(onUp).toHaveBeenCalledWith('/taxonomy/grw');
    });
  });

  it('a current crumb with an href is a link; a click calls onUp(href)', () => {
    const onUp = vi.fn();
    render(<LocationBar crumbs={[{ text: 'Chat', href: '/chat' }, { text: 'Cruxes', href: '/cruxes' }]} tool="chat" onUp={onUp} />);
    const link = screen.getByRole('link', { name: 'Cruxes' });
    expect(link.closest('li')).toHaveAttribute('aria-current', 'location');
    fireEvent.click(link);
    expect(onUp).toHaveBeenCalledWith('/cruxes');
  });

  it('clicking an onSelect crumb does not call onUp (no history entry)', () => {
    const onUp = vi.fn();
    render(<LocationBar crumbs={[{ text: 'Chat', href: '/chat' }, { text: 'Round 1', onSelect: vi.fn() }]} tool="chat" onUp={onUp} />);
    fireEvent.click(screen.getByRole('button', { name: 'Round 1' }));
    expect(onUp).not.toHaveBeenCalled();
  });

  it('renders an up-ancestor as a real link to its collection, titled "Up to …"', () => {
    render(<LocationBar crumbs={itemCrumbs} tool="chat" onUp={vi.fn()} />);
    const link = screen.getByRole('link', { name: 'Chat' });
    expect(link).toHaveAttribute('href', '/chat');
    expect(link).toHaveAttribute('title', 'Up to Chat');
  });

  it('a plain click on an up-link navigates in place: prevents the page load and calls onUp(href)', () => {
    const onUp = vi.fn();
    render(<LocationBar crumbs={itemCrumbs} tool="chat" onUp={onUp} />);
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    fireEvent(screen.getByRole('link', { name: 'Chat' }), event);
    expect(event.defaultPrevented).toBe(true);
    expect(onUp).toHaveBeenCalledWith('/chat');
  });

  it('an ancestor without href (e.g. "Taxonomy") is plain text, not a link', () => {
    const crumbs: Crumb[] = [
      { text: 'Taxonomy' },
      { text: 'Safetyist', camp: 'saf', href: '/taxonomy/saf' },
      { text: 'AI must not erode human oversight' },
    ];
    render(<LocationBar crumbs={crumbs} tool="taxonomy" onUp={vi.fn()} />);
    expect(screen.queryByRole('link', { name: 'Taxonomy' })).toBeNull();
    expect(screen.getByText('Taxonomy')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Safetyist' })).toHaveAttribute('href', '/taxonomy/saf');
  });

  it('draws the camp dot for a crumb with a camp, hidden from assistive tech', () => {
    const { container } = render(
      <LocationBar crumbs={[{ text: 'Taxonomy' }, { text: 'Safetyist', camp: 'saf' }]} tool="taxonomy" onUp={vi.fn()} />,
    );
    const dot = container.querySelector('.nav-locbar-dot[data-camp="saf"]');
    expect(dot).not.toBeNull();
    expect(dot).toHaveAttribute('aria-hidden', 'true');
  });

  it('a single-crumb place has no links and no separators', () => {
    const { container } = render(<LocationBar crumbs={[{ text: 'Rosetta Stone' }]} tool="rosetta-stone" onUp={vi.fn()} />);
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(container.querySelectorAll('.nav-locbar-separator')).toHaveLength(0);
  });

  it('a short label on the title crumb keeps the full title in the tooltip and the accessible name (t/1804, spec section 1)', () => {
    const full = 'Senator Sanders ASI ban bill and what it means for open weights';
    // as the current crumb
    const { unmount } = render(<LocationBar crumbs={[{ text: 'Chat', href: '/chat' }, { text: 'Senator Sanders ASI…', title: full }]} tool="chat" onUp={vi.fn()} />);
    const current = screen.getByText('Senator Sanders ASI…').closest('li')!;
    expect(current).toHaveAttribute('title', full);
    expect(current).toHaveAttribute('aria-label', full);
    unmount();
    // as an ancestor of a sub-crumb
    render(<LocationBar crumbs={[{ text: 'Chat', href: '/chat' }, { text: 'Senator Sanders ASI…', title: full }, { key: 'v', text: 'Report', onSelect: vi.fn() }]} subStart={2} tool="chat" onUp={vi.fn()} />);
    const span = screen.getByText('Senator Sanders ASI…');
    expect(span).toHaveAttribute('title', full);
    expect(span).toHaveAttribute('aria-label', full);
  });
});
