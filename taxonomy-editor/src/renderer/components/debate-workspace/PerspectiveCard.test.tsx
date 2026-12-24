// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1386 (Design spec t/1386#1, p/409#40): the perspective chip and its 'About this perspective' card.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

const shared = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../perspectiveProfile/openPerspectiveProfile', () => ({ openPerspectiveProfile: shared.open }));
import { getPerspectiveProfile } from '@lib/electron-shared/perspectiveProfiles';
import { PerspectiveChip, PERSPECTIVE_CARD_TITLE, READ_FULL_PROFILE, CHIP_NAME_SUFFIX } from './PerspectiveCard';

const openProfile = vi.fn();
const chip = (name: RegExp | string) => screen.getByRole('button', { name });
const card = () => screen.queryByRole('dialog', { name: PERSPECTIVE_CARD_TITLE });

beforeEach(() => { openProfile.mockClear(); Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 }); });

describe('PerspectiveChip (t/1386)', () => {
  it('its accessible name is the visible text plus a hidden " about this perspective", with no aria-label', () => {
    render(<PerspectiveChip camp="accelerationist" openProfile={openProfile}>Accelerationist (6)</PerspectiveChip>);
    const b = chip('Accelerationist (6) about this perspective');
    expect(b.hasAttribute('aria-label')).toBe(false);
    expect(b.querySelector('.perspective-chip-sr')?.textContent).toBe(CHIP_NAME_SUFFIX);
    expect(b.getAttribute('aria-haspopup')).toBe('dialog');
    expect(b.getAttribute('aria-expanded')).toBe('false');
  });
  it('t/1399: nameSuffix replaces the hidden words, so a visible "About" trigger is not named "About … about this perspective"', () => {
    render(<PerspectiveChip camp="safetyist" openProfile={openProfile} nameSuffix="Safetyist perspective">About</PerspectiveChip>);
    const b = chip('About Safetyist perspective');
    expect(b.querySelector('.perspective-chip-sr')?.textContent).toBe('Safetyist perspective');
  });

  it('keeps the surface\'s own classes and adds the openable cue', () => {
    render(<PerspectiveChip camp="skeptic" openProfile={openProfile} className="syn-camp-chip">Skeptic</PerspectiveChip>);
    expect(chip(/^Skeptic/).className).toBe('perspective-chip syn-camp-chip');
  });

  it('a click opens the card: camp name, the full popover summary, and Read the full profile; a second click closes it', () => {
    render(<PerspectiveChip camp="safetyist" openProfile={openProfile}>Safetyist</PerspectiveChip>);
    fireEvent.click(chip(/^Safetyist/));
    const c = card()!;
    expect(c).toBeTruthy();
    expect(chip(/^Safetyist/).getAttribute('aria-expanded')).toBe('true');
    expect(within(c).getByText('Safetyist')).toBeTruthy();
    expect(within(c).getByText(getPerspectiveProfile('safetyist').popoverSummary)).toBeTruthy();
    expect(within(c).getByRole('button', { name: READ_FULL_PROFILE })).toBeTruthy();
    fireEvent.click(chip(/^Safetyist/));
    expect(card()).toBeNull();
  });

  it('Esc closes the card and focus returns to the chip', () => {
    render(<PerspectiveChip camp="skeptic" openProfile={openProfile}>Skeptic</PerspectiveChip>);
    fireEvent.click(chip(/^Skeptic/));
    expect(card()).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(card()).toBeNull();
    expect(document.activeElement).toBe(chip(/^Skeptic/));
  });

  it('Read the full profile closes the card and opens the profile for that camp', () => {
    render(<PerspectiveChip camp="accelerationist" openProfile={openProfile}>Accelerationist</PerspectiveChip>);
    fireEvent.click(chip(/^Accelerationist/));
    fireEvent.click(screen.getByRole('button', { name: READ_FULL_PROFILE }));
    expect(openProfile).toHaveBeenCalledWith({ camp: 'accelerationist' });
    expect(card()).toBeNull();
  });

  it('with no openProfile given, Read the full profile calls the one shared opener (t/1384)', () => {
    shared.open.mockClear();
    render(<PerspectiveChip camp="skeptic">Skeptic</PerspectiveChip>);
    fireEvent.click(chip(/^Skeptic/));
    fireEvent.click(screen.getByRole('button', { name: READ_FULL_PROFILE }));
    expect(shared.open).toHaveBeenCalledWith({ camp: 'skeptic' });
  });

  it('inside a row, opening the card does not toggle the row', () => {
    const rowToggle = vi.fn();
    render(<div role="presentation" onClick={rowToggle}><PerspectiveChip camp="skeptic" openProfile={openProfile}>Skeptic</PerspectiveChip></div>);
    fireEvent.click(chip(/^Skeptic/));
    expect(card()).toBeTruthy();
    expect(rowToggle).not.toHaveBeenCalled();
  });

  it('the summary is the data module\'s popoverSummary for each camp, unclamped', () => {
    for (const camp of ['accelerationist', 'safetyist', 'skeptic'] as const) {
      const { unmount } = render(<PerspectiveChip camp={camp} openProfile={openProfile}>{camp}</PerspectiveChip>);
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${camp}`) }));
      const p = within(card()!).getByText(getPerspectiveProfile(camp).popoverSummary);
      expect(p.className).toBe('perspective-card-summary');
      unmount();
    }
  });
});
