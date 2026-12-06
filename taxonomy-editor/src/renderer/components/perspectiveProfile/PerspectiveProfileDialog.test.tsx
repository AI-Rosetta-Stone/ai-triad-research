// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1384: the Perspective profile dialog and its one opener.

import { describe, it, expect, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { getPerspectiveProfile } from '@lib/electron-shared/perspectiveProfiles';
import { usePreferencesStore } from '../../store/preferencesStore';
import { PerspectiveProfileHost } from './PerspectiveProfileHost';
import { closePerspectiveProfile, openPerspectiveProfile } from './openPerspectiveProfile';

beforeEach(() => {
  act(() => closePerspectiveProfile());
  usePreferencesStore.setState({ viewMode: 'simple' });
});

describe('Perspective profile dialog', () => {
  it('renders nothing until opened, then one dialog titled for the camp with all text and the honesty line', () => {
    render(<PerspectiveProfileHost />);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => openPerspectiveProfile({ camp: 'safetyist' }));
    const dlg = screen.getByRole('dialog', { name: 'Safetyist perspective profile' });
    const p = getPerspectiveProfile('safetyist');
    expect(dlg.textContent).toContain(p.summary);
    expect(dlg.textContent).toContain(p.howTheyArgueLine);
    expect(dlg.textContent).toContain(p.honesty);
    p.whatTheyWillNotDo.forEach(s => expect(dlg.textContent).toContain(s));
    expect(screen.getByText('How they might put it')).toBeTruthy();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('a second open replaces the first: one dialog at a time', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    act(() => openPerspectiveProfile({ camp: 'skeptic' }));
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Skeptic perspective profile' })).toBeTruthy();
  });

  it('focus goes to Close, and Close and Esc both close it', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('Skeptic shows the segmented control, opens on the variant asked for, and arrow keys switch with wrap', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'skeptic', variant: 'institutional' }));
    const radios = screen.getAllByRole('radio');
    expect(radios.map(r => r.textContent)).toEqual(['Skeptic', 'Critical', 'Institutional']);
    expect(radios[2].getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('dialog').textContent).toContain(getPerspectiveProfile('skeptic', 'institutional').summary);
    fireEvent.keyDown(radios[2], { key: 'ArrowRight' });
    expect(screen.getAllByRole('radio')[0].getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('dialog').textContent).toContain(getPerspectiveProfile('skeptic').summary);
  });

  it('a variant passed for a non-Skeptic camp is ignored', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'safetyist', variant: 'critical' }));
    expect(screen.getByRole('dialog').textContent).toContain(getPerspectiveProfile('safetyist').summary);
  });

  it('section rows are buttons with aria-expanded that toggle their panel', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    const row = screen.getByRole('button', { name: /What they will not do/ });
    const open = row.getAttribute('aria-expanded') === 'true';
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe(String(!open));
    const panel = document.getElementById(row.getAttribute('aria-controls')!)!;
    expect(panel.hidden).toBe(open);
  });

  it('shows the For researchers section only in Advanced view', () => {
    render(<PerspectiveProfileHost />);
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    expect(screen.queryByText('For researchers')).toBeNull();
    act(() => closePerspectiveProfile());
    act(() => usePreferencesStore.setState({ viewMode: 'advanced' }));
    act(() => openPerspectiveProfile({ camp: 'accelerationist' }));
    expect(screen.getByText('For researchers')).toBeTruthy();
    expect(screen.getByText('Value Hierarchy')).toBeTruthy();
  });
});
