// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2568 (tests only): pins for CommunityDebateDetail.tsx as it is on main, on top of the t/2555 loader pins. These cover what
// the gate found unread: the markup (class names, role, the busy text and button) of the busy, error and loading views, and the
// iPad-as-Mac rule in isMobilePlatform (a Macintosh user agent counts as mobile only with more than one touch point).
// CommunityDebateDetail is rendered on its own with a zustand debate store and the real running signal; the workspace is a stub.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { registerRun, __resetRunningSignalForTest } from '../../navigation/runningSignal';
import { absolutePageAddress } from '../../lib/siteAddress';

const h = vi.hoisted(() => ({ load: vi.fn(), loadDocument: vi.fn() }));

vi.mock('../../hooks/useDebateStore', async () => {
  const { create } = await import('zustand');
  const store = create<Record<string, unknown>>(() => ({}));
  const reset = () => store.setState({
    activeDebate: null,
    debateGenerating: null,
    communityReadOnly: false,
    loadDebateFromData: vi.fn((raw: { id: string }) => store.setState({ activeDebate: raw, communityReadOnly: true })),
  }, true);
  reset();
  return { useDebateStore: Object.assign(store, { __reset: reset }) };
});
import { useDebateStore } from '../../hooks/useDebateStore';
const debateStore = useDebateStore as unknown as { setState: (s: Record<string, unknown>) => void; __reset: () => void };

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('@bridge', () => ({ api: { loadCommunityDebateSession: h.load } }));
vi.mock('../../utils/loadDocument', () => ({ loadDocument: h.loadDocument }));
vi.mock('../debate-workspace', () => ({ DebateWorkspace: () => <div data-testid="workspace" /> }));

import { CommunityDebateDetail, CommunityConfigSection } from './CommunityDebateDetail';
import type { DebateSession } from '../../types/debate';
import type { CommunityDebate } from '../../hooks/useCommunityStore';

const DEBATE = { id: 'cd-1', title: 'A community debate' } as unknown as CommunityDebate;
const OWN = { id: 'own-1', title: 'My running debate', transcript: [] };
const POPOUT = `${absolutePageAddress('/')}#debate-window?id=cd-1&source=community`;
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15';

const originalUserAgent = navigator.userAgent;
const originalTouch = Object.getOwnPropertyDescriptor(Navigator.prototype, 'maxTouchPoints');

function setAgent(ua: string, touchPoints: number) {
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
  Object.defineProperty(navigator, 'maxTouchPoints', { value: touchPoints, configurable: true });
}

const renderDetail = () => render(<CommunityDebateDetail debate={DEBATE} onExport={vi.fn()} exportStatus={null} />);

/** The busy view: the reader's own debate is running, so the community debate waits. */
function renderBusy() {
  debateStore.setState({ activeDebate: OWN });
  act(() => { registerRun('debate', OWN.id, OWN.title); });
  return renderDetail();
}

beforeEach(() => {
  debateStore.__reset();
  __resetRunningSignalForTest();
  h.load.mockReset().mockResolvedValue({ id: 'cd-1', title: 'A community debate', transcript: [] });
  h.loadDocument.mockReset();
  setAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0);
});

afterEach(() => {
  Object.defineProperty(navigator, 'userAgent', { value: originalUserAgent, configurable: true });
  delete (navigator as unknown as Record<string, unknown>).maxTouchPoints;
  if (originalTouch) Object.defineProperty(Navigator.prototype, 'maxTouchPoints', originalTouch);
  __resetRunningSignalForTest();
  vi.restoreAllMocks();
});

describe('CommunityDebateDetail views: markup (t/2568 pins)', () => {
  it('busy: a status region with the header, title, waiting text and a secondary button', () => {
    renderBusy();
    const region = screen.getByRole('status');
    expect(region.className).toBe('debate-detail-summary debate-detail-busy-state');
    expect(region.querySelector('.debate-detail-header > h2.debate-detail-title')!.textContent).toBe('A community debate');
    const text = region.querySelector('p')!;
    expect(text.className).toBe('debate-tab-loading-text');
    expect(text.textContent!.replace(/\s+/g, ' ').trim()).toBe('Your debate is still running. Opening this community debate here would interrupt it, so it will open here when the run finishes.');
    const button = screen.getByRole('button', { name: 'Open in a new window now' });
    expect(button.className).toBe('btn btn-secondary');
    expect(button.getAttribute('type')).toBe('button');
    expect(h.load).not.toHaveBeenCalled();
  });

  it('error: the header, title and error text under the error-state class', async () => {
    h.load.mockResolvedValue({ found: false });
    const { container } = renderDetail();
    const text = await screen.findByText('Debate not found — it may have been removed.');
    expect(text.className).toBe('debate-tab-error-text');
    const root = container.firstElementChild!;
    expect(root.className).toBe('debate-detail-summary debate-detail-error-state');
    expect(root.querySelector('.debate-detail-header > h2.debate-detail-title')!.textContent).toBe('A community debate');
  });

  it('loading: the header and title under the loading-state class', () => {
    h.load.mockReturnValue(new Promise(() => undefined));
    const { container } = renderDetail();
    const root = container.firstElementChild!;
    expect(root.className).toBe('debate-detail-summary debate-detail-loading-state');
    expect(root.querySelector('.debate-detail-header > h2.debate-detail-title')!.textContent).toBe('A community debate');
    expect(screen.getByText('Loading debate...').className).toBe('debate-tab-loading-text');
  });

  it('loaded: the workspace inside the in-place wrapper', async () => {
    const { container } = renderDetail();
    await screen.findByTestId('workspace');
    expect(container.firstElementChild!.className).toBe('community-debate-in-place');
  });
});

describe('CommunityDebateDetail: "Open in a new window now" on a Macintosh user agent (t/2568 pins)', () => {
  it('with more than one touch point (an iPad) it loads the popout in this tab', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    setAgent(MAC, 5);
    renderBusy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open in a new window now' }));
    expect(h.loadDocument).toHaveBeenCalledWith(POPOUT);
    expect(open).not.toHaveBeenCalled();
  });

  it('with exactly one touch point it opens a new tab', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    setAgent(MAC, 1);
    renderBusy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Open in a new window now' }));
    expect(open).toHaveBeenCalledWith(POPOUT, '_blank');
    expect(h.loadDocument).not.toHaveBeenCalled();
  });
});

describe('CommunityConfigSection (t/2568 pins)', () => {
  const session = (o: Record<string, unknown>) => ({ id: 'd', ...o }) as unknown as DebateSession;

  it.each([
    ['no session', null],
    ['a session with no audience', session({ debate_model: 'm', protocol_id: 'p' })],
    ['a session with an empty audience', session({ audience: '' })],
  ])('renders nothing for %s', (_n, full) => {
    const { container } = render(<CommunityConfigSection full={full} />);
    expect(container.childElementCount).toBe(0);
  });

  it('with an audience: the Configuration section and one Audience row, underscores read as spaces', () => {
    const { container } = render(<CommunityConfigSection full={session({ audience: 'policy_makers_and_public' })} />);
    const section = container.firstElementChild!;
    expect(section.className).toBe('debate-detail-section');
    expect(section.querySelector('h3')!.textContent).toBe('Configuration');
    const rows = section.querySelectorAll(':scope > div');
    expect(rows).toHaveLength(1);
    expect(rows[0].className).toBe('debate-detail-meta-row');
    const [label, value] = Array.from(rows[0].children);
    expect(label.className).toBe('debate-detail-label');
    expect(label.textContent).toBe('Audience:');
    expect(value.textContent).toBe('policy makers and public');
  });
});
