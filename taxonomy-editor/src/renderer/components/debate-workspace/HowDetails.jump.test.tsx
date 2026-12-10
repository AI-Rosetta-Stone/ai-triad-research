// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812 (TL review of #6603): an in-page '#x' link to the heading already shown scrolls again and opens no new history entry; a different heading opens it;
// a section whose chunk fails shows Retry, not a crash; links with schemes other than https and mailto are not live.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import type { DebateSession } from '@lib/debate/types';

vi.mock('@bridge', () => ({ api: {}, isElectronMode: () => true }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: vi.fn() }));
vi.mock('../../../../../docs/debate-how-theory-and-mechanisms.md?raw', () => ({
  default: '# T\n\nSee [gaps](#gaps) and [extraction](#extraction), [bad](javascript:alert(1)), [web](https://example.com/a).\n\n<a id="gaps"></a>\n#### Gaps\nBody g.\n\n<a id="extraction"></a>\n#### Extraction\nBody e.\n',
}));
const registry = vi.hoisted(() => ({ boom: false }));
vi.mock('../debate-diagnostics/diagnosticsRegistry', () => ({
  getDiagnosticsSection: () => ({ id: 'gaps', label: 'Gaps', Component: () => { if (registry.boom) throw new Error('Failed to fetch dynamically imported module'); return <p>gaps body</p>; } }),
}));

import HowDetails from './HowDetails';
import { scrollWithin } from '../../utils/scrollWithin';

afterEach(cleanup);
const debate = { id: 'd', transcript: [] } as unknown as DebateSession;

describe('HowDetails: in-page links and failures', () => {
  it('a link to the heading already shown only scrolls again (no new entry); another heading opens it', async () => {
    const onOpen = vi.fn();
    vi.mocked(scrollWithin).mockClear();
    render(<HowDetails debate={debate} item="theory" at="gaps" onOpen={onOpen} onSelectEntry={() => {}} />);
    vi.mocked(scrollWithin).mockClear();
    fireEvent.click(await screen.findByRole('button', { name: 'gaps' }));
    expect(onOpen).not.toHaveBeenCalled();
    expect(vi.mocked(scrollWithin).mock.calls[0][0]).toBe(document.getElementById('how-gaps'));
    fireEvent.click(screen.getByRole('button', { name: 'extraction' }));
    expect(onOpen).toHaveBeenCalledWith('theory', 'extraction');
  });
  it('only https (and mailto) links are live: a javascript: link is plain text', async () => {
    render(<HowDetails debate={debate} item="theory" at={null} onOpen={() => {}} onSelectEntry={() => {}} />);
    await screen.findByRole('button', { name: 'gaps' });
    expect(document.querySelector('a[href^="javascript"]')).toBeNull();
    expect(screen.getByText(/bad/)).toBeTruthy();
    expect((screen.getByRole('link', { name: 'web' }) as HTMLAnchorElement).href).toBe('https://example.com/a');
  });
  it('a section that throws while loading shows an alert with Retry inside the item', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    registry.boom = true;
    render(<HowDetails debate={debate} item="gaps" at={null} onOpen={() => {}} onSelectEntry={() => {}} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Gaps');
    expect(screen.getByRole('heading', { name: 'Gaps' })).toBeTruthy();
    registry.boom = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('gaps body')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
