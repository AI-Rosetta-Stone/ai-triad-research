// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { describe, it, expect, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, Fragment, type ReactElement } from 'react';
import {
  debatePhaseToStatusToken,
  debateSafeTitle,
  debateSecondaryLine,
  filterDebateRows,
  formatDebateDate,
  debateDateParts,
  renderDebateDate,
  renderDebateBadges,
  buildDebateLibraryConfig,
  renderDebateCamps,
  debatePayloadCarriesCamps,
  DEBATE_COLUMNS,
} from './debateLibraryConfig';
import { registerRun } from '../../navigation/runningSignal';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { TopicProvider } from '../../topic/TopicProvider';
import type { SessionRowData } from './debateSessionTypes';
import type { CommunityDebate } from '../../hooks/useCommunityStore';

describe('debatePhaseToStatusToken', () => {
  it('collapses the three pre-debate phases to setup', () => {
    expect(debatePhaseToStatusToken('setup')).toBe('setup');
    expect(debatePhaseToStatusToken('clarification')).toBe('setup');
    expect(debatePhaseToStatusToken('edit-claims')).toBe('setup');
  });

  it('maps opening/debate/closed/cancelled to their own tokens (t/3705#3, #4)', () => {
    expect(debatePhaseToStatusToken('opening')).toBe('opening');
    expect(debatePhaseToStatusToken('debate')).toBe('active');
    expect(debatePhaseToStatusToken('closed')).toBe('closed');
    expect(debatePhaseToStatusToken('cancelled')).toBe('cancelled');
  });

  it('returns null for missing/unmapped phases rather than throwing', () => {
    expect(debatePhaseToStatusToken(undefined)).toBeNull();
    expect(debatePhaseToStatusToken('some-future-phase')).toBeNull();
  });
});

describe('debateSafeTitle', () => {
  it('passes through a plain string title', () => {
    expect(debateSafeTitle({ title: 'Should AI be regulated?' } as SessionRowData)).toBe('Should AI be regulated?');
  });

  it('falls back to final/original when title is corrupted to an object (t/2334)', () => {
    expect(debateSafeTitle({ title: { final: 'Final title' } } as unknown as SessionRowData)).toBe('Final title');
    expect(debateSafeTitle({ title: { original: 'Original title' } } as unknown as SessionRowData)).toBe('Original title');
    expect(debateSafeTitle({ title: {} } as unknown as SessionRowData)).toBe('Untitled');
  });
});

describe('filterDebateRows', () => {
  const myRows: SessionRowData[] = [
    { id: '1', title: 'AI regulation debate', created_at: '', updated_at: '', phase: 'closed', topic_text: 'regulation' },
    { id: '2', title: 'Open source models', created_at: '', updated_at: '', phase: 'closed' },
  ];

  it('filters My rows by title and topic_text, case-insensitively', () => {
    expect(filterDebateRows(myRows, 'REGULATION', 'my')).toHaveLength(1);
    expect(filterDebateRows(myRows, 'open source', 'my')).toHaveLength(1);
    expect(filterDebateRows(myRows, 'nonexistent', 'my')).toHaveLength(0);
  });

  it('returns all rows for an empty query', () => {
    expect(filterDebateRows(myRows, '', 'my')).toHaveLength(2);
  });
});

describe('debateSecondaryLine', () => {
  it('returns null on the My tab for an ordinary (non-inquiry) row', () => {
    const row = { id: '1', title: 't', created_at: '', updated_at: '', phase: 'closed' } as SessionRowData;
    expect(debateSecondaryLine(row, 'my')).toBeNull();
  });

  it('returns "From Ask a Question" on the My tab for an inquiry row (t/4678/t/4683)', () => {
    const row = { id: '1', title: 't', created_at: '', updated_at: '', phase: 'closed', origin_mode: 'inquiry' } as SessionRowData;
    expect(debateSecondaryLine(row, 'my')).toBe('From Ask a Question');
  });

  it('has no second line on the Community tab, even with an author (t/2520: no "by <contributor>")', () => {
    const cd = {
      id: '1', title: 't', created_at: '', updated_at: '',
      community_metadata: { submitted_by_display: 'Jane Doe', submitted_at: '', approved_at: '', original_id: '' },
    } as CommunityDebate;
    expect(debateSecondaryLine(cd, 'community')).toBeNull();
  });

  it('returns null on Community when metadata is absent', () => {
    const cd = { id: '1', title: 't', created_at: '', updated_at: '' } as CommunityDebate;
    expect(debateSecondaryLine(cd, 'community')).toBeNull();
  });
});

describe('renderDebateBadges (t/1306)', () => {
  const html = (row: Partial<SessionRowData>) => {
    const node = renderDebateBadges({ id: '1', title: 't', created_at: '', updated_at: '', ...row } as SessionRowData);
    return node ? renderToStaticMarkup(node as ReactElement) : '';
  };

  it.each(['setup', 'clarification', 'edit-claims', 'opening', 'debate'])('a running debate (%s) shows In progress', (phase) => {
    expect(html({ phase })).toContain('In progress');
  });

  it('a closed debate shows nothing', () => {
    expect(html({ phase: 'closed' })).toBe('');
  });

  it('a cancelled debate shows a Cancelled badge, as text', () => {
    const markup = html({ phase: 'cancelled' });
    expect(markup).toContain('Cancelled');
    expect(markup).toContain('debate-lib-status--cancelled');
  });

  it('includes the "Question" pill for an inquiry row, before the run badge (t/4683)', () => {
    const markup = html({ phase: 'debate', origin_mode: 'inquiry' });
    expect(markup.indexOf('debate-lib-question-badge')).toBeGreaterThanOrEqual(0);
    expect(markup.indexOf('debate-lib-question-badge')).toBeLessThan(markup.indexOf('In progress'));
  });

  it('a closed Question row shows only the pill', () => {
    const markup = html({ phase: 'closed', origin_mode: 'inquiry' });
    expect(markup).toContain('Question');
    expect(markup).not.toContain('debate-lib-status');
  });

  it('an unmapped phase shows nothing for an ordinary row', () => {
    expect(html({ phase: 'some-future-phase' })).toBe('');
  });
});

describe('the Debate list titleBadge (t/1306)', () => {
  const cfg = () => buildDebateLibraryConfig({ editModeActive: false, onEditModeEnter: vi.fn(), onEditModeExit: vi.fn(), editModeActions: [], selectedIds: new Set(), onToggleSelect: vi.fn(), rowActions: () => [], onRename: vi.fn(), renamingId: null, setRenamingId: vi.fn(), onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare: vi.fn(), onCopy: vi.fn(), showCopy: () => false, onBrief: vi.fn(), briefWebOnly: false });
  const running = { id: '1', title: 't', created_at: '', updated_at: '', phase: 'debate' } as SessionRowData;

  it('shows the run badge in My and none in Community', () => {
    expect(cfg().titleBadge!(running, 'my')).not.toBeNull();
    expect(cfg().titleBadge!(running as never, 'community')).toBeNull();
  });
});

describe('the Debate list CAMP column (t/1306 slice 2e)', () => {
  const row = (camps?: ('acc' | 'saf' | 'skp')[]) => ({ id: '1', title: 't', created_at: '', updated_at: '', phase: 'closed', camps }) as SessionRowData;
  // t/3350: the camp chips read the topic.
  const html = (r: SessionRowData) => { const n = renderDebateCamps(r); return n ? renderToStaticMarkup(createElement(TopicProvider, { topic: BUILTIN_AI_CONTEXT }, n as ReactElement)) : ''; };

  it('draws one tag per camp that spoke, in the fixed order acc, saf, skp, with the full name as text', () => {
    const markup = html(row(['acc', 'saf', 'skp']));
    expect(markup.indexOf('Accelerationist')).toBeLessThan(markup.indexOf('Safetyist'));
    expect(markup.indexOf('Safetyist')).toBeLessThan(markup.indexOf('Skeptic'));
    expect(html(row(['saf', 'skp']))).not.toContain('Accelerationist');
  });

  it('t/1394: each tag is a button that opens the About this perspective card (the CAMP column opts in)', () => {
    const markup = html(row(['acc', 'skp']));
    expect(markup.match(/aria-haspopup="dialog"/g)).toHaveLength(2);
    expect(markup.match(/about this perspective/g)).toHaveLength(2);
    expect(markup).not.toContain('<span class="oped-camptag ');
  });

  it('draws nothing for a row without camps or with an empty list (no guess, no dash)', () => {
    expect(html(row(undefined))).toBe('');
    expect(html(row([]))).toBe('');
  });

  it('is a column labelled Camp that ships only once the payload carries camps', () => {
    const col = DEBATE_COLUMNS.find(c => c.key === 'camp')!;
    expect(col.header).toBe('Camp');
    expect(debatePayloadCarriesCamps([row(undefined), row(undefined)])).toBe(false);
    expect(debatePayloadCarriesCamps([row(undefined), row([])])).toBe(true); // [] means no camp spoke: known, not absent
    expect(col.visibleWhen!([row(undefined)], 'my')).toBe(false);
    expect(col.visibleWhen!([row(['acc'])], 'my')).toBe(true);
  });

  it('comes first among the data columns', () => {
    expect(DEBATE_COLUMNS.map(c => c.key)).toEqual(['camp', 'turns', 'model', 'date']);
  });
});

describe('formatDebateDate', () => {
  it('formats as month/day/hour/minute', () => {
    const formatted = formatDebateDate('2026-08-16T10:48:00Z');
    // Locale-dependent exact string; assert shape rather than an exact literal.
    expect(formatted).toMatch(/[A-Za-z]{3}\s+\d{1,2}/);
  });
});

describe('DEBATE_COLUMNS', () => {
  it('declares the remaining data columns as sortable; Status is no longer a column (t/1306)', () => {
    const sortableKeys = DEBATE_COLUMNS.filter(c => c.sortable).map(c => c.key);
    expect(sortableKeys.sort()).toEqual(['date', 'model', 'turns']);
    expect(DEBATE_COLUMNS.map(c => c.key)).not.toContain('status');
  });

  it('centres Turns, and only Turns, in a rem column (t/3754)', () => {
    expect(DEBATE_COLUMNS.filter(c => c.align).map(c => [c.key, c.align, c.width])).toEqual([['turns', 'center', '4.5rem']]);
  });

  it('sorts Turns numerically via its comparator, not lexicographically', () => {
    const turnsCol = DEBATE_COLUMNS.find(c => c.key === 'turns')!;
    const a = { turn_count: 9 } as SessionRowData;
    const b = { turn_count: 10 } as SessionRowData;
    // Lexicographic '10' < '9' would give the wrong sign; numeric compare must return < 0.
    expect(turnsCol.compare!(a, b, 'my')).toBeLessThan(0);
  });
});

describe('default order (t/1741)', () => {
  const deps = (hasCustomOrder?: boolean) => ({ editModeActive: false, onEditModeEnter: vi.fn(), onEditModeExit: vi.fn(), editModeActions: [], selectedIds: new Set<string>(), onToggleSelect: vi.fn(), rowActions: () => [], onRename: vi.fn(), renamingId: null, setRenamingId: vi.fn(), onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare: vi.fn(), onCopy: vi.fn(), showCopy: () => false, onBrief: vi.fn(), briefWebOnly: false, hasCustomOrder });
  it('lists debates newest first by the date column until a column sort is set', () => {
    const cfg = buildDebateLibraryConfig(deps());
    expect(cfg.defaultSortKey?.('my')).toBe('date');
    expect(cfg.defaultSortKey?.('community')).toBe('date');
    expect(cfg.columns.find((c) => c.key === 'date')?.compare).toBeTypeOf('function');
  });
  it('a saved My order stands over newest first, but Community is still newest first', () => {
    const cfg = buildDebateLibraryConfig(deps(true));
    expect(cfg.defaultSortKey?.('my')).toBeUndefined();
    expect(cfg.defaultSortKey?.('community')).toBe('date');
  });
});

describe('the Debates row action submits to the community (t/1745)', () => {
  it('opts into Submit to Community and names the thing a debate, and passes onShare through untouched', () => {
    const onShare = vi.fn();
    const cfg = buildDebateLibraryConfig({ editModeActive: false, onEditModeEnter: vi.fn(), onEditModeExit: vi.fn(), editModeActions: [], selectedIds: new Set<string>(), onToggleSelect: vi.fn(), rowActions: () => [], onRename: vi.fn(), renamingId: null, setRenamingId: vi.fn(), onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare, onCopy: vi.fn(), showCopy: () => false, onBrief: vi.fn(), briefWebOnly: false });
    expect(cfg.submitToCommunity).toBe(true);
    expect(cfg.submitNoun).toBe('debate');
    expect(cfg.onShare).toBe(onShare);
  });
});

describe('the Debate list search says it takes an id (t/2053, Design p/25#1100)', () => {
  const cfg = buildDebateLibraryConfig({ editModeActive: false, onEditModeEnter: vi.fn(), onEditModeExit: vi.fn(), editModeActions: [], selectedIds: new Set(), onToggleSelect: vi.fn(), rowActions: () => [], onRename: vi.fn(), renamingId: null, setRenamingId: vi.fn(), onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare: vi.fn(), onCopy: vi.fn(), showCopy: () => false, onBrief: vi.fn(), briefWebOnly: false });
  it('both lists use one placeholder', () => {
    expect(cfg.searchPlaceholderMy).toBe('Search or paste a debate ID');
    expect(cfg.searchPlaceholderCommunity).toBe('Search or paste a debate ID');
  });
  it('the empty My list still completes "No debates yet." (the label no longer comes from the placeholder)', () => {
    expect(cfg.myEmptyLabel).toBe('debates');
  });
});

describe('canSubmitToCommunity (t/2467)', () => {
  const cfg = buildDebateLibraryConfig({ editModeActive: false, onEditModeEnter: vi.fn(), onEditModeExit: vi.fn(), editModeActions: [], selectedIds: new Set(), onToggleSelect: vi.fn(), rowActions: () => [], onRename: vi.fn(), renamingId: null, setRenamingId: vi.fn(), onExportMy: vi.fn(), onExportCommunity: vi.fn(), onShare: vi.fn(), onCopy: vi.fn(), showCopy: () => false, onBrief: vi.fn(), briefWebOnly: false });
  const row = (extra: Partial<SessionRowData>): SessionRowData => ({ id: 'd', title: 'T', created_at: '', updated_at: '', phase: 'done', ...extra });
  it('your own debate can be submitted; a copy of a community debate, or a community row, cannot', () => {
    expect(cfg.canSubmitToCommunity?.(row({}) as never)).toBe(true);
    expect(cfg.canSubmitToCommunity?.(row({ copied_from_community: 'c1' }) as never)).toBe(false);
    expect(cfg.canSubmitToCommunity?.(row({ community: true }) as never)).toBe(false);
  });
});

// t/2455 (Design t/2455#2): the Date cell is two lines (date over time), one line on phone.
describe('debateDateParts and renderDebateDate (t/2455)', () => {
  const NOW = new Date('2026-12-17T12:00:00Z');
  it('the year is added to the date only when it is not the current year; the time has no leading zero', () => {
    const cur = debateDateParts('2026-12-10T19:53:00', NOW);
    expect(cur.day).toMatch(/^[A-Za-z]{3}\s+\d{1,2}$/);
    expect(cur.day).not.toContain('2026');
    expect(cur.time).toMatch(/^\d{1,2}:53/);
    expect(cur.time.startsWith('0')).toBe(false);
    const old = debateDateParts('2025-12-10T19:53:00', NOW);
    expect(old.day).toContain('2025');
    expect(old.full).toContain('2025');
  });

  it('the cell is the date over the time (two spans), titled with the full local date and time; a missing date is the dash', () => {
    const box = document.createElement('div');
    box.innerHTML = renderToStaticMarkup(createElement(Fragment, null, renderDebateDate('2026-12-10T19:53:00')));
    const cell = box.querySelector('.debate-lib-date')!;
    expect(cell.querySelector('.debate-lib-date-day')?.textContent).toBeTruthy();
    expect(cell.querySelector('.debate-lib-date-time')?.textContent).toMatch(/\d{1,2}:53/);
    expect(cell.getAttribute('title')).toMatch(/2026/);
    const empty = document.createElement('div');
    empty.innerHTML = renderToStaticMarkup(createElement(Fragment, null, renderDebateDate(undefined)));
    expect(empty.querySelector('.lib-empty-value')).not.toBeNull();
  });

  it('the Date column is a rem width, and the phone rule puts the two lines on one line with a dot (CSS pinned: jsdom has no layout)', () => {
    expect(DEBATE_COLUMNS.find((c) => c.key === 'date')!.width).toBe('7rem');
    const css = readFileSync(resolve(__dirname, 'debateLibraryConfig.css'), 'utf-8');
    expect(css).toMatch(/\.debate-lib-date\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column/);
    expect(css).toMatch(/@media \(max-width: 767px\)\s*\{[\s\S]*\.debate-lib-date\s*\{\s*display:\s*inline;[\s\S]*\.debate-lib-date-time::before\s*\{\s*content:\s*' · '/);
  });
});

describe('a draft test’s row (t/4021)', () => {
  const draft = { total: 5, agenda: 5, read: 5, started: true, clear: true, problems: 4, decided: 4, untested: 0 };
  const row = (phase: string, extra: object = {}) => ({ id: 'draft-1', title: 't', created_at: '', updated_at: '', phase, turn_count: 12, draft: { ...draft, ...extra } }) as SessionRowData;
  const shown = (node: import('react').ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node)).replace(/<[^>]+>/g, '');
  const turns = (r: SessionRowData) => DEBATE_COLUMNS.find(c => c.key === 'turns')!.render!(r);

  it('a finished test is not "In progress", whatever its phase, and shows what is decided in place of turns', () => {
    expect(shown(renderDebateBadges(row('setup')))).toBe('All decided');
    expect(shown(turns(row('setup')))).toBe('4 of 4 decided');
  });

  it('a stopped test says how far it got', () => {
    expect(shown(renderDebateBadges(row('setup', { read: 3 })))).toBe('Stopped');
    expect(shown(turns(row('setup', { read: 3 })))).toBe('3 of 5 passages read');
  });

  it('before anything is read the Turns cell shows the usual dash', () => {
    expect(shown(turns(row('setup', { read: 0, started: false })))).toBe('—');
  });

  it('takes the live, finished and neutral looks', () => {
    const look = (extra: object) => renderToStaticMarkup(createElement(Fragment, null, renderDebateBadges(row('setup', extra))));
    expect(look({})).toContain('debate-lib-status--closed');
    expect(look({ decided: 1 })).toContain('debate-lib-status--neutral');
    const finish = registerRun('debate', 'draft-1', 't');
    try {
      expect(look({})).toContain('debate-lib-status--active');
    } finally {
      finish('done');
    }
  });

  it('a cancelled draft test says Cancelled', () => {
    expect(shown(renderDebateBadges(row('cancelled')))).toBe('Cancelled');
  });

  it('while a run is live it says Reading and which passage', () => {
    const finish = registerRun('debate', 'draft-1', 't');
    try {
      expect(shown(renderDebateBadges(row('setup', { read: 2 })))).toBe('Reading');
      expect(shown(turns(row('setup', { read: 2 })))).toBe('Passage 3 of 5');
    } finally {
      finish('done');
    }
  });
});
