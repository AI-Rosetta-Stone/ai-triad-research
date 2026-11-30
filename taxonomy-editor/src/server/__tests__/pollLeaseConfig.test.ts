// @vitest-environment node
// t/509 (t/504): the poll-lease config server.ts passes to GitHubAPIBackend.
// t/856: the container comes from POLL_COORDINATION_CONTAINER; unset or blank means the backend default plus a WARN.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { warnSpy } = vi.hoisted(() => ({ warnSpy: vi.fn() }));
vi.mock('../logger.js', () => ({ log: { server: { info: vi.fn(), warn: warnSpy, error: vi.fn(), debug: vi.fn() } } }));

import { pollLeaseConfigFromEnv } from '../pollLeaseConfig.js';

const URL_ = 'https://acct.blob.core.windows.net';
beforeEach(() => warnSpy.mockClear());

describe('t/509: pollLeaseConfigFromEnv', () => {
  it('with a storage account URL and 3 replicas, gives the lease config', () => {
    expect(pollLeaseConfigFromEnv({ AZURE_STORAGE_ACCOUNT_URL: URL_, POLL_COORDINATION_CONTAINER: 'poll-coordination' }, 3))
      .toEqual({ accountUrl: URL_, maxReplicas: 3, container: 'poll-coordination' });
  });

  it('with no storage account URL (local and Electron), gives none and does not WARN', () => {
    expect(pollLeaseConfigFromEnv({}, 3)).toBeUndefined();
    expect(pollLeaseConfigFromEnv({ AZURE_STORAGE_ACCOUNT_URL: '   ' }, 3)).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('at one replica it still passes the config; the backend leaves the lease unarmed (maxReplicas <= 1)', () => {
    expect(pollLeaseConfigFromEnv({ AZURE_STORAGE_ACCOUNT_URL: URL_, POLL_COORDINATION_CONTAINER: 'c' }, 1))
      .toEqual({ accountUrl: URL_, maxReplicas: 1, container: 'c' });
  });
});

describe('t/856: POLL_COORDINATION_CONTAINER', () => {
  it('set: passes the trimmed name', () => {
    expect(pollLeaseConfigFromEnv({ AZURE_STORAGE_ACCOUNT_URL: URL_, POLL_COORDINATION_CONTAINER: '  staging-poll-coordination ' }, 2)?.container)
      .toBe('staging-poll-coordination');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('unset: no container key (backend default) and a boot WARN naming the variable', () => {
    const cfg = pollLeaseConfigFromEnv({ AZURE_STORAGE_ACCOUNT_URL: URL_ }, 3);
    expect(cfg).toEqual({ accountUrl: URL_, maxReplicas: 3 });
    expect(cfg).not.toHaveProperty('container');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][1])).toContain('POLL_COORDINATION_CONTAINER');
  });

  it('whitespace only: treated as unset', () => {
    expect(pollLeaseConfigFromEnv({ AZURE_STORAGE_ACCOUNT_URL: URL_, POLL_COORDINATION_CONTAINER: '   ' }, 3)).not.toHaveProperty('container');
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});
