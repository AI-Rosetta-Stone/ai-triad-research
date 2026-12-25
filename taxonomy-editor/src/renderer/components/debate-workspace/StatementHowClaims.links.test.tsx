// t/1315: claim ids in Attacked by / Supported by link to the claim's card; the jump opens, switches,
// scrolls, focuses and flashes; ids whose statement is not loaded stay plain text.

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { renderWithTopic as render } from '../../topic/testing';

vi.mock('../../utils/lineageMatcher', () => ({ extractLineageNames: () => [] }));
vi.mock('./VocabularyPanel', () => ({ LineageTermsView: () => null, VocabTermsView: () => null }));
vi.mock('./turnCollapse', () => ({ setTurnCollapsed: vi.fn() }));

import { StatementHowLayout } from './StatementHowLayout';
import { buildStatementHow } from './statementHow';
import { goToClaimLabel } from './StatementHowClaims';
import { goToClaim, CLAIM_FLASH_CLASS } from './claimJump';
import { scrollWithin } from '../../utils/scrollWithin';

// t/1662: the jump scrolls through scrollWithin.
vi.mock('../../utils/scrollWithin', () => ({ scrollWithin: vi.fn() }));
import { setTurnCollapsed } from './turnCollapse';

function node(id: string, source: string, text: string) {
  return { id, text, source_entry_id: source, taxonomy_refs: [] } as never;
}
function edge(source: string, target: string, type: 'attacks' | 'supports') {
  return { id: `AE-${source}-${target}`, source, target, type, weight: 1 } as never;
}

const TRANSCRIPT = [
  { id: 'e1', type: 'statement', speaker: 'accelerationist', content: 'a' },
  { id: 'e2', type: 'statement', speaker: 'safetyist', content: 'b', metadata: {} },
] as never[];
const ENTRY = TRANSCRIPT[1];
const NODES = [
  node('AN-1', 'e2', 'Safety claim'),
  node('AN-2', 'e2', 'Second safety claim'),
  node('AN-11', 'e1', 'Acc attack'),
  node('AN-4', 'gone', 'Support from a statement not loaded'),
];
const EDGES = [edge('AN-11', 'AN-1', 'attacks'), edge('AN-4', 'AN-1', 'supports'), edge('AN-2', 'AN-1', 'supports')];
const DEBATE = { transcript: TRANSCRIPT, argument_network: { nodes: NODES, edges: EDGES } } as never;

describe('statementHow: item entryId (t/1315)', () => {
  it('names the statement of a loaded node, and leaves it out when the statement is not in the transcript', () => {
    const m = buildStatementHow(ENTRY, NODES, EDGES, TRANSCRIPT);
    const items = [...m.claims[0].attacks, ...m.claims[0].supports];
    expect(items.find(i => i.id === 'AN-11')?.entryId).toBe('e1');
    expect(items.find(i => i.id === 'AN-2')?.entryId).toBe('e2');
    expect(items.find(i => i.id === 'AN-4')?.entryId).toBeUndefined();
  });
});

describe('claim links in the How cards (t/1315)', () => {
  it('renders the id as a link named for the camp, and the not-loaded id as plain text', () => {
    const onGo = vi.fn();
    render(<StatementHowLayout entry={ENTRY} debate={DEBATE} onGoToClaim={onGo} />);
    const link = screen.getByRole('button', { name: 'Go to Accelerationist claim ACC-AN-11' });
    expect(link.textContent).toBe('ACC-AN-11');
    fireEvent.click(link);
    expect(onGo).toHaveBeenCalledWith('AN-11', 'e1');
    expect(screen.queryByRole('button', { name: /AN-4\b/ })).toBeNull();
    expect(screen.getByText('Support from a statement not loaded')).toBeTruthy();
  });

  it('a same-statement target is a link too', () => {
    const onGo = vi.fn();
    render(<StatementHowLayout entry={ENTRY} debate={DEBATE} onGoToClaim={onGo} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go to Safetyist claim SAF-AN-2' }));
    expect(onGo).toHaveBeenCalledWith('AN-2', 'e2');
  });

  it('without a jump handler, no id is a link', () => {
    render(<StatementHowLayout entry={ENTRY} debate={DEBATE} />);
    expect(screen.queryByRole('button', { name: /^Go to/ })).toBeNull();
  });

  it('claim cards are focusable targets labelled by their heading', () => {
    render(<StatementHowLayout entry={ENTRY} debate={DEBATE} />);
    const card = document.getElementById('sh-claim-AN-1')!;
    expect(card.getAttribute('tabindex')).toBe('-1');
    expect(screen.getByRole('heading', { level: 4, name: /AN-1$/ })).toBeTruthy();
    expect(card.getAttribute('aria-labelledby')).toBe('sh-claim-AN-1-h');
  });

  it('goToClaimLabel falls back to the bare id for a non-POV speaker', () => {
    expect(goToClaimLabel({ id: 'AN-7', text: '', kind: 'attacks' }, BUILTIN_AI_CONTEXT.camps)).toBe('Go to claim AN-7');
  });
});

describe('goToClaim (t/1315)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(cb => { setTimeout(() => cb(0), 0); return 0; });
    vi.mocked(scrollWithin).mockClear();
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

  it('opens the other statement, switches it to Plan, then scrolls, focuses and flashes the claim card for 2 s', () => {
    const setTier = vi.fn();
    goToClaim({ nodeId: 'AN-11', entryId: 'e1', fromEntryId: 'e2', debateId: 'd1', setEntryDisplayTier: setTier as never });
    expect(setTurnCollapsed).toHaveBeenCalledWith('d1', 'e1', false);
    expect(setTier).toHaveBeenCalledWith('e1', 'reasoning');
    // The card appears after the store update renders.
    const card = document.createElement('div');
    card.id = 'sh-claim-AN-11';
    card.tabIndex = -1;
    document.body.appendChild(card);
    vi.advanceTimersByTime(1);
    expect(scrollWithin).toHaveBeenCalledWith(card, { block: 'center' });
    expect(document.activeElement).toBe(card);
    expect(card.classList.contains(CLAIM_FLASH_CLASS)).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(card.classList.contains(CLAIM_FLASH_CLASS)).toBe(false);
  });

  it('same statement: no tier change, no reopen, just scroll and focus', () => {
    const setTier = vi.fn();
    vi.mocked(setTurnCollapsed).mockClear();
    const card = document.createElement('div');
    card.id = 'sh-claim-AN-2';
    card.tabIndex = -1;
    document.body.appendChild(card);
    goToClaim({ nodeId: 'AN-2', entryId: 'e2', fromEntryId: 'e2', debateId: 'd1', setEntryDisplayTier: setTier as never });
    vi.advanceTimersByTime(1);
    expect(setTier).not.toHaveBeenCalled();
    expect(setTurnCollapsed).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(card);
  });

  it('falls back to the statement, with a WARN, when no claim card renders', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const stmt = document.createElement('div');
    stmt.id = 'debate-entry-e1';
    document.body.appendChild(stmt);
    goToClaim({ nodeId: 'AN-99', entryId: 'e1', fromEntryId: 'e2', debateId: null, setEntryDisplayTier: vi.fn() as never });
    vi.advanceTimersByTime(100);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WARN fallback'));
    expect(scrollWithin).toHaveBeenCalledWith(stmt, { block: 'center' });
  });
});
