// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1191: the Help 'Glossary' tab lists every entry, and the 'For developers' group (Documentation, Methods, SBOM,
// Licenses) shows in Advanced view and is hidden in Simple view; a dev tab opened by initialTab still shows.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, within } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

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
  it('lists all 13 entries with their long line, and filters by what the reader types', () => {
    render(<HelpDialog onClose={() => {}} initialTab="glossary" />);
    expect(document.querySelectorAll('.helpdialog-glossary-entry')).toHaveLength(13);
    expect(screen.getByText(GLOSSARY[0].term)).toBeTruthy();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search the glossary' }), { target: { value: 'steelman' } });
    const rows = document.querySelectorAll('.helpdialog-glossary-entry');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(13);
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

describe('Help Overview lists the rail, not the support tabs, as Main Tabs (t/1186, Design t/1162 item 5)', () => {
  const section = (title: string) => {
    const h = Array.from(document.querySelectorAll('h4')).find(el => el.textContent === title)!;
    const names: string[] = [];
    for (let n = h.nextElementSibling; n && n.tagName !== 'H4'; n = n.nextElementSibling) names.push(n.textContent ?? '');
    return names.join(' ');
  };

  it('Main Tabs names the primary entries and not Situations, Conflicts or Cruxes; those sit under Other Tools', () => {
    render(<HelpDialog onClose={() => {}} initialTab="overview" />);
    const main = section('Main Tabs');
    for (const name of ['Rosetta Stone', 'Debate', 'Chat']) expect(main).toContain(name);
    for (const name of ['Situations', 'Conflicts', 'Cruxes']) expect(main).not.toContain(name);
    const other = section('Other Tools (Advanced view)');
    for (const name of ['Situations', 'Conflicts', 'Cruxes']) expect(other).toContain(name);
  });

  // t/1283 (PI D-20): Ask a Question never shows in Simple view, Help included; Advanced lists it.
  it('Main Tabs omits Ask a Question in Simple view and lists it in Advanced', () => {
    const { unmount } = render(<HelpDialog onClose={() => {}} initialTab="overview" />);
    expect(section('Main Tabs')).not.toContain('Ask a Question');
    unmount();
    viewMode = 'advanced';
    render(<HelpDialog onClose={() => {}} initialTab="overview" />);
    expect(section('Main Tabs')).toContain('Ask a Question');
  });
});

describe('Perspectives help (t/1392)', () => {
  it("has a 'The three perspectives' tab in Simple view that renders the docs page, including its table", () => {
    render(<HelpDialog onClose={() => {}} initialTab="perspectives" />);
    expect(tabNames()).toContain('The three perspectives');
    expect(document.querySelector('.helpdialog-perspectives table')).toBeTruthy();
    expect(document.querySelector('.helpdialog-perspectives')?.textContent).toMatch(/perspectives/i);
    expect(document.querySelector('.helpdialog-perspectives')?.textContent).not.toMatch(/soul document/i);
  });

  it("the glossary lists 'Perspective profile' with the PI's subtitle, not as a research claim", () => {
    const entry = GLOSSARY.find((e) => e.term === 'Perspective profile');
    expect(entry?.tooltip).toBe('How this perspective thinks and speaks.');
    expect(entry?.researchClaim).toBe(false);
  });
});
