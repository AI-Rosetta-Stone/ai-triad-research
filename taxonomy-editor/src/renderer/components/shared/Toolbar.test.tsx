// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Regression tests for t/2142: Zustand inline-object selector caused infinite
// render loop ("Maximum update depth exceeded"). Scalar selectors fix it;
// a successful renderWithTopic() call here proves the fix holds.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, within, waitFor } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';
import userEvent from '@testing-library/user-event';

// ── Store mocks ──────────────────────────────────────────────────────────────

const mockTaxonomyStore = {
  activeTab: 'accelerationist',
  setActiveTab: vi.fn(),
  toolbarPanel: null as string | null,
  setToolbarPanel: vi.fn(),
  selectedNodeId: null as string | null,
  selectedEdge: null,
  relatedNodeId: null,
};

vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = () => mockTaxonomyStore;
  hook.setState = vi.fn();
  hook.getState = () => mockTaxonomyStore; // t/1936: activateTool reads and switches tabs through the store directly
  return { useTaxonomyStore: hook };
});

const mockPrefsState = {
  viewMode: 'simple' as 'simple' | 'advanced',
  setViewMode: vi.fn(),
  hydrate: vi.fn(),
};

// Selector-aware mock — each scalar call returns the primitive directly,
// so Zustand's strict-equality check sees a stable value each render.
vi.mock('../../store/preferencesStore', () => ({
  usePreferencesStore: (selector: (s: typeof mockPrefsState) => unknown) =>
    selector(mockPrefsState),
}));

// ── Bridge / flight-recorder mocks ───────────────────────────────────────────

const { desktopApp } = vi.hoisted(() => ({ desktopApp: { value: true } }));
vi.mock('@bridge', () => ({
  isElectronMode: () => desktopApp.value,
  api: {
    adminReviewStats: vi.fn().mockResolvedValue({ total: 0 }),
    adminReviewConfigured: vi.fn().mockResolvedValue(false),
    openChatWindow: vi.fn(),
    openExternal: vi.fn(),
    clipboardWriteText: vi.fn(),
  },
}));

vi.mock('@lib/flight-recorder/index', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

// ── Auth / feature-flag / tier mocks ─────────────────────────────────────────

vi.mock('../../hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({ anonymous: false, user: { name: 'Test' }, loading: false }),
  useUserProfile: () => null,
}));

// Configurable flags (t/2641): both useFlag and the whole-record store read the same
// source, so a test can reveal Op-Eds via EITHER build flag and prove the primary button
// honors the gate (it was hardcoded on env-electron-opeds → hidden on web).
const { mockFlags } = vi.hoisted(() => ({ mockFlags: { value: {} as Record<string, boolean> } }));
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: (name: string) => mockFlags.value[name] ?? false,
  // Toolbar threads the whole flag record via useNavVisibilityContext (t/2641).
  useFeatureFlagStore: (selector: (s: { flags: Record<string, boolean> }) => unknown) =>
    selector({ flags: mockFlags.value }),
}));

// t/2587: the offered tools of the page's topic, read through the client configuration ('all' for the default topic).
const { mockClientTools } = vi.hoisted(() => ({ mockClientTools: { value: 'all' as 'all' | string[] } }));
vi.mock('../../lib/clientConfig', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/clientConfig')>()),
  getClientConfig: () => ({ topic: { id: 'any', isDefault: false, tools: mockClientTools.value } } as never),
}));

vi.mock('../../hooks/useTierInfo', () => ({
  useTierInfo: () => ({ tier: null, usage: null, loading: false, refresh: vi.fn() }),
}));

// ── Heavy child stubs ─────────────────────────────────────────────────────────

vi.mock('../settings/HelpDialog', () => ({ HelpDialog: () => null }));
vi.mock('../settings/SettingsDialog', () => ({ SettingsDialog: () => null }));
vi.mock('./FeedbackPopover', () => ({ FeedbackPopover: () => null }));

// ── Component under test ──────────────────────────────────────────────────────

import { Toolbar } from './Toolbar';

describe('Toolbar — Zustand scalar selector regression (t/2142)', () => {
  beforeEach(() => {
    mockPrefsState.viewMode = 'simple';
    mockPrefsState.setViewMode.mockClear();
  });

  it('renders without infinite loop in simple mode', () => {
    // Pre-fix (db9a67ba): inline object selector created new ref every render
    // → Zustand re-subscribed → re-render → "Maximum update depth exceeded"
    expect(() => renderWithTopic(<Toolbar />)).not.toThrow();
  });

  it('renders without infinite loop in advanced mode', () => {
    mockPrefsState.viewMode = 'advanced';
    expect(() => renderWithTopic(<Toolbar />)).not.toThrow();
  });

  it('shows view-mode toggle button in simple mode', () => {
    renderWithTopic(<Toolbar />);
    expect(
      screen.getByRole('button', { name: /switch to advanced view/i }),
    ).toBeInTheDocument();
  });

  it('shows view-mode toggle button in advanced mode', () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(
      screen.getByRole('button', { name: /switch to simple view/i }),
    ).toBeInTheDocument();
  });

  it('calls setViewMode with advanced when toggled from simple', async () => {
    renderWithTopic(<Toolbar />);
    await userEvent.click(
      screen.getByRole('button', { name: /switch to advanced view/i }),
    );
    expect(mockPrefsState.setViewMode).toHaveBeenCalledWith('advanced');
  });

  it('calls setViewMode with simple when toggled from advanced', async () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    await userEvent.click(
      screen.getByRole('button', { name: /switch to simple view/i }),
    );
    expect(mockPrefsState.setViewMode).toHaveBeenCalledWith('simple');
  });
});

describe('Toolbar — primary Op-Eds button honors both build flags (t/2641)', () => {
  beforeEach(() => { mockFlags.value = {}; mockPrefsState.viewMode = 'simple'; });

  it('hides the Op-Eds button when neither build flag is set', () => {
    renderWithTopic(<Toolbar />);
    expect(screen.queryByRole('button', { name: 'Op-Ed Studies' })).toBeNull();
  });

  // The web-reveal case the hardcoded env-electron-opeds gate missed: env-web-opeds ON,
  // env-electron-opeds absent → the primary Op-Eds button MUST appear (the Toolbar is
  // what renders on desktop-width web).
  it('shows the Op-Eds button when only env-web-opeds is on (web reveal)', () => {
    mockFlags.value = { 'env-web-opeds': true };
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Op-Ed Studies' })).toBeInTheDocument();
  });

  it('shows the Op-Eds button when only env-electron-opeds is on (desktop, unchanged)', () => {
    mockFlags.value = { 'env-electron-opeds': true };
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Op-Ed Studies' })).toBeInTheDocument();
  });
});

// t/3616: same bug class as t/2641 — this Toolbar hardcodes primary buttons rather than mapping
// visibleItems, so a new gate-free primary NAV_ITEMS entry (inquiry, t/3583) silently never
// rendered here even though HamburgerMenu (data-driven) showed it correctly.
describe('Toolbar — primary Ask a Question button (t/3583, t/3616, t/1283)', () => {
  beforeEach(() => { mockFlags.value = {}; mockPrefsState.viewMode = 'simple'; });

  it('t/1283: shows the Ask a Question button in Advanced view only', () => {
    const { unmount } = renderWithTopic(<Toolbar />);
    expect(screen.queryByRole('button', { name: 'Ask a Question' })).toBeNull();
    unmount();
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Ask a Question' })).toBeInTheDocument();
  });
});

describe('Toolbar — primary nav order (t/1186, Design t/1186#3; supersedes t/4535)', () => {
  beforeEach(() => { mockFlags.value = { 'env-electron-opeds': true }; mockPrefsState.viewMode = 'advanced'; });

  it('renders Rosetta Stone, Debate, Ask a Question, Chat, Op-Ed Studies, Taxonomy in that DOM order in Advanced (no Search button on this rail, t/2813)', () => {
    renderWithTopic(<Toolbar />);
    const labels = ['Rosetta Stone', 'Debate', 'Ask a Question', 'Chat', 'Op-Ed Studies', 'Taxonomy'];
    const buttons = labels.map(name => screen.getByRole('button', { name }));
    // Document order === tab order for plain (no explicit tabIndex) buttons, so this also
    // proves the AC's "keyboard tab order follows the visual order".
    for (let i = 1; i < buttons.length; i++) {
      expect(buttons[i - 1].compareDocumentPosition(buttons[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it('keeps the same order when Op-Eds is gated off (order among what IS shown)', () => {
    mockFlags.value = {};
    renderWithTopic(<Toolbar />);
    const labels = ['Rosetta Stone', 'Debate', 'Ask a Question', 'Chat', 'Taxonomy'];
    const buttons = labels.map(name => screen.getByRole('button', { name }));
    expect(screen.queryByRole('button', { name: 'Op-Ed Studies' })).toBeNull(); // still gated (AC)
    for (let i = 1; i < buttons.length; i++) {
      expect(buttons[i - 1].compareDocumentPosition(buttons[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });
});

describe('Toolbar — Rosetta Stone topmost rail button (t/4543, PI decision t/4541#1)', () => {
  beforeEach(() => {
    mockFlags.value = {};
    mockPrefsState.viewMode = 'simple';
    mockTaxonomyStore.activeTab = 'accelerationist';
  });

  it('shows the Rosetta Stone button unconditionally (no gate)', () => {
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Rosetta Stone' })).toBeInTheDocument();
  });

  it('marks it active when activeTab is rosetta-stone', () => {
    mockTaxonomyStore.activeTab = 'rosetta-stone';
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Rosetta Stone' })).toHaveClass('toolbar-nav-active');
  });

  it('calls setActiveTab with rosetta-stone when clicked', async () => {
    mockTaxonomyStore.activeTab = 'chat';
    renderWithTopic(<Toolbar />);
    await userEvent.click(screen.getByRole('button', { name: 'Rosetta Stone' }));
    expect(mockTaxonomyStore.setActiveTab).toHaveBeenCalledWith('rosetta-stone');
  });
});

// t/4772 (was t/4689's boolean dot): the rail running-indicator dot on Chat/Debate, now counting
// only runs elsewhere. Exercised against the real runningSignal module (not mocked) — same
// pattern as runningSignal.test.ts — since the behavior under test IS the subscription wiring.
// navHistory isn't mocked in this file, so its default `current()` never matches a registered
// run's placeKey — every registered run here is "elsewhere" by construction.
describe('Toolbar — running-indicator dot (t/4772)', () => {
  beforeEach(async () => {
    const { __resetRunningSignalForTest } = await import('../../navigation/runningSignal');
    __resetRunningSignalForTest();
  });

  it('shows no dot and the plain aria-label when nothing is running', () => {
    renderWithTopic(<Toolbar />);
    const chatBtn = screen.getByRole('button', { name: 'Chat' });
    expect(chatBtn.querySelector('.toolbar-nav-running-dot')).toBeNull();
  });

  it('shows the dot and a counted aria-label on Chat while a chat run is registered elsewhere', async () => {
    const { registerRun } = await import('../../navigation/runningSignal');
    registerRun('chat', 'chat-1', 'My chat');
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Chat, 1 running' })).toBeInTheDocument();
  });

  it('counts more than one run elsewhere', async () => {
    const { registerRun } = await import('../../navigation/runningSignal');
    registerRun('chat', 'chat-1', 'My chat');
    registerRun('chat', 'chat-2', 'Other chat');
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Chat, 2 running' })).toBeInTheDocument();
  });

  it('shows the dot on Debate independently of Chat', async () => {
    const { registerRun } = await import('../../navigation/runningSignal');
    registerRun('debate', 'debate-1', 'My debate');
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Debate, 1 running' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument(); // unaffected
  });

  it('clears the dot once the run finishes', async () => {
    const { registerRun } = await import('../../navigation/runningSignal');
    const finish = registerRun('chat', 'chat-1', 'My chat');
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Chat, 1 running' })).toBeInTheDocument();

    act(() => { finish('done'); });
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();
  });
});

describe('Toolbar — purpose hints, labelled Advanced switch and Help on the rail (t/1186)', () => {
  beforeEach(() => { mockFlags.value = { 'env-electron-opeds': true }; mockPrefsState.viewMode = 'simple'; });

  const HINTS: Record<string, string> = {
    'Rosetta Stone': 'Start here: what this is, with an example',
    Debate: 'Understand a question: three perspectives argue it',
    'Ask a Question': 'Type your own question',
    Taxonomy: 'Browse what each perspective believes, wants and intends',
    Chat: 'Talk a question through with one perspective',
    'Op-Ed Studies': 'Read and draft op-eds from a debate',
  };

  it('every primary entry carries its purpose as aria-description', () => {
    mockPrefsState.viewMode = 'advanced'; // Ask a Question is Advanced only (t/1283)
    renderWithTopic(<Toolbar />);
    for (const [name, hint] of Object.entries(HINTS)) {
      expect(screen.getByRole('button', { name }).getAttribute('aria-description')).toBe(hint);
    }
  });

  it('t/1283: the Simple rail is Rosetta Stone, Debate, Chat, Op-Ed Studies, Taxonomy, in that order', () => {
    renderWithTopic(<Toolbar />);
    const labels = ['Rosetta Stone', 'Debate', 'Chat', 'Op-Ed Studies', 'Taxonomy'];
    const buttons = labels.map(name => screen.getByRole('button', { name }));
    for (let i = 1; i < buttons.length; i++) {
      expect(buttons[i - 1].compareDocumentPosition(buttons[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    expect(screen.queryByRole('button', { name: 'Ask a Question' })).toBeNull();
  });

  it('the hint card shows on hover, leaves with the pointer, and is drawn outside the scrolling rail (a portal on document.body)', async () => {
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
    await userEvent.hover(debate);
    const card = document.querySelector('.toolbar-hint') as HTMLElement;
    expect(card.textContent).toBe(HINTS.Debate);
    expect(card.parentElement).toBe(document.body);
    expect(card.getAttribute('aria-hidden')).toBe('true');
    await userEvent.unhover(debate);
    await waitFor(() => expect(document.querySelector('.toolbar-hint')).toBeNull()); // after the pointer-grace delay (t/1430)
  });

  it('the hint card shows on keyboard focus and Escape dismisses it', async () => {
    renderWithTopic(<Toolbar />);
    await userEvent.tab(); // first rail button: Rosetta Stone
    expect(document.querySelector('.toolbar-hint')?.textContent).toBe(HINTS['Rosetta Stone']);
    await userEvent.keyboard('{Escape}');
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('the Taxonomy button (a separate code path) shows its hint on hover too', async () => {
    renderWithTopic(<Toolbar />);
    const taxonomy = screen.getByRole('button', { name: 'Taxonomy' });
    await userEvent.hover(taxonomy);
    expect(document.querySelector('.toolbar-hint')?.textContent).toBe(HINTS.Taxonomy);
    await userEvent.unhover(taxonomy);
    await waitFor(() => expect(document.querySelector('.toolbar-hint')).toBeNull());
  });

  it('the card sits to the right of its button (left = rect.right + 8), centred on it vertically', async () => {
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    vi.spyOn(debate, 'getBoundingClientRect').mockReturnValue({ left: 2, top: 100, right: 62, bottom: 152, width: 60, height: 52, x: 2, y: 100, toJSON: () => ({}) } as DOMRect);
    await userEvent.hover(debate);
    const card = document.querySelector('.toolbar-hint') as HTMLElement;
    expect(card.style.left).toBe('70px');   // 62 + 8
    expect(card.style.top).toBe('126px');   // 100 + 52 / 2
  });

  it('the card hides when the rail itself scrolls (scroll does not bubble: the listener must capture)', async () => {
    const { container } = renderWithTopic(<Toolbar />);
    await userEvent.hover(screen.getByRole('button', { name: 'Chat' }));
    expect(document.querySelector('.toolbar-hint')).not.toBeNull();
    const rail = container.querySelector('.toolbar-top') as HTMLElement;
    act(() => { rail.dispatchEvent(new Event('scroll', { bubbles: false })); });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('removes its scroll listener when the card goes away or the rail unmounts', async () => {
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderWithTopic(<Toolbar />);
    const chat = screen.getByRole('button', { name: 'Chat' });
    await userEvent.hover(chat);
    await userEvent.unhover(chat);
    await waitFor(() => expect(document.querySelector('.toolbar-hint')).toBeNull());
    // The card leaves the DOM before React runs the effect's cleanup, so wait for the cleanup itself (t/3799).
    await waitFor(() => expect(remove.mock.calls.some(c => c[0] === 'scroll')).toBe(true));
    unmount();
    remove.mockRestore();
  });

  it('the card hides when anything scrolls', async () => {
    renderWithTopic(<Toolbar />);
    await userEvent.hover(screen.getByRole('button', { name: 'Chat' }));
    expect(document.querySelector('.toolbar-hint')).not.toBeNull();
    act(() => { window.dispatchEvent(new Event('scroll')); });
    expect(document.querySelector('.toolbar-hint')).toBeNull();
  });

  it('the Advanced switch shows the word, and says Simple once in Advanced view', () => {
    const { unmount } = renderWithTopic(<Toolbar />);
    expect(within(screen.getByRole('button', { name: 'Switch to Advanced view' })).getByText('Advanced')).toBeTruthy();
    unmount();
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(within(screen.getByRole('button', { name: 'Switch to Simple view' })).getByText('Simple')).toBeTruthy();
  });

  it.each([['simple'], ['advanced']] as const)('Help is on the rail with its visible label in %s view', (mode) => {
    mockPrefsState.viewMode = mode;
    renderWithTopic(<Toolbar />);
    const help = screen.getByRole('button', { name: 'Help' });
    expect(within(help).getByText('Help')).toBeTruthy();
    expect((help as HTMLButtonElement).disabled).toBe(false);
  });

  // t/1305 (the human, Design spec): the admin reload icon is a tool, so Simple view does not render it.
  it('the reload icon is not rendered in Simple view and stays in Advanced (admin)', () => {
    mockFlags.value = { 'permission-admin-features': true };
    mockPrefsState.viewMode = 'simple';
    const { unmount } = renderWithTopic(<Toolbar />);
    expect(screen.queryByRole('button', { name: 'Reload taxonomy data' })).toBeNull();
    for (const name of ['Feedback', 'Settings', 'Help', 'Switch to Advanced view']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
    unmount();
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Reload taxonomy data' })).toBeInTheDocument();
  });

  // t/1330: the reload icon needs BOTH the admin flag and Advanced view; a website visitor never sees it in either view.
  it.each(['simple', 'advanced'] as const)('a website visitor never gets the reload icon (%s view)', (mode) => {
    desktopApp.value = false;
    mockFlags.value = {};
    mockPrefsState.viewMode = mode;
    renderWithTopic(<Toolbar />);
    expect(screen.queryByRole('button', { name: 'Reload taxonomy data' })).toBeNull();
    desktopApp.value = true;
  });

  // t/3569: the desktop never sets the admin flag and had this button before the website's was gated.
  it('the desktop app has the reload icon in Advanced view without the admin flag', () => {
    mockFlags.value = {};
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(screen.getByLabelText('Reload taxonomy data')).toBeTruthy();
  });

  it.each([[{}], [{ 'env-electron-opeds': true }], [{ 'permission-admin-features': true }]] as const)('Help stays present and enabled with flags %j', (flags) => {
    mockFlags.value = flags as Record<string, boolean>;
    renderWithTopic(<Toolbar />);
    const help = screen.getByRole('button', { name: 'Help' });
    expect((help as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Toolbar — the rail follows the tools of the topic (t/2587, Design t/2588)', () => {
  beforeEach(() => { mockClientTools.value = 'all'; });

  it('a topic that offers every tool shows Debate and Chat', () => {
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Debate' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();
  });

  it('a reading-only topic shows Rosetta Stone and Taxonomy, and neither Debate nor Chat', () => {
    mockClientTools.value = [];
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Rosetta Stone' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Taxonomy' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Debate' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull();
  });

  it('a reading-only topic in Advanced view has no More drawer (nothing is left in it), and keeps the view toggle', () => {
    mockClientTools.value = [];
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(screen.queryByRole('button', { name: 'Other Tools' })).toBeNull();
    expect(screen.getByRole('button', { name: /switch to simple view/i })).toBeInTheDocument();
    mockPrefsState.viewMode = 'simple';
  });

  it('a topic that offers every tool keeps the Other Tools drawer in Advanced view', () => {
    mockPrefsState.viewMode = 'advanced';
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Other Tools' })).toBeInTheDocument();
    mockPrefsState.viewMode = 'simple';
  });

  it('a topic that offers one tool shows that tool only', () => {
    mockClientTools.value = ['chat'];
    renderWithTopic(<Toolbar />);
    expect(screen.getByRole('button', { name: 'Chat' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Debate' })).toBeNull();
  });
});
