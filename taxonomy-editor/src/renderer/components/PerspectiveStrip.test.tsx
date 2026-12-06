// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1385: the Home 'Meet the three perspectives' strip.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { mockOpen } = vi.hoisted(() => ({ mockOpen: vi.fn() }));
vi.mock('./perspectiveProfile/openPerspectiveProfile', () => ({ openPerspectiveProfile: mockOpen }));

import { PerspectiveStrip, PERSPECTIVE_STRIP_HEADING, PERSPECTIVE_STRIP_LEAD } from './PerspectiveStrip';
import { listPerspectiveProfiles } from '@lib/electron-shared/perspectiveProfiles/index';

beforeEach(() => mockOpen.mockClear());

describe('PerspectiveStrip (t/1385)', () => {
  it('has the heading and the lead line Comp-Linguist chose', () => {
    render(<PerspectiveStrip />);
    expect(screen.getByRole('heading', { level: 2, name: 'Meet the three perspectives' })).toBeInTheDocument();
    expect(PERSPECTIVE_STRIP_HEADING).toBe('Meet the three perspectives');
    expect(screen.getByText('Debates here use three perspectives by default. Get to know each one.')).toBeInTheDocument();
    expect(PERSPECTIVE_STRIP_LEAD).not.toMatch(/Every debate/);
  });

  it('shows three cards in the fixed order Accelerationist, Safetyist, Skeptic, each an h3 with its name', () => {
    render(<PerspectiveStrip />);
    const cards = screen.getAllByRole('listitem');
    expect(cards).toHaveLength(3);
    expect(cards.map(c => within(c).getByRole('heading', { level: 3 }).textContent)).toEqual(['Accelerationist', 'Safetyist', 'Skeptic']);
  });

  it('shows each camp\'s summary and how-they-argue line verbatim from the profiles data, unclamped', () => {
    render(<PerspectiveStrip />);
    const cards = screen.getAllByRole('listitem');
    listPerspectiveProfiles().forEach(({ profile }, i) => {
      expect(within(cards[i]).getByText(profile.summary)).toBeInTheDocument();
      expect(cards[i].textContent).not.toContain('How they argue');
      expect(cards[i].textContent).not.toContain(profile.howTheyArgueLine);
    });
  });

  it('has one equal button per card, named "Read the profile: <camp>", and it opens that camp\'s profile', async () => {
    render(<PerspectiveStrip />);
    const buttons = screen.getAllByRole('button');
    expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual(['Read the profile: Accelerationist', 'Read the profile: Safetyist', 'Read the profile: Skeptic']);
    expect(buttons.every(b => b.textContent === 'Read the profile')).toBe(true);
    expect(new Set(buttons.map(b => b.className)).size).toBe(1); // no card is primary or highlighted
    await userEvent.click(screen.getByRole('button', { name: 'Read the profile: Skeptic' }));
    expect(mockOpen).toHaveBeenCalledTimes(1);
    expect(mockOpen).toHaveBeenCalledWith({ camp: 'skeptic' });
    await userEvent.click(screen.getByRole('button', { name: 'Read the profile: Accelerationist' }));
    expect(mockOpen).toHaveBeenLastCalledWith({ camp: 'accelerationist' });
  });

  it('does not open anything when the card itself (not its button) is clicked', () => {
    render(<PerspectiveStrip />);
    fireEvent.click(screen.getAllByRole('listitem')[1]);
    fireEvent.click(screen.getByText(listPerspectiveProfiles()[1].profile.summary));
    expect(mockOpen).not.toHaveBeenCalled();
  });
});
