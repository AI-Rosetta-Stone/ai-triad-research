// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2568 (tests only): pins for DebateLibraryPanel.tsx as it is on main: the toolbar left panel's full-width class, width and
// phone close button; table mode's choice between the community detail, the workspace and nothing, and the example bar's
// "ask" going to the inquiry tab; and the library panel's chrome (class, width, the collapse strip, hidden) and what it hands
// LibraryListPage (the docs link in the intro, community-first on the web, the restore key). Children are stubs that show
// their props.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';

const h = vi.hoisted(() => ({
  fullWidth: false,
  isFullWidthPanel: vi.fn(),
  setActiveTab: vi.fn(),
  listProps: null as Record<string, unknown> | null,
  dialogProps: null as Record<string, unknown> | null,
}));

vi.mock('../../hooks/useTaxonomyStore', () => ({ useTaxonomyStore: { getState: () => ({ setActiveTab: h.setActiveTab }) } }));
vi.mock('../shared/ToolbarPaneRenderer', () => ({
  isFullWidthPanel: (...a: unknown[]) => { h.isFullWidthPanel(...a); return h.fullWidth; },
  ToolbarPaneRenderer: ({ panel }: { panel: string | null }) => <div data-testid="pane">{panel}</div>,
  PhoneToolClose: () => <div data-testid="phone-close" />,
}));
vi.mock('./NewDebateDialog', () => ({ NewDebateDialog: (p: Record<string, unknown>) => { h.dialogProps = p; return null; } }));
// t/3929: these panes show a slot for the one kept workspace.
vi.mock('./KeptWorkspace', () => ({ WorkspaceSlot: () => <div data-testid="workspace" /> }));
vi.mock('../shared/TheoryLink', () => ({ TheoryLink: ({ docPath, text }: { docPath: string; text: string }) => <a data-testid="theory" data-doc={docPath}>{text}</a> }));
vi.mock('../shared/LibraryListPage', () => ({
  LibraryListPage: (p: Record<string, unknown>) => { h.listProps = p; return <div data-testid="list">{p.intro as ReactNode}</div>; },
}));
vi.mock('./HomeExampleBar', () => ({ HomeExampleBar: ({ onAsk }: { onAsk: () => void }) => <button type="button" data-testid="example-bar" onClick={onAsk}>ask</button> }));
vi.mock('./CommunityDebateDetail', () => ({ CommunityDebateDetail: ({ debate }: { debate: { id: string } }) => <div data-testid="community-detail">{debate.id}</div> }));

import { ToolbarLeftPanel, DebateTableMode, NewDebateDialogHost } from './DebateLibraryPanel';

const noop = vi.fn();

function toolbar(isPhone = false) {
  return render(
    <ToolbarLeftPanel toolbarPanel="search" promptInspectorActive={true} width={240} isPhone={isPhone}
      setSearchPreviewId={noop} setLineagePreviewValue={noop} setSelectedPromptEntry={noop} setPromptInspectorActive={noop} />,
  );
}

const ACTIVE = { id: 'own-1' } as never;
const COMMUNITY = { id: 'cd-1' } as never;

function tableMode(o: { isTableMode?: boolean; activeDebate?: unknown; selected?: unknown; variant?: 'my' | 'community'; fullWidth?: boolean; setListCollapsed?: () => void } = {}) {
  return render(
    <DebateTableMode
      isTableMode={o.isTableMode ?? true}
      activeDebate={(o.activeDebate ?? null) as never}
      selectedCommunityDebate={(o.selected ?? null) as never}
      lastOpenedVariant={o.variant ?? 'my'}
      handleExport={noop}
      exportStatus={null}
      handleDebateTopic={noop}
      libraryPanelProps={{
        width: 300, fullWidth: o.fullWidth ?? false, setListCollapsed: (o.setListCollapsed ?? noop) as never, config: {} as never,
        myRows: [], myLoading: false, communityRows: [], communityLoading: false, onOpenMy: noop, onOpenCommunity: noop,
        intro: <span data-testid="intro" />,
      }}
    />,
  );
}

beforeEach(() => {
  h.fullWidth = false;
  h.isFullWidthPanel.mockReset();
  h.setActiveTab.mockReset();
  h.listProps = null;
});

describe('ToolbarLeftPanel (t/2568 pins)', () => {
  it('not full width: "list-panel" at the given width; the rule is asked with the panel and the inspector flag', () => {
    const { container } = toolbar();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('list-panel');
    expect(root.style.width).toBe('240px');
    expect(h.isFullWidthPanel).toHaveBeenCalledWith('search', true);
    expect(screen.getByTestId('pane').textContent).toBe('search');
  });

  it('full width: "list-panel list-panel-full" with no width', () => {
    h.fullWidth = true;
    const { container } = toolbar();
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('list-panel list-panel-full');
    expect(root.getAttribute('style')).toBeNull();
  });

  it('the phone close button shows on a phone only', () => {
    const phone = toolbar(true);
    expect(screen.getByTestId('phone-close')).toBeInTheDocument();
    phone.unmount();
    toolbar(false);
    expect(screen.queryByTestId('phone-close')).toBeNull();
  });
});

describe('DebateTableMode: the detail slot (t/2568 pins)', () => {
  it('a community debate opened from Community: the example bar and the community detail', async () => {
    const { container } = tableMode({ variant: 'community', selected: COMMUNITY, activeDebate: ACTIVE });
    const detail = container.querySelector('.debate-tab-table-detail')!;
    expect(detail).not.toBeNull();
    expect(screen.getByTestId('community-detail').textContent).toBe('cd-1');
    expect(screen.queryByTestId('workspace')).toBeNull();
    await userEvent.setup().click(screen.getByTestId('example-bar'));
    expect(h.setActiveTab).toHaveBeenCalledWith('inquiry');
  });

  it('a selected community debate but the last open was My: the workspace, not the community detail', async () => {
    tableMode({ variant: 'my', selected: COMMUNITY, activeDebate: ACTIVE });
    expect(screen.getByTestId('workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('community-detail')).toBeNull();
    await userEvent.setup().click(screen.getByTestId('example-bar'));
    expect(h.setActiveTab).toHaveBeenCalledWith('inquiry');
  });

  it('Community last opened with nothing selected: the workspace for the active debate', () => {
    tableMode({ variant: 'community', selected: null, activeDebate: ACTIVE });
    expect(screen.getByTestId('workspace')).toBeInTheDocument();
    expect(screen.queryByTestId('community-detail')).toBeNull();
  });

  it('My last opened, a community debate selected and no active debate: an empty detail slot', () => {
    const { container } = tableMode({ variant: 'my', selected: COMMUNITY, activeDebate: null });
    expect(container.querySelector('.debate-tab-table-detail')!.childElementCount).toBe(0);
    expect(screen.queryByTestId('example-bar')).toBeNull();
  });

  it('no detail outside table mode, and the library is then not hidden', () => {
    const { container } = tableMode({ isTableMode: false, activeDebate: ACTIVE });
    expect(container.querySelector('.debate-tab-table-detail')).toBeNull();
    expect((container.querySelector('.debate-session-list') as HTMLElement).hidden).toBe(false);
  });

  it('while the detail shows, the library stays mounted but hidden', () => {
    const { container } = tableMode({ activeDebate: ACTIVE });
    expect((container.querySelector('.debate-session-list') as HTMLElement).hidden).toBe(true);
  });
});

describe('DebateLibraryPanel chrome (t/2568 pins)', () => {
  it('not full width: the width, and a collapse strip whose button collapses the list', async () => {
    const setListCollapsed = vi.fn();
    const { container } = tableMode({ isTableMode: false, setListCollapsed });
    const panel = container.querySelector('.debate-session-list') as HTMLElement;
    expect(panel.className).toBe('list-panel debate-session-list');
    expect(panel.style.width).toBe('300px');
    const strip = panel.querySelector('.debate-lib-accessory-strip')!;
    const button = strip.querySelector('button')!;
    expect(button.className).toBe('pane-collapse-btn');
    expect(button.getAttribute('title')).toBe('Collapse');
    expect(button.getAttribute('aria-label')).toBe('Collapse panel');
    expect(button.textContent).toBe('‹');
    await userEvent.setup().click(button);
    expect(setListCollapsed).toHaveBeenCalledWith(true);
  });

  it('full width: no width and no strip', () => {
    const { container } = tableMode({ isTableMode: false, fullWidth: true });
    const panel = container.querySelector('.debate-session-list') as HTMLElement;
    expect(panel.getAttribute('style')).toBeNull();
    expect(panel.querySelector('.debate-lib-accessory-strip')).toBeNull();
  });

  it('LibraryListPage gets the docs link before the intro, community first on the web, and restore key "debate"', () => {
    tableMode({ isTableMode: false });
    expect(h.listProps!.restoreKey).toBe('debate');
    expect(h.listProps!.defaultCommunityOnWeb).toBe(true);
    const link = screen.getByTestId('theory');
    expect(link.getAttribute('data-doc')).toBe('docs/debate-system-overview.md');
    expect(link.textContent).toBe('Debate system overview');
    expect(link.parentElement!.className).toBe('theory-link-row theory-link-row-flush');
    expect(link.parentElement!.nextElementSibling).toBe(screen.getByTestId('intro'));
  });
});

describe('NewDebateDialogHost (t/2568 pins)', () => {
  it('hands the prefill topic, POVers, audience and source type to the dialog', () => {
    const onClose = vi.fn();
    render(<NewDebateDialogHost prefill={{ topic: 'T', povers: ['safetyist'], audience: 'policymakers' as never, sourceType: 'url' }} onClose={onClose} />);
    expect(h.dialogProps).toEqual({ onClose, initialTopic: 'T', initialPovers: ['safetyist'], initialAudience: 'policymakers', initialSourceType: 'url' });
  });

  it('with no prefill, every initial value is undefined', () => {
    const onClose = vi.fn();
    render(<NewDebateDialogHost prefill={null} onClose={onClose} />);
    expect(h.dialogProps).toEqual({ onClose, initialTopic: undefined, initialPovers: undefined, initialAudience: undefined, initialSourceType: undefined });
  });
});
