// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1395: the camp introduction card: words verbatim from the profiles data, one button that opens the profile, the same on all
// three camps, and absent for any other Taxonomy tab.

import { describe, it, expect, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { getPerspectiveProfile } from '@lib/electron-shared/perspectiveProfiles/index';
import { PerspectiveProfileHost } from '../perspectiveProfile/PerspectiveProfileHost';
import { closePerspectiveProfile } from '../perspectiveProfile/openPerspectiveProfile';
import { PovAboutCard } from './PovAboutCard';

afterEach(() => act(() => closePerspectiveProfile()));

describe('PovAboutCard (t/1395)', () => {
  it.each([
    ['accelerationist', 'Accelerationist'],
    ['safetyist', 'Safetyist'],
    ['skeptic', 'Skeptic'],
  ] as const)('%s: a labelled region with the heading, the full summary and one button', (camp, name) => {
    render(<PovAboutCard pov={camp} />);
    const region = screen.getByRole('region', { name: `About the ${name} perspective` });
    expect(region.textContent).toContain(getPerspectiveProfile(camp).summary);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: `Read the profile: ${name}` })).toBeTruthy();
  });

  it('matches the camp case-insensitively (the Taxonomy tab passes the POV as the tab names it)', () => {
    render(<PovAboutCard pov="Skeptic" />);
    expect(screen.getByRole('region', { name: 'About the Skeptic perspective' })).toBeTruthy();
  });

  it('renders nothing for a tab that is not a camp (Situations, Conflicts, an unknown POV)', () => {
    for (const pov of ['situations', 'conflicts', '']) {
      const { container, unmount } = render(<PovAboutCard pov={pov} />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
  });

  it('the button opens that camp\'s Perspective profile', () => {
    render(<><PovAboutCard pov="safetyist" /><PerspectiveProfileHost /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Read the profile: Safetyist' }));
    expect(screen.getByRole('dialog', { name: 'Safetyist perspective profile' })).toBeTruthy();
  });
});
