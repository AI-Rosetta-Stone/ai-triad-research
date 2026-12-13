// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1398 (D-36 A): the debate workspace adopts the perspective chip. The Debaters strip names and the synthesis camp chips
// open the 'About this perspective' card; the Why node popup's camp tag opens the profile dialog directly (Design p/409#46,
// option A: no card inside a card), and focus comes back to the row that opened the popup when the dialog closes.

import { useRef, useState } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import { getPerspectiveProfile } from '@lib/electron-shared/perspectiveProfiles';

vi.mock('../../hooks/useTaxonomyStore', () => ({
  useTaxonomyStore: Object.assign(
    (sel: (s: Record<string, unknown>) => unknown) => sel({
      lookupPinnedData: (id: string) => ({ type: 'pov', pov: 'skeptic', node: { id, label: 'Title', category: 'Beliefs', description: 'Desc' } }),
      getLabelForId: () => '',
      setActiveTab: vi.fn(),
    }),
    { getState: () => ({ setActiveTab: vi.fn() }) },
  ),
}));
vi.mock('../../navigation/restore', () => ({ goToPath: vi.fn() }));
vi.mock('../../hooks/useInquiryStore', () => ({ useInquiryStore: { getState: () => ({ openFromHistory: vi.fn() }) } }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: { getState: () => ({}) } }));
vi.mock('../../hooks/useDebateStore/shared/guards', () => ({ isDebatePopoutWindow: () => false }));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: () => null }));

import { DebateHeader } from './DebateHeader';
import { WhyNodePopover, CAMP_PROFILE_SUFFIX } from './WhyNodePopover';
import { PERSPECTIVE_CARD_TITLE } from './PerspectiveCard';
import { PerspectiveProfileHost } from '../perspectiveProfile/PerspectiveProfileHost';
import { closePerspectiveProfile } from '../perspectiveProfile/openPerspectiveProfile';

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
  act(() => closePerspectiveProfile());
});

type HeaderDebate = Parameters<typeof DebateHeader>[0]['activeDebate'];
const debate = {
  topic: { original: 'T', refined: 'T', final: 'T' }, source_ref: null, phase: 'closed',
  active_povers: ['accelerationist', 'safetyist', 'skeptic'],
  transcript: [{ id: 'e1', type: 'statement', speaker: 'skeptic', content: 'x' }],
} as unknown as HeaderDebate;

describe('Debaters strip', () => {
  it('each name is a chip that opens the About this perspective card for its camp', () => {
    renderWithTopic(<DebateHeader activeDebate={debate} actions={null} />);
    const chip = screen.getByRole('button', { name: /^Skeptic about this perspective$/ });
    expect(chip.getAttribute('aria-haspopup')).toBe('dialog');
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(chip);
    expect(chip.getAttribute('aria-expanded')).toBe('true');
    const card = screen.getByRole('dialog', { name: PERSPECTIVE_CARD_TITLE });
    expect(within(card).getByText(getPerspectiveProfile('skeptic').popoverSummary)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /about this perspective$/ })).toHaveLength(3);
  });
});

/** A Why row: its button opens the node popup; the app's one profile dialog host sits beside it, as in App. */
function WhyRow() {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={ref} type="button" onClick={() => setOpen(o => !o)}>skp-beliefs-001</button>
      {open && ref.current && <WhyNodePopover nodeId="skp-beliefs-001" anchor={ref.current} onClose={() => setOpen(false)} />}
      <PerspectiveProfileHost />
    </>
  );
}

describe('Why node popup camp tag (Design p/409#46, option A)', () => {
  it('is a button named "<Camp> perspective, read the profile" that contains its visible text', () => {
    renderWithTopic(<WhyRow />);
    fireEvent.click(screen.getByRole('button', { name: 'skp-beliefs-001' }));
    const tag = screen.getByRole('button', { name: `Skeptic ${CAMP_PROFILE_SUFFIX}` });
    expect(tag.firstChild?.nextSibling?.textContent).toBe('Skeptic');
    expect(tag.getAttribute('aria-haspopup')).toBeNull(); // it opens the dialog itself, not a card
  });

  it('closes the popup and opens the profile dialog in one action; focus returns to the row when the dialog closes', () => {
    renderWithTopic(<WhyRow />);
    const row = screen.getByRole('button', { name: 'skp-beliefs-001' });
    fireEvent.click(row);
    expect(screen.getByTestId('why-node-card')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Skeptic ${CAMP_PROFILE_SUFFIX}` }));
    expect(screen.queryByTestId('why-node-card')).toBeNull();
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(screen.queryByRole('dialog', { name: PERSPECTIVE_CARD_TITLE })).toBeNull(); // no card inside a card
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(row);
  });

  it("keeps the popup's own Escape: it closes the popup only, and opens no dialog", () => {
    renderWithTopic(<WhyRow />);
    fireEvent.click(screen.getByRole('button', { name: 'skp-beliefs-001' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('why-node-card')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
