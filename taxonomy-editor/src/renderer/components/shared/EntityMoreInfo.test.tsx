// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1695: the entity card / detail "More info" link (Design docs/ux/entity-more-info-link.md).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { Entity } from '@lib/entities/types';

const openExternal = vi.fn();
const record = vi.fn();
let desktop = false;
vi.mock('@bridge', () => ({
  api: { openExternal: (u: string) => openExternal(u), getEntity: vi.fn() },
}));
const setDesktop = (on: boolean) => { desktop = on; if (on) (window as unknown as { electronAPI?: object }).electronAPI = {}; else delete (window as unknown as { electronAPI?: object }).electronAPI; };
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));

import { EntityMoreInfo, AiDraftNote } from './EntityMoreInfo';
import { EntityDetail } from './EntityDetail';

const WIKI = { label: 'Wikipedia', url: 'https://en.wikipedia.org/wiki/NIST' };

beforeEach(() => { cleanup(); openExternal.mockReset(); record.mockReset(); setDesktop(false); });

describe('EntityMoreInfo', () => {
  it('renders nothing with no refs, an empty list, or only unsafe urls', () => {
    for (const external_refs of [undefined, [], [{ label: 'x', url: 'javascript:alert(1)' }], [{ label: 'x', url: 'file:///etc/passwd' }]]) {
      const { container } = render(<EntityMoreInfo entity={{ external_refs }} />);
      expect(container.innerHTML).toBe('');
      cleanup();
    }
  });

  it('web: a plain link with noopener, new tab, and the hostname as its title', () => {
    render(<EntityMoreInfo entity={{ external_refs: [WIKI] }} />);
    const a = screen.getByRole('link', { name: 'More info: Wikipedia, opens in a new tab' });
    expect(a.getAttribute('href')).toBe(WIKI.url);
    expect(a.getAttribute('target')).toBe('_blank');
    expect(a.getAttribute('rel')).toBe('noopener noreferrer');
    expect(a.getAttribute('title')).toBe('Opens en.wikipedia.org');
    expect(a.textContent).toBe('More info: Wikipedia ↗');
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('desktop: a button that calls the bridge with the exact url, never a navigation', async () => {
    setDesktop(true);
    render(<EntityMoreInfo entity={{ external_refs: [WIKI] }} />);
    expect(screen.queryByRole('link')).toBeNull();
    openExternal.mockResolvedValue(undefined);
    fireEvent.click(screen.getByRole('button', { name: 'More info: Wikipedia, opens in your browser' }));
    await vi.waitFor(() => expect(openExternal).toHaveBeenCalledTimes(1));
    expect(openExternal).toHaveBeenCalledWith(WIKI.url);
  });

  it('desktop: a failing open is recorded, not thrown', async () => {
    setDesktop(true);
    openExternal.mockRejectedValue(new Error('denied'));
    render(<EntityMoreInfo entity={{ external_refs: [WIKI] }} />);
    fireEvent.click(screen.getByRole('button'));
    await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));
    expect(record.mock.calls[0][0]).toMatchObject({ type: 'system.error', component: 'entity-more-info', level: 'error' });
  });

  it('shows the ref the picker chooses (Wikipedia over an earlier ref) and skips an invalid first ref', () => {
    render(<EntityMoreInfo entity={{ external_refs: [{ label: 'Bad', url: 'javascript:1' }, { label: 'Site', url: 'https://nist.gov/' }, WIKI] }} />);
    expect(screen.getAllByRole('link')).toHaveLength(1);
    expect(screen.getByRole('link').getAttribute('href')).toBe(WIKI.url);
  });

  it('cuts a label over 28 characters on screen but keeps it whole in the accessible name', () => {
    const label = 'A very long reference label that goes on and on';
    render(<EntityMoreInfo entity={{ external_refs: [{ label, url: 'https://example.org/x' }] }} />);
    const a = screen.getByRole('link');
    expect(a.textContent).toBe(`More info: ${label.slice(0, 27)}… ↗`);
    expect(a.getAttribute('aria-label')).toBe(`More info: ${label}, opens in a new tab`);
  });

  it('keeps a 28-character label whole', () => {
    const label = 'x'.repeat(28);
    render(<EntityMoreInfo entity={{ external_refs: [{ label, url: 'https://example.org/x' }] }} />);
    expect(screen.getByRole('link').textContent).toBe(`More info: ${label} ↗`);
  });
});

describe('AiDraftNote', () => {
  it('says the description was written by an AI and not reviewed', () => {
    render(<AiDraftNote />);
    expect(screen.getByText('Written by an AI and not yet reviewed.')).toBeTruthy();
  });
});

const entity = (over: Partial<Entity> = {}): Entity => ({
  id: 'ent-1', name: 'NIST', aliases: [], entity_type: 'institution', dolce_category: 'non-agentive-social-object',
  description: 'A standards agency.', external_refs: [WIKI], source_refs: [], status: 'approved', created_at: '2026-01-01', last_modified: '2026-01-02', ...over,
} as Entity);

describe('EntityDetail (t/1695)', () => {
  it('shows the link under the description and keeps the full References list', () => {
    render(<EntityDetail entity={entity({ external_refs: [WIKI, { label: 'Site', url: 'https://nist.gov/' }] })} />);
    expect(screen.getByRole('link', { name: /^More info: Wikipedia/ })).toBeTruthy();
    expect(screen.getByText('References')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Site, opens/ })).toBeTruthy();
  });

  it('no refs: no link', () => {
    render(<EntityDetail entity={entity({ external_refs: undefined })} />);
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('AI-drafted: chip and note; human-edited: chip only; absent: Human-authored chip only', () => {
    const { rerender } = render(<EntityDetail entity={entity({ description_provenance: 'ai-drafted' })} />);
    expect(screen.getByText('AI-drafted')).toBeTruthy();
    expect(screen.getByText('Written by an AI and not yet reviewed.')).toBeTruthy();
    rerender(<EntityDetail entity={entity({ description_provenance: 'human-edited' })} />);
    expect(screen.getByText('Human-edited')).toBeTruthy();
    expect(screen.queryByText('Written by an AI and not yet reviewed.')).toBeNull();
    rerender(<EntityDetail entity={entity()} />);
    expect(screen.getByText('Human-authored')).toBeTruthy();
    expect(screen.queryByText('Written by an AI and not yet reviewed.')).toBeNull();
  });
});
