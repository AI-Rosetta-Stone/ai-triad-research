// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2476 (PI; Design t/2476#2): Debate Refs and Conflicts in a node's Related tab: titles not raw ids, a click opens a short summary with one action, one row open per list, and the
// missing and loading states.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

let debateState: Record<string, unknown>;
let communityState: Record<string, unknown>;
let taxState: Record<string, unknown>;
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: (sel: (s: Record<string, unknown>) => unknown) => sel(debateState) }));
vi.mock('../../hooks/useCommunityStore', () => ({ useCommunityStore: (sel: (s: Record<string, unknown>) => unknown) => sel(communityState) }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel(taxState) }));
vi.mock('../../topic/TopicProvider', () => ({ useTopic: () => ({ id: 'ai-policy' }) }));
const goToPath = vi.fn();
vi.mock('../../navigation/restore', () => ({ goToPath: (...a: unknown[]) => goToPath(...a) }));

import { DebateRefRows, ConflictRefRows } from './RelatedRefRows';

const ID1 = 'cff6b797-64fb-447c-b738-b5b67b0ede37';
const ID2 = '11111111-2222-3333-4444-555555555555';

beforeEach(() => {
  record.mockClear(); goToPath.mockClear();
  debateState = { sessions: [{ id: ID1, title: 'Frontier labs and audits', topic_text: 'Should frontier labs be audited before release?', created_at: '2026-12-10T10:00:00Z', camps: ['acc', 'saf'], turn_count: 12 }], sessionsLoading: false, loadSessions: vi.fn() };
  communityState = { debates: [{ id: ID2, title: 'A community debate', created_at: '2026-12-01T10:00:00Z', turn_count: 30 }], loading: false, fetchDebates: vi.fn() };
  taxState = {
    conflicts: [{ claim_id: 'c-1', claim_label: 'Do audits help?', description: 'Camps disagree whether audits reduce risk.', status: 'open' }, { claim_id: 'c-2', claim_label: 'Compute caps', description: 'Settled.', status: 'resolved' }],
    navigateToConflict: vi.fn(),
  };
});

describe('DebateRefRows (t/2476)', () => {
  it('shows the title, never the raw id as the label, and opens a summary with the motion, facts and Open debate', () => {
    render(<DebateRefRows ids={[ID1]} />);
    const row = screen.getByRole('button', { name: /Frontier labs and audits/ });
    expect(screen.queryByText(ID1)).toBeNull();
    expect(row.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Should frontier labs be audited before release?')).toBeTruthy();
    expect(screen.getByText(/2 camps · 12 turns/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open debate' }));
    expect(goToPath).toHaveBeenCalledWith({ id: 'ai-policy' }, `/debate/${ID1}`);
  });

  it('a community debate says so and opens its community address', () => {
    render(<DebateRefRows ids={[ID2]} />);
    fireEvent.click(screen.getByRole('button', { name: /A community debate/ }));
    expect(screen.getByText('Community debate')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open debate' }));
    expect(goToPath).toHaveBeenCalledWith({ id: 'ai-policy' }, `/debate/${ID2}?community=1`);
  });

  it('one row is open per list: opening another closes the first', () => {
    render(<DebateRefRows ids={[ID1, ID2]} />);
    fireEvent.click(screen.getByRole('button', { name: /Frontier labs and audits/ }));
    fireEvent.click(screen.getByRole('button', { name: /A community debate/ }));
    expect(screen.getByRole('button', { name: /Frontier labs and audits/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });

  it('a debate that is in neither list reads "Debate not available" with the short id, not a button, and warns once', () => {
    const { rerender } = render(<DebateRefRows ids={['deadbeef-0000-0000-0000-000000000000']} />);
    expect(screen.getByText(/Debate not available ·/)).toBeTruthy();
    expect(screen.getByText('deadbeef')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    rerender(<DebateRefRows ids={['deadbeef-0000-0000-0000-000000000000']} />);
    expect(record.mock.calls.filter(c => c[0].level === 'warn' && /not found/.test(c[0].message))).toHaveLength(1);
  });

  it('while the lists are loading it says "Loading debate…", never "not available", and does not warn', () => {
    debateState = { ...debateState, sessions: [], sessionsLoading: true };
    render(<DebateRefRows ids={['deadbeef-0000-0000-0000-000000000000']} />);
    expect(screen.getByText('Loading debate…')).toBeTruthy();
    expect(screen.queryByText(/not available/)).toBeNull();
    expect(record).not.toHaveBeenCalled();
  });
});

describe('DebateRefRows: loading, precedence and the first load (Quality #7837)', () => {
  it('on a mount with empty lists it asks for both the sessions and the community debates', () => {
    debateState = { ...debateState, sessions: [] };
    communityState = { ...communityState, debates: [] };
    render(<DebateRefRows ids={[ID1]} />);
    expect(debateState.loadSessions).toHaveBeenCalledTimes(1);
    expect(communityState.fetchDebates).toHaveBeenCalledTimes(1);
  });

  it('it does not ask again when the lists are already loaded', () => {
    render(<DebateRefRows ids={[ID1]} />);
    expect(debateState.loadSessions).not.toHaveBeenCalled();
    expect(communityState.fetchDebates).not.toHaveBeenCalled();
  });

  it('the community list loading alone keeps the Loading row (never "not available")', () => {
    debateState = { ...debateState, sessions: [], sessionsLoading: false };
    communityState = { ...communityState, debates: [], loading: true };
    render(<DebateRefRows ids={['deadbeef-0000-0000-0000-000000000000']} />);
    expect(screen.getByText('Loading debate…')).toBeTruthy();
    expect(screen.queryByText(/not available/)).toBeNull();
  });

  it('a debate in both lists shows the own copy: its title and motion, and no "Community debate" line', () => {
    communityState = { ...communityState, debates: [{ id: ID1, title: 'The community copy title', created_at: '2026-12-01T10:00:00Z' }] };
    render(<DebateRefRows ids={[ID1]} />);
    fireEvent.click(screen.getByRole('button', { name: /Frontier labs and audits/ }));
    expect(screen.queryByText('The community copy title')).toBeNull();
    expect(screen.queryByText('Community debate')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Open debate' }));
    expect(goToPath).toHaveBeenCalledWith({ id: 'ai-policy' }, `/debate/${ID1}`);
  });
});

describe('ConflictRefRows: one open row per list (Quality #7837)', () => {
  it('opening a second conflict closes the first', () => {
    render(<ConflictRefRows ids={['c-1', 'c-2']} />);
    fireEvent.click(screen.getByRole('button', { name: /Do audits help\?/ }));
    fireEvent.click(screen.getByRole('button', { name: /Compute caps/ }));
    expect(screen.getByRole('button', { name: /Do audits help\?/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getAllByRole('region')).toHaveLength(1);
  });
});

describe('DebateRefRows: toggling and the warn dedupe (Quality #7837)', () => {
  it('clicking an open debate row again closes it, and the other row stays closed', () => {
    render(<DebateRefRows ids={[ID1, ID2]} />);
    const first = screen.getByRole('button', { name: /Frontier labs and audits/ });
    fireEvent.click(first);
    expect(first.getAttribute('aria-expanded')).toBe('true');
    fireEvent.click(first);
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryAllByRole('region')).toHaveLength(0);
    expect(screen.getByRole('button', { name: /A community debate/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('an id already warned about is not warned about again when more missing ids join the list', () => {
    const A = 'aaaaaaaa-0000-0000-0000-000000000000';
    const B = 'bbbbbbbb-0000-0000-0000-000000000000';
    const { rerender } = render(<DebateRefRows ids={[A]} />);
    rerender(<DebateRefRows ids={[A, B]} />);
    const warned = record.mock.calls.filter(c => c[0].level === 'warn').map(c => c[0].error.message);
    expect(warned).toEqual([A, B]);
  });
});

describe('ConflictRefRows (t/2476)', () => {
  it('shows the conflict title, then its description, status and Open conflict', () => {
    render(<ConflictRefRows ids={['c-1', 'c-2']} />);
    expect(screen.queryByText('c-1')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Do audits help\?/ }));
    expect(screen.getByText('Camps disagree whether audits reduce risk.')).toBeTruthy();
    expect(screen.getByText('Open')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open conflict' }));
    expect((taxState.navigateToConflict as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('c-1');
  });

  it('a resolved conflict reads Resolved', () => {
    render(<ConflictRefRows ids={['c-2']} />);
    fireEvent.click(screen.getByRole('button', { name: /Compute caps/ }));
    expect(screen.getByText('Resolved')).toBeTruthy();
  });

  it('an unknown conflict reads "Conflict not available" with the short id and warns once', () => {
    render(<ConflictRefRows ids={['zzzzzzzz-1']} />);
    expect(screen.getByText(/Conflict not available ·/)).toBeTruthy();
    expect(record.mock.calls.filter(c => c[0].level === 'warn')).toHaveLength(1);
  });

  it('before the conflicts have loaded it says "Loading conflict…"', () => {
    taxState = { ...taxState, conflicts: null };
    render(<ConflictRefRows ids={['c-1']} />);
    expect(screen.getByText('Loading conflict…')).toBeTruthy();
    expect(record).not.toHaveBeenCalled();
  });
});
