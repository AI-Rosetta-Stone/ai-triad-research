// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1936 (docs/ux/navigation-tool-memory.md sections 4 to 6, acceptance 2, 3, 7): the rail, the bottom nav and the More menu apply the same
// tool-memory rules. activateTool is the unit under the surfaces' feet (covered in navigation/activateTool.test.ts): here it is a spy, and the
// history is the real navHistory, so what the surfaces read (active tool, remembered instance) is what the app would show.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent, within, act } from '@testing-library/react';
import { renderWithTopic } from '../../topic/testing';

const mockTaxonomyStore = {
  activeTab: 'debate' as string,
  setActiveTab: vi.fn(),
  toolbarPanel: null as string | null,
  setToolbarPanel: vi.fn(),
  selectedNodeId: null as string | null,
  selectedEdge: null,
  relatedNodeId: null,
  clearSimilarSearch: vi.fn(),
  getLabelForId: vi.fn(),
  showRelatedEdges: vi.fn(),
  attributeFilter: null,
  runAttributeFilter: vi.fn(),
  clearAttributeFilter: vi.fn(),
  attributeInfo: null,
  showAttributeInfo: vi.fn(),
  clearAttributeInfo: vi.fn(),
  loadAll: vi.fn(),
  loading: false,
};
vi.mock('../../hooks/useTaxonomyStore', () => {
  const hook = () => mockTaxonomyStore;
  hook.setState = vi.fn();
  hook.getState = () => mockTaxonomyStore;
  return { useTaxonomyStore: hook };
});

vi.mock('../../store/preferencesStore', () => ({
  usePreferencesStore: (selector: (s: { viewMode: string; setViewMode: () => void; hydrate: () => void }) => unknown) =>
    selector({ viewMode: 'advanced', setViewMode: vi.fn(), hydrate: vi.fn() }),
}));
vi.mock('@bridge', () => ({
  isElectronMode: () => true,
  api: { adminReviewStats: vi.fn().mockResolvedValue({ total: 0 }), adminReviewConfigured: vi.fn().mockResolvedValue(false), openChatWindow: vi.fn(), openExternal: vi.fn(), clipboardWriteText: vi.fn() },
}));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAuthStatus', () => ({
  useAuthStatus: () => ({ anonymous: false, user: { name: 'Test' }, loading: false }),
  useUserProfile: () => null,
}));
const { mockFlags } = vi.hoisted(() => ({ mockFlags: { value: { 'env-electron-opeds': true } as Record<string, boolean> } }));
vi.mock('../../hooks/useFeatureFlags', () => ({
  useFlag: (name: string) => mockFlags.value[name] ?? false,
  useFeatureFlagStore: (selector: (s: { flags: Record<string, boolean> }) => unknown) => selector({ flags: mockFlags.value }),
}));
vi.mock('../../hooks/useTierInfo', () => ({ useTierInfo: () => ({ tier: null, usage: null, loading: false, refresh: vi.fn() }) }));
const { mockBreakpoint } = vi.hoisted(() => ({ mockBreakpoint: { value: 'desktop' as string } }));
vi.mock('../../hooks/useBreakpoint', () => ({ useBreakpoint: () => mockBreakpoint.value }));
vi.mock('../settings/HelpDialog', () => ({ HelpDialog: () => null }));
vi.mock('../settings/SettingsDialog', () => ({ SettingsDialog: () => null }));
vi.mock('./FeedbackPopover', () => ({ FeedbackPopover: () => null }));

const activate = vi.hoisted(() => vi.fn());
vi.mock('../../navigation/activateTool', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../navigation/activateTool')>()), activateTool: activate }));

import { Toolbar } from './Toolbar';
import { BottomNav } from './BottomNav';
import { HamburgerMenu } from './HamburgerMenu';
import { navHistory } from '../../navigation';
import { __resetToolMemoryForTest } from '../../navigation/toolMemory';

const DEBATE = { path: '/debate/d1', placeKey: 'debate:d1', label: 'Debate: Pause on frontier AI' };
const CHAT_LIST = { path: '/chat', placeKey: 'chat:none', label: 'Chat' };

/** The user was reading a debate, then went to Chat's list: Debate is remembered on its instance, Chat is active on its collection. */
function seedDebateRemembered() {
  navHistory.push(DEBATE);
  navHistory.push(CHAT_LIST);
}

beforeEach(() => {
  __resetToolMemoryForTest();
  activate.mockClear();
  mockBreakpoint.value = 'desktop';
  mockTaxonomyStore.activeTab = 'chat';
  mockFlags.value = { 'env-electron-opeds': true };
});
afterEach(() => { vi.restoreAllMocks(); });

describe('the rail (Toolbar)', () => {
  it('a click goes to the tool last state', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Debate' }));
    expect(activate).toHaveBeenCalledWith('debate', 'last', expect.anything());
  });

  it('a double-click goes to the collection', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Debate' }));
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
  });

  it('Shift+Enter on a focused tool goes to the collection, and the key does not also click', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    const notPrevented = fireEvent.keyDown(debate, { key: 'Enter', shiftKey: true });
    expect(notPrevented).toBe(false); // preventDefault: the browser's Enter click is cancelled
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
    expect(activate).not.toHaveBeenCalledWith('debate', 'last', expect.anything());
  });

  it('Shift+Space goes to the collection (and its key-up does not click)', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    expect(fireEvent.keyDown(debate, { key: ' ', shiftKey: true })).toBe(false);
    expect(fireEvent.keyUp(debate, { key: ' ', shiftKey: true })).toBe(false);
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
  });

  it('a plain Enter or Space is an ordinary click, not the list', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    expect(fireEvent.keyDown(debate, { key: 'Enter' })).toBe(true);
    expect(activate).not.toHaveBeenCalled();
  });

  it('the context menu has one item, Go to {Tool} list, which goes to the collection', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Debate' }), { clientX: 40, clientY: 60 });
    const menu = screen.getByRole('menu', { name: 'Debate menu' });
    expect(within(menu).getAllByRole('menuitem')).toHaveLength(1);
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Go to Debate list' }));
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('the context menu item is disabled on a tool that is already on its list, and Escape closes the menu', () => {
    seedDebateRemembered(); // Chat is active on its collection
    renderWithTopic(<Toolbar />);
    fireEvent.contextMenu(screen.getByRole('button', { name: 'Chat' }), { clientX: 10, clientY: 10 });
    const item = screen.getByRole('menuitem', { name: 'Go to Chat list' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(item);
    expect(activate).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a tool with a remembered instance (not active) is described: where it returns to and Shift+Enter, with aria-keyshortcuts', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    expect(debate).toHaveAttribute('aria-keyshortcuts', 'Shift+Enter');
    expect(debate).toHaveAttribute('aria-description', 'Debate: back to Pause on frontier AI. Double-click for the list.');
    const described = document.getElementById(debate.getAttribute('aria-describedby')!);
    expect(described?.textContent).toBe('Returns to Pause on frontier AI. Press Shift+Enter for the list.');
  });

  it('the active tool on an instance says Double-click for the list and Press Shift+Enter', () => {
    navHistory.push(DEBATE);
    mockTaxonomyStore.activeTab = 'debate';
    renderWithTopic(<Toolbar />);
    const debate = screen.getByRole('button', { name: 'Debate' });
    expect(debate).toHaveAttribute('aria-description', 'Debate. Double-click for the list.');
    expect(document.getElementById(debate.getAttribute('aria-describedby')!)?.textContent).toBe('Press Shift+Enter for the list.');
  });

  it('a tool with nothing remembered has no description and no shortcut attribute', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    const opeds = screen.getByRole('button', { name: 'Op-Ed Studies' });
    expect(opeds).not.toHaveAttribute('aria-describedby');
    expect(opeds).not.toHaveAttribute('aria-keyshortcuts');
  });

  it('truncates a long instance title at 60 characters with an ellipsis', () => {
    const long = 'x'.repeat(80);
    navHistory.push({ path: '/debate/d9', placeKey: 'debate:d9', label: `Debate: ${long}` });
    navHistory.push(CHAT_LIST);
    renderWithTopic(<Toolbar />);
    const tip = screen.getByRole('button', { name: 'Debate' }).getAttribute('aria-description')!;
    expect(tip).toContain(`${'x'.repeat(59)}…`);
    expect(tip).not.toContain('x'.repeat(60));
  });

  it('Taxonomy is a tool of the rail too', () => {
    seedDebateRemembered();
    renderWithTopic(<Toolbar />);
    fireEvent.click(screen.getByRole('button', { name: 'Taxonomy' }));
    expect(activate).toHaveBeenCalledWith('taxonomy', 'last', expect.anything());
  });
});

describe('the bottom nav', () => {
  beforeEach(() => { mockBreakpoint.value = 'phone'; });

  it('a tap on an inactive tool goes to its last state', () => {
    seedDebateRemembered();
    renderWithTopic(<BottomNav />);
    fireEvent.click(screen.getByRole('button', { name: /Debate/ }));
    expect(activate).toHaveBeenCalledWith('debate', 'last', expect.anything());
  });

  it('a tap on the ACTIVE tool, on an instance, goes to its collection (the touch equivalent)', () => {
    navHistory.push(DEBATE);
    mockTaxonomyStore.activeTab = 'debate';
    renderWithTopic(<BottomNav />);
    fireEvent.click(screen.getByRole('button', { name: /Debate/ }), { detail: 1 }); // a pointer click (detail 0 is a keyboard click)
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
    expect(activate).not.toHaveBeenCalledWith('debate', 'last', expect.anything());
  });

  it('a tap on the active tool on its collection does the ordinary click (a no-op in activateTool)', () => {
    navHistory.push(CHAT_LIST);
    renderWithTopic(<BottomNav />);
    fireEvent.click(screen.getByRole('button', { name: /Chat/ }));
    expect(activate).toHaveBeenCalledWith('chat', 'last', expect.anything());
  });

  it('carries the same tooltip as the rail for a remembered instance', () => {
    seedDebateRemembered();
    renderWithTopic(<BottomNav />);
    expect(screen.getByRole('button', { name: /Debate/ })).toHaveAttribute('title', 'Debate: back to Pause on frontier AI. Double-click for the list.');
  });
});

describe('the More menu', () => {
  // Debate and Chat are in the bottom nav while the debate context is active: the More sheet lists them on a phone from another tool.
  beforeEach(() => { mockBreakpoint.value = 'phone'; mockTaxonomyStore.activeTab = 'accelerationist'; });

  it('a tool row goes to the last state and the menu closes', () => {
    seedDebateRemembered();
    const onClose = vi.fn();
    renderWithTopic(<HamburgerMenu isOpen onClose={onClose} />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Debate/ })[0]);
    expect(activate).toHaveBeenCalledWith('debate', 'last', expect.anything());
    expect(onClose).toHaveBeenCalled();
  });

  it('a tool with a remembered instance shows its title as a second line and a List button that goes to the collection and closes the menu', () => {
    seedDebateRemembered();
    const onClose = vi.fn();
    renderWithTopic(<HamburgerMenu isOpen onClose={onClose} />);
    expect(screen.getByText('Pause on frontier AI')).toHaveClass('hamburger-item-instance');
    fireEvent.click(screen.getByRole('button', { name: 'Debate list' }));
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
    expect(onClose).toHaveBeenCalled();
  });

  it('Shift+Enter and Shift+Space on a focused tool row go to the LIST and close the menu (double-click on a row is not supported: the sheet closes on the first click, the List button is the touch path)', () => {
    seedDebateRemembered();
    const onClose = vi.fn();
    renderWithTopic(<HamburgerMenu isOpen onClose={onClose} />);
    const row = screen.getAllByRole('button', { name: /^Debate/ })[0];
    expect(fireEvent.keyDown(row, { key: 'Enter', shiftKey: true })).toBe(false);
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
    expect(activate).not.toHaveBeenCalledWith('debate', 'last', expect.anything());
    expect(onClose).toHaveBeenCalled();
    activate.mockClear();
    expect(fireEvent.keyDown(row, { key: ' ', shiftKey: true })).toBe(false);
    expect(activate).toHaveBeenCalledWith('debate', 'collection', expect.anything());
  });

  it('a tool without a remembered instance shows no second line and no List button', () => {
    seedDebateRemembered();
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Chat list' })).toBeNull(); // Chat is on its collection
    expect(screen.queryByRole('button', { name: 'Op-Ed Studies list' })).toBeNull();
  });

  it('after the user goes to the collection the second line and the List button are gone (the collection is the last state)', () => {
    seedDebateRemembered();
    renderWithTopic(<HamburgerMenu isOpen onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Debate list' })).toBeInTheDocument();
    // the app reached Debate's collection
    act(() => { navHistory.push({ path: '/debate', placeKey: 'debate:none', label: 'Debate' }); });
    expect(screen.queryByRole('button', { name: 'Debate list' })).toBeNull();
  });
});
