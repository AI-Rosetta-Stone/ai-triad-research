// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { describe, it, expect, vi } from 'vitest';
import {
  activePovOf, isMobileBreakpoint, showPovHeaderFor, tabForFocusedNode, resolveColorScheme, themeColorOf, plural, updateSummary,
  updateTooltip, pullSucceeded, pullResultTitle, fileStatusBadge, downloadTitle, loadingPercent, errorPayload, THEME_COLORS,
  type DataUpdateInfo,
} from './appHelpers';

const info = (over: Partial<DataUpdateInfo> = {}): DataUpdateInfo => ({ available: true, behindCount: 3, aheadCount: 0, diverged: false, ...over });

describe('appHelpers (t/1581)', () => {
  it('activePovOf: the camp tabs of the topic are themselves, anything else is undefined (t/2727)', () => {
    expect(activePovOf('accelerationist', BUILTIN_AI_CONTEXT)).toBe('accelerationist');
    expect(activePovOf('safetyist', BUILTIN_AI_CONTEXT)).toBe('safetyist');
    expect(activePovOf('skeptic', BUILTIN_AI_CONTEXT)).toBe('skeptic');
    expect(activePovOf('debate', BUILTIN_AI_CONTEXT)).toBeUndefined();
    expect(activePovOf('situations', BUILTIN_AI_CONTEXT)).toBeUndefined();
    expect(activePovOf('grower', BUILTIN_AI_CONTEXT)).toBeUndefined();
  });

  it('isMobileBreakpoint: phone, phone-lg and tablet only', () => {
    for (const b of ['phone', 'phone-lg', 'tablet']) expect(isMobileBreakpoint(b)).toBe(true);
    for (const b of ['desktop', 'laptop', 'wide', '']) expect(isMobileBreakpoint(b)).toBe(false);
  });

  it('showPovHeaderFor: only on a perspective tab with no toolbar panel open', () => {
    expect(showPovHeaderFor('accelerationist', null)).toBe(true);
    expect(showPovHeaderFor('accelerationist', 'settings')).toBe(false);
    for (const t of ['rosetta-stone', 'situations', 'conflicts', 'cruxes', 'debate', 'chat', 'opeds', 'summaries', 'validation', 'organizations', 'inquiry']) {
      expect(showPovHeaderFor(t, null)).toBe(false);
    }
    expect(showPovHeaderFor('some-new-tab', null)).toBe(true);
  });

  it('tabForFocusedNode: a camp id opens its camp, conflict- and pol- open their tabs, an unknown prefix is null', () => {
    expect(tabForFocusedNode('acc-beliefs-001', BUILTIN_AI_CONTEXT)).toBe('accelerationist');
    expect(tabForFocusedNode('saf-goals-002', BUILTIN_AI_CONTEXT)).toBe('safetyist');
    expect(tabForFocusedNode('skp-values-003', BUILTIN_AI_CONTEXT)).toBe('skeptic');
    expect(tabForFocusedNode('conflict-12', BUILTIN_AI_CONTEXT)).toBe('conflicts');
    expect(tabForFocusedNode('pol-007', BUILTIN_AI_CONTEXT)).toBe('situations');
    expect(tabForFocusedNode('zzz-1', BUILTIN_AI_CONTEXT)).toBeNull();
    expect(tabForFocusedNode('', BUILTIN_AI_CONTEXT)).toBeNull();
  });

  it('resolveColorScheme: system asks the OS (lazily), anything else is itself', () => {
    const asks = vi.fn(() => true);
    expect(resolveColorScheme('dark', asks)).toBe('dark');
    expect(resolveColorScheme('harvard', asks)).toBe('harvard');
    expect(asks).not.toHaveBeenCalled();
    expect(resolveColorScheme('system', () => true)).toBe('dark');
    expect(resolveColorScheme('system', () => false)).toBe('light');
  });

  it('themeColorOf: the four themes have their colour, an unknown one is white', () => {
    for (const [k, v] of Object.entries(THEME_COLORS)) expect(themeColorOf(k)).toBe(v);
    expect(themeColorOf('light')).toBe('#ffffff');
    expect(themeColorOf('dark')).toBe('#111827');
    expect(themeColorOf('nope')).toBe('#ffffff');
  });

  it('plural: empty for exactly one, s otherwise (zero included)', () => {
    expect(plural(1)).toBe('');
    expect(plural(0)).toBe('s');
    expect(plural(2)).toBe('s');
  });

  it('updateSummary: diverged and plain wordings, with singular/plural', () => {
    expect(updateSummary(info({ behindCount: 1 }))).toBe('1 data update available');
    expect(updateSummary(info({ behindCount: 3 }))).toBe('3 data updates available');
    expect(updateSummary(info({ diverged: true, aheadCount: 2, behindCount: 5 }))).toBe('Data repo diverged — 2 ahead, 5 behind');
  });

  it('updateTooltip: counts first, then the 8-char local and remote commits when present', () => {
    expect(updateTooltip(info({ behindCount: 1 }))).toBe('1 new commit on the remote repository.');
    expect(updateTooltip(info({ behindCount: 2, currentCommit: 'abcdef0123456789', remoteCommit: '0123456789abcdef' })))
      .toBe('2 new commits on the remote repository.\nLocal:  abcdef01\nRemote: 01234567');
    expect(updateTooltip(info({ diverged: true, aheadCount: 1, behindCount: 1 })))
      .toBe('Data repo has diverged: 1 commit ahead, 1 commit behind.');
    expect(updateTooltip(info({ diverged: true, aheadCount: 2, behindCount: 4, remoteCommit: 'ffffffffffff' })))
      .toBe('Data repo has diverged: 2 commits ahead, 4 commits behind.\nRemote: ffffffff');
  });

  it('pullSucceeded / pullResultTitle: success only for the "Updated successfully" line', () => {
    expect(pullSucceeded('Updated successfully. Reloading...')).toBe(true);
    expect(pullSucceeded('Update failed: x')).toBe(false);
    expect(pullSucceeded('Error: x')).toBe(false);
    expect(pullResultTitle('Updated successfully. Reloading...')).toContain('The taxonomy is being reloaded');
    const bad = pullResultTitle('Update failed: timeout');
    expect(bad).toContain('The update failed.');
    expect(bad.endsWith('Full error: Update failed: timeout')).toBe(true);
    // t/3595: a refusal is its own explanation; no network guess around it.
    const refused = 'Update failed: Nothing in your data folder was changed. edges.json clashes.';
    expect(pullResultTitle(refused)).toBe(refused);
    // t/3607: so is a refusal from the git check.
    const gitRefused = 'Update failed: [Goal] check [Problem] The update was not applied: git merge-tree failed (exit 129).';
    expect(pullResultTitle(gitRefused)).toBe(gitRefused);
  });

  it('fileStatusBadge: M/A/D map to MOD/ADD/DEL, anything else shows itself', () => {
    expect(fileStatusBadge('M')).toBe('MOD');
    expect(fileStatusBadge('A')).toBe('ADD');
    expect(fileStatusBadge('D')).toBe('DEL');
    expect(fileStatusBadge('R')).toBe('R');
  });

  it('downloadTitle: one wording while pulling, another otherwise', () => {
    expect(downloadTitle(true)).toContain('Downloading updates from GitHub');
    expect(downloadTitle(false)).toContain('Download the latest taxonomy data');
  });

  it('loadingPercent: whole percent, 0 when nothing is expected', () => {
    expect(loadingPercent(0, 0)).toBe(0);
    expect(loadingPercent(1, 3)).toBe(33);
    expect(loadingPercent(2, 3)).toBe(67);
    expect(loadingPercent(3, 3)).toBe(100);
    expect(loadingPercent(5, 0)).toBe(0);
  });

  it('errorPayload: name (Error when missing), message from String(err), stack', () => {
    const e = new TypeError('boom');
    expect(errorPayload(e)).toEqual({ name: 'TypeError', message: 'TypeError: boom', stack: e.stack });
    expect(errorPayload({ message: 'x' })).toEqual({ name: 'Error', message: '[object Object]', stack: undefined });
  });
});
