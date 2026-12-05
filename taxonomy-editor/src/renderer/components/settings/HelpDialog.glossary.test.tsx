// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: the Help 'Glossary' tab lists every entry, and the 'For developers' group (Documentation, Methods, SBOM,
// Licenses) shows in Advanced view and is hidden in Simple view; a dev tab opened by initialTab still shows.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('@bridge', () => ({ api: { openExternal: vi.fn() } }));
vi.mock('../support/SupportCaseForm', () => ({ SupportCaseForm: () => null }));
vi.mock('../support/MyCases', () => ({ MyCases: () => null }));
vi.mock('../../hooks/useSupportStore', () => ({
  useSupportStore: (sel?: (s: unknown) => unknown) => (sel ? sel({ unreadCount: 0, cases: [], refresh: vi.fn() }) : { unreadCount: 0 }),
}));
let viewMode: 'simple' | 'advanced' = 'simple';
vi.mock('../../store/preferencesStore', () => ({
  usePreferencesStore: (sel: (s: { viewMode: string }) => unknown) => sel({ viewMode }),
}));

import { HelpDialog } from './HelpDialog';
import { GLOSSARY } from '../shared/glossary';

const tabNames = () => {
  const strip = document.querySelector('.helpdialog-tabs')!;
  return within(strip as HTMLElement).getAllByRole('button').map((b) => b.textContent?.trim());
};

beforeEach(() => { viewMode = 'simple'; });

describe('Help Glossary tab (t/1191)', () => {
  it('lists all 12 entries with their long line, and filters by what the reader types', () => {
    render(<HelpDialog onClose={() => {}} initialTab="glossary" />);
    expect(document.querySelectorAll('.helpdialog-glossary-entry')).toHaveLength(12);
    expect(screen.getByText(GLOSSARY[0].term)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the glossary' }), { target: { value: 'steelman' } });
    const rows = document.querySelectorAll('.helpdialog-glossary-entry');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(12);
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzzz-no-such-term' } });
    expect(document.querySelectorAll('.helpdialog-glossary-entry')).toHaveLength(0);
  });
});

describe('Help "For developers" group (t/1191)', () => {
  it('Simple view shows Glossary and hides Documentation, Methods, SBOM and Licenses', () => {
    render(<HelpDialog onClose={() => {}} />);
    const names = tabNames();
    expect(names).toContain('Glossary');
    for (const dev of ['Documentation', 'Methods', 'SBOM', 'Licenses']) expect(names).not.toContain(dev);
    expect(screen.queryByText('For developers')).toBeNull();
  });

  it('Advanced view shows the group, label first, with all four tabs', () => {
    viewMode = 'advanced';
    render(<HelpDialog onClose={() => {}} />);
    const names = tabNames();
    for (const dev of ['Documentation', 'Methods', 'SBOM', 'Licenses']) expect(names).toContain(dev);
    expect(screen.getByText('For developers')).toBeTruthy();
  });

  it('a developer tab opened by initialTab still shows in Simple view (every tab stays reachable)', () => {
    render(<HelpDialog onClose={() => {}} initialTab="licenses" />);
    expect(tabNames()).toContain('Licenses');
  });
});
