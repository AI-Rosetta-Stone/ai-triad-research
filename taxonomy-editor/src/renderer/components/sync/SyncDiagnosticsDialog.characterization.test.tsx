// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3256: characterization of the connection and actions sections, written against the code before their refactor.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('./GitProgressBanner', () => ({ GitProgressBanner: () => null }));
const syncApi = {
  getSyncDiagnostics: vi.fn(), getSyncStatus: vi.fn(), createPullRequestTracked: vi.fn(), fetchOriginTracked: vi.fn(),
  resetMainTracked: vi.fn(), setGithubCredentials: vi.fn(), clearGithubCredentials: vi.fn(),
};
vi.mock('../../utils/syncApi', () => syncApi);

const { SyncDiagnosticsDialog } = await import('./SyncDiagnosticsDialog');

const file = (relative_path: string, git_status: string | null) => ({ relative_path, git_status, exists: true, size_bytes: 1, modified_iso: '', edit_counts: null });
const GIT = {
  mode: 'filesystem', git_sync_enabled: true, data_root: '/data', data_root_has_git: true, github_repo: 'o/r', github_credentials_valid: true,
  ahead_of_main: 2, behind_main: 0, active_taxonomy_dir: 'tax', files: [file('a.json', 'M'), file('b.json', null)], recent_commits: [],
};
const API = { ...GIT, mode: 'github-api', cache_hit_rate: 0.5, cache_file_count: 7, circuit_state: 'closed', rate_limit_remaining: 0 };

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(button(name)); }); };
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const show = async (diag: object) => {
  syncApi.getSyncDiagnostics.mockResolvedValue(diag);
  await act(async () => { render(<SyncDiagnosticsDialog open onClose={vi.fn()} />); });
};
const message = (kind: 'error' | 'success') => document.querySelector(`.sync-diag-action-${kind}`)?.textContent;
const failure = (text: string, err: Error) => ({
  type: 'system.error', component: 'sync-diagnostics-dialog', level: 'error', message: text, error: { name: err.name, message: String(err), stack: err.stack },
});

/** One line per element of a section: tag, class, the attributes that matter, and its own text. */
const outline = (title: string) => [...button(new RegExp(title)).parentElement!.querySelectorAll('.sync-diag-section-body *')].map((e) => {
  const attrs = ['title', 'style', 'disabled'].filter((a) => e.hasAttribute(a)).map((a) => `${a}=${e.getAttribute(a)}`);
  const text = [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('');
  return [e.tagName.toLowerCase(), e.className, ...attrs, text].filter(Boolean).join(' ; ');
}).join('\n');

beforeEach(() => { syncApi.getSyncStatus.mockResolvedValue({ pr_number: null }); });
afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('SyncDiagnosticsDialog', () => {
  it.each([
    ['git', GIT], ['git, nothing set up', { ...GIT, git_sync_enabled: false, data_root_has_git: false, github_repo: null, github_credentials_valid: false }],
    ['API', API], ['API, values missing', { ...API, github_credentials_valid: false, cache_hit_rate: null, cache_file_count: null, circuit_state: null, rate_limit_remaining: null }],
  ])('shows the connection and the actions: %s', async (_, diag) => {
    await show(diag);
    expect(outline('Connection Status')).toMatchSnapshot('connection');
    expect(outline('Actions')).toMatchSnapshot('actions');
  });

  it.each([
    ['ready', GIT, false, 'Create a pull request from your local changes'],
    ['nothing ahead', { ...GIT, ahead_of_main: 0 }, true, 'No local changes to submit'],
    ['no git', { ...GIT, data_root_has_git: false }, true, 'Create a pull request from your local changes'],
    ['no credentials, nothing ahead', { ...GIT, github_credentials_valid: false, ahead_of_main: 0 }, true, 'GitHub credentials required'],
  ])('Create Pull Request: %s', async (_, diag, disabled, title) => {
    await show(diag);
    expect([button('Create Pull Request').disabled, button('Create Pull Request').title]).toEqual([disabled, title]);
  });

  it('Clear removes the credentials and refreshes', async () => {
    await show(GIT);
    await click('Clear');
    expect(syncApi.clearGithubCredentials).toHaveBeenCalledOnce();
    expect(syncApi.getSyncDiagnostics).toHaveBeenCalledTimes(2);
  });

  it('Configure opens the credentials form; saving trims, reports and closes it', async () => {
    await show({ ...GIT, github_credentials_valid: false });
    await click('Configure');
    expect(screen.getByLabelText<HTMLInputElement>(/^Repository/).value).toBe('o/r');
    let finish!: (v: { configured: boolean }) => void;
    syncApi.setGithubCredentials.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    type(/^Repository/, ' a/b ');
    type(/^Personal/, ' tok ');
    await click('Save Credentials');
    expect(button('Saving...').disabled).toBe(true);
    expect(syncApi.setGithubCredentials).toHaveBeenCalledExactlyOnceWith('a/b', 'tok');
    await act(async () => finish({ configured: false }));
    expect(message('error')).toBe('Credentials were saved but could not be validated. Check your token.');
    const err = new Error('401');
    syncApi.setGithubCredentials.mockRejectedValueOnce(err);
    await click('Save Credentials');
    expect(message('error')).toBe('Set credentials failed: 401');
    expect(record).toHaveBeenCalledExactlyOnceWith(failure('Set GitHub credentials failed', err));
    expect(syncApi.getSyncDiagnostics).toHaveBeenCalledOnce();
    syncApi.setGithubCredentials.mockResolvedValueOnce({ configured: true });
    await click('Save Credentials');
    expect([message('success'), message('error')]).toEqual(['GitHub credentials configured.', undefined]);
    expect(screen.queryByLabelText(/^Repository/)).toBeNull();
    expect(syncApi.getSyncDiagnostics).toHaveBeenCalledTimes(2);
  });

  it('the credentials form closes from either Cancel, and starts empty without a repository', async () => {
    await show({ ...GIT, github_credentials_valid: false, github_repo: null });
    for (const which of [0, 1]) {
      await click('Configure');
      expect(screen.getByLabelText<HTMLInputElement>(/^Repository/).value).toBe('');
      fireEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[which]);
      expect(screen.queryByLabelText(/^Repository/)).toBeNull();
    }
  });

  it('fetches from origin: busy label, everything disabled, then the result', async () => {
    await show(GIT);
    let finish!: () => void;
    syncApi.fetchOriginTracked.mockReturnValueOnce(new Promise<void>((r) => { finish = r; }));
    await click('Fetch from Origin');
    expect(['Fetching...', 'Create Pull Request', 'Reset to origin/main'].map((n) => button(n).disabled)).toEqual([true, true, true]);
    await act(async () => finish());
    expect(message('success')).toBe('Fetch from origin completed.');
    const err = new Error('offline');
    syncApi.fetchOriginTracked.mockRejectedValueOnce(err);
    await click('Fetch from Origin');
    expect(message('error')).toBe('Fetch from origin failed: offline');
    expect(record).toHaveBeenCalledExactlyOnceWith(failure('Sync action "Fetch from origin" failed', err));
  });

  it.each([
    [GIT, 'Reset to origin/main', 'This will discard all local changes. Continue?'],
    [API, 'Reset session', 'This will delete your session branch. Continue?'],
  ])('reset asks first (case %#)', async (diag, label, question) => {
    await show(diag);
    await click(label);
    expect(document.querySelector('.sync-diag-confirm-text')?.textContent).toBe(question);
    await click('Cancel');
    expect(syncApi.resetMainTracked).not.toHaveBeenCalled();
    await click(label);
    let finish!: () => void;
    syncApi.resetMainTracked.mockReturnValueOnce(new Promise<void>((r) => { finish = r; }));
    await click('Confirm Reset');
    expect(button(label).disabled).toBe(true);
    // Asking again while it runs shows no question: the button is disabled.
    expect(document.querySelector('.sync-diag-confirm')).toBeNull();
    await act(async () => finish());
    expect(message('success')).toBe('Reset to origin/main completed.');
  });

  it('creates a pull request from the changed files', async () => {
    await show({ ...GIT, files: [...GIT.files, file('conflicts/c.json', 'M')] });
    await click('Create Pull Request');
    expect([...document.querySelectorAll('.pr-form-file-item code')].map((e) => e.textContent)).toEqual(['a.json']);
    type(/^Title/, 'T');
    type(/^Description/, 'B');
    const err = new Error('422');
    syncApi.createPullRequestTracked.mockRejectedValueOnce(err);
    await click('Submit Pull Request');
    expect(message('error')).toBe('Create Pull Request failed: 422');
    expect(record).toHaveBeenCalledExactlyOnceWith(failure('Create pull request failed', err));
    let finish!: (v: object) => void;
    syncApi.createPullRequestTracked.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    await click('Submit Pull Request');
    expect(button('Creating...').disabled).toBe(true);
    await act(async () => finish({ number: 5, created: true, url: 'u' }));
    expect(syncApi.createPullRequestTracked).toHaveBeenLastCalledWith({ title: 'T', body: 'B' });
    expect(message('success')).toBe('PR #5 created: u');
    expect(document.querySelector('.pr-form')).toBeNull();
    await click('Create Pull Request');
    syncApi.createPullRequestTracked.mockResolvedValueOnce({ number: 5, created: false, url: 'u' });
    await click('Submit Pull Request');
    expect(message('success')).toBe('PR #5 updated: u');
    await click('Create Pull Request');
    await click('Cancel');
    expect(document.querySelector('.pr-form')).toBeNull();
  });
});
