// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2112 (TL p/10#1233, Design t/2112#3): at phone width the clarification footer's action row was clipped off-screen (Begin
// Debate unreachable) because the collapse was a one-time measurement of the buttons' natural widths tuned for a 374 px footer;
// the nav rail left 278 px. The layout is now the footer's own width, decided in CSS (a container query at 560 px), so:
//   - the "More actions" trigger and its menu are ALWAYS in the DOM (CSS shows one or the other), with Explore First and Refine
//     Topic in the menu and inline, so every action is reachable at either width;
//   - no measurement code remains.
// jsdom has no layout and cannot evaluate container queries, so the CSS rules are pinned as source text here and the real
// widths (360/390/412 with the rail, 1280, a narrowing resize) were measured in the dev web build (t/2112 comments).

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const h = vi.hoisted(() => ({ runClarification: vi.fn(), beginDebate: vi.fn(), createDebate: vi.fn(), generating: null as string | null }));
// (while a debate is generating the clarification footer is replaced by a status bar, so the footer is only tested idle)

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));
vi.mock('../../hooks/useAnonDebatesOff', () => ({ useAnonDebatesOff: () => false }));
vi.mock('react-markdown', () => ({ default: ({ children }: { children: string }) => <div>{children}</div> }));
vi.mock('remark-gfm', () => ({ default: {} }));
vi.mock('./utils', () => ({ speakerLabel: (s: string) => s, fixMarkdownLinks: (s: string) => s }));
vi.mock('./TopicCritique', () => ({ TopicCritiqueCard: () => null, DIMENSION_LABELS: {}, RATING_COLORS: {} }));
vi.mock('../../utils/lineageMatcher', () => ({ lineageMarkdownComponents: {} }));
vi.mock('zustand/react/shallow', () => ({ useShallow: (fn: unknown) => fn }));
vi.mock('../../hooks/useTaxonomyStore', () => ({
  MODELS_BY_BACKEND: { gemini: [{ value: 'gemini-flash', label: 'Flash' }] },
  useTaxonomyStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ getLabelForId: (i: string) => i }),
}));

const debate = {
  id: 'd1', phase: 'clarification', transcript: [], topic: { original: 'T', final: 'T', refined: null, background: '' },
  active_povers: ['safetyist'], user_is_pover: false, source_type: 'topic', source_ref: '', source_content: '', audience: 'policymakers',
  adaptive_staging: {},
};
const mockStore = (): Record<string, unknown> => ({
  activeDebate: debate, debateGenerating: h.generating, debateError: null, topicCritiqueLoading: false,
  runClarification: h.runClarification, beginDebate: h.beginDebate, runOpeningStatements: vi.fn(),
  initialCrossRespondRounds: 1, setInitialCrossRespondRounds: vi.fn(), openingOrder: [], setOpeningOrder: vi.fn(),
  toggleStepMode: vi.fn(), explorationModel: '', setExplorationModel: vi.fn(), runTopicCritique: vi.fn(),
  reEvaluateSuggestedTopic: vi.fn(), updateTopic: vi.fn(),
  createDebate: h.createDebate, loadDebate: vi.fn(), updatePhase: vi.fn(), saveDebate: vi.fn(),
});
vi.mock('../../hooks/useDebateStore', () => ({
  useDebateStore: Object.assign((sel: (s: unknown) => unknown) => sel(mockStore()), { getState: () => mockStore() }),
}));

import { ClarificationActions } from './ClarificationPanel';

const here = resolve(__dirname);
const css = readFileSync(resolve(here, 'ClarificationPanel.css'), 'utf-8');
const tsx = readFileSync(resolve(here, 'ClarificationPanel.tsx'), 'utf-8');

beforeEach(() => { vi.clearAllMocks(); h.generating = null; });

describe('the action row in the DOM (no measurement: every action is reachable at any width)', () => {
  it('Explore First, Refine Topic and Begin Debate are inline buttons; the More actions trigger is always rendered', () => {
    render(<ClarificationActions />);
    expect(screen.getByRole('button', { name: /^Explore First/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Refine Topic/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Begin Debate/ })).toBeTruthy();
    const trigger = screen.getByRole('button', { name: 'More actions' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('opening the trigger shows a menu holding Explore First and Refine Topic, and flips aria-expanded', () => {
    render(<ClarificationActions />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = screen.getByRole('menu');
    const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(e => e.textContent);
    expect(items).toEqual(['Explore First', 'Refine Topic']);
  });

  it('Escape closes the menu and returns focus to the trigger', () => {
    render(<ClarificationActions />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('a click outside closes the menu and returns focus to the trigger', () => {
    render(<ClarificationActions />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('the Refine Topic menu item runs the clarification and closes the menu', () => {
    render(<ClarificationActions />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refine Topic' }));
    expect(h.runClarification).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // t/2112 follow-up pins (Quality p/57#879): the menu's Explore First closes the menu, and is disabled while a start is
  // in flight, like the inline one. `isGenerating` cannot be set in this tree (ClarificationBody renders the footer only when
  // nothing is generating), so the reachable disabled state is `submitting`, set by Begin Debate.
  it('the Explore First menu item closes the menu (and starts the exploration)', async () => {
    render(<ClarificationActions />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Explore First' }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  // t/2112 follow-up (Quality p/57#879, TL p/10#1252): each menu item calls its OWN handler, not the other's. Closing the menu alone
  // would not notice Explore First wired to Refine's handler (or the reverse).
  it('the Explore First menu item starts the exploration (createDebate) and does NOT run the clarification', async () => {
    h.createDebate.mockResolvedValue('d2');
    render(<ClarificationActions />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Explore First' }));
    await vi.waitFor(() => expect(h.createDebate).toHaveBeenCalledTimes(1));
    expect(h.createDebate.mock.calls[0][7]).toBe('exploration');
    expect(h.runClarification).not.toHaveBeenCalled();
  });

  it('the Refine Topic menu item runs the clarification and does NOT start the exploration', () => {
    render(<ClarificationActions />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Refine Topic' }));
    expect(h.runClarification).toHaveBeenCalledTimes(1);
    expect(h.createDebate).not.toHaveBeenCalled();
  });

  it('the Explore First menu item is enabled when idle and DISABLED while a start is in flight (submitting)', async () => {
    let release: () => void = () => {};
    h.beginDebate.mockImplementation(() => new Promise<void>((r) => { release = r; }));
    render(<ClarificationActions />);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect((screen.getByRole('menuitem', { name: 'Explore First' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: /^Begin Debate/ }));
    // submitting is now true: the inline button reads Starting and the menu's Explore First is disabled too
    expect(await screen.findByRole('button', { name: /^Starting/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    expect((screen.getByRole('menuitem', { name: 'Explore First' }) as HTMLButtonElement).disabled).toBe(true);
    // Refine Topic stays enabled (it never had a disabled rule)
    expect((screen.getByRole('menuitem', { name: 'Refine Topic' }) as HTMLButtonElement).disabled).toBe(false);
    release();
  });

  it('Begin Debate starts the debate from the inline button', () => {
    render(<ClarificationActions />);
    fireEvent.click(screen.getByRole('button', { name: /^Begin Debate/ }));
    expect(h.beginDebate).toHaveBeenCalledTimes(1);
  });
});

describe('the layout is the footer\'s own width, in CSS (Design t/2112#3), not a measurement', () => {
  const narrow = (() => {
    const start = css.indexOf('@container');
    if (start === -1) return '';
    // the @container block: from its opening brace to the matching close
    const open = css.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') { depth--; if (depth === 0) return css.slice(open + 1, i); }
    }
    return '';
  })();

  it('the footer is a size container and the narrow rules sit in an @container query under 560 px', () => {
    expect(css).toMatch(/\.debate-setup-footer\s*\{[^}]*container-type:\s*inline-size/);
    expect(css).toMatch(/@container[^{]*\(max-width:\s*559px\)/);
    expect(narrow.length).toBeGreaterThan(0);
  });

  it('wide: the overflow anchor is hidden by default (one row of four buttons, unchanged)', () => {
    const outside = css.replace(narrow, '');
    expect(outside).toMatch(/\.debate-overflow-anchor\s*\{[^}]*display:\s*none/);
  });

  it('narrow: Debate options is a full row; the trigger is shown at 44 x 44; Begin Debate fills the second row at 44 px', () => {
    expect(narrow).toMatch(/\.debate-options-anchor\s*\{[^}]*flex:\s*1 1 100%/);
    expect(narrow).toMatch(/\.debate-options-trigger\s*\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.debate-overflow-anchor\s*\{[^}]*display:\s*(flex|block|inline-flex)/);
    expect(narrow).toMatch(/\.debate-overflow-trigger\s*\{[^}]*width:\s*44px[^}]*height:\s*44px|\.debate-overflow-trigger\s*\{[^}]*height:\s*44px[^}]*width:\s*44px/);
    expect(narrow).toMatch(/\.debate-setup-actions\s*\{[^}]*flex:\s*1 1 100%/);
    expect(narrow).toMatch(/\.debate-setup-collapsible\s*\{[^}]*display:\s*none/);
    expect(narrow).toMatch(/\.debate-setup-action-btn\.btn-primary\s*\{[^}]*flex:\s*1[^}]*min-height:\s*44px/);
  });

  it('narrow: the menu opens from the trigger left edge (not off-screen) and its items are 44 px touch targets', () => {
    expect(narrow).toMatch(/\.debate-overflow-menu\s*\{[^}]*left:\s*0[^}]*right:\s*auto/);
    expect(narrow).toMatch(/\.debate-overflow-item\s*\{[^}]*min-height:\s*44px/);
  });

  it('narrow: the options summary truncates with an ellipsis and never wraps', () => {
    expect(narrow).toMatch(/\.options-summary\s*\{[^}]*text-overflow:\s*ellipsis/);
    expect(narrow).toMatch(/\.options-summary\s*\{[^}]*white-space:\s*nowrap/);
  });

  it('the footer wraps instead of clipping (safety net) and does not hide overflow', () => {
    expect(css).toMatch(/\.debate-setup-footer\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).not.toMatch(/\.debate-setup-footer\s*\{[^}]*overflow:\s*hidden/);
  });

  it('no measure-once code remains in the component', () => {
    expect(tsx).not.toMatch(/ResizeObserver/);
    expect(tsx).not.toMatch(/naturalWidths/);
    expect(tsx).not.toMatch(/collapsedCount/);
  });
});
