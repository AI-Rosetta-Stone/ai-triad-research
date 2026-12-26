// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1393: the 'Profile' link beside a perspective choice: name, no side effect on the choice, the Skeptic's seat-tag variant,
// and the one-line text from the profiles data.

import { renderWithTopic } from '../../topic/testing';
import { describe, it, expect, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { getPerspectiveProfile } from '@lib/electron-shared/perspectiveProfiles/index';
import { PerspectiveProfileHost } from './PerspectiveProfileHost';
import { closePerspectiveProfile } from './openPerspectiveProfile';
import { ProfileLink, howTheyArgueLine } from './ProfileLink';

afterEach(() => act(() => closePerspectiveProfile()));

describe('ProfileLink (t/1393)', () => {
  it("is named 'Profile: <Camp>', which contains the visible 'Profile'", () => {
    renderWithTopic(<ProfileLink pov="safetyist" />);
    const b = screen.getByRole('button', { name: 'Profile: Safetyist' });
    expect(b.textContent).toBe('Profile');
  });

  it('opens that camp\'s profile and does not change a checkbox it sits beside', () => {
    let toggled = 0;
    renderWithTopic(<><label><input type="checkbox" defaultChecked onChange={() => { toggled += 1; }} />Accelerationist</label><ProfileLink pov="accelerationist" /><PerspectiveProfileHost /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Profile: Accelerationist' }));
    expect(screen.getByRole('dialog', { name: 'Accelerationist perspective profile' })).toBeTruthy();
    expect(toggled).toBe(0);
    expect((screen.getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
  });

  it('the Skeptic opens on the variant its seat tag names; an unknown tag falls back to the base profile', () => {
    const { unmount } = renderWithTopic(<><ProfileLink pov="skeptic" seatTag="institutional" /><PerspectiveProfileHost /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Profile: Skeptic' }));
    expect(screen.getByRole('radio', { name: 'Institutional' }).getAttribute('aria-checked')).toBe('true');
    unmount();
    act(() => closePerspectiveProfile());
    renderWithTopic(<><ProfileLink pov="skeptic" seatTag="not-a-tag" /><PerspectiveProfileHost /></>);
    fireEvent.click(screen.getByRole('button', { name: 'Profile: Skeptic' }));
    expect(screen.getByRole('radio', { name: 'Skeptic' }).getAttribute('aria-checked')).toBe('true');
  });

  it('renders nothing for an id that is not a camp (the user seat)', () => {
    const { container } = renderWithTopic(<ProfileLink pov="user" />);
    expect(container.innerHTML).toBe('');
  });

  it('howTheyArgueLine is the profile\'s line verbatim, and null for a non-camp', () => {
    expect(howTheyArgueLine('skeptic')).toBe(getPerspectiveProfile('skeptic').howTheyArgueLine);
    expect(howTheyArgueLine('user')).toBeNull();
  });
});
