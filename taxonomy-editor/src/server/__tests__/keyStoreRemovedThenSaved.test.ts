// @vitest-environment node

/**
 * t/3881 — a removed key's vault name stays reserved (soft delete), so saving a new
 * key answered 500. The store recovers the name and writes over it, and never leaves
 * the removed key current if that write fails.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const mockGetSecret = vi.fn();
const mockSetSecret = vi.fn();
const mockBeginDeleteSecret = vi.fn();
const mockBeginRecover = vi.fn();

vi.mock('@azure/keyvault-secrets', () => {
  class MockSecretClient {
    getSecret(...args: unknown[]) { return mockGetSecret(...args); }
    setSecret(...args: unknown[]) { return mockSetSecret(...args); }
    beginDeleteSecret(...args: unknown[]) { return mockBeginDeleteSecret(...args); }
    beginRecoverDeletedSecret(...args: unknown[]) { return mockBeginRecover(...args); }
  }
  return { SecretClient: MockSecretClient };
});

vi.mock('@azure/identity', () => ({
  DefaultAzureCredential: class {},
  ManagedIdentityCredential: class {},
}));

vi.mock('../../../../lib/flight-recorder/index.js', () => ({
  getGlobalRecorder: () => ({ record: vi.fn() }),
}));

const USER = 'test-user@example.com';
const BACKEND = 'gemini' as const;

const vaultError = (statusCode: number) => Object.assign(new Error(`vault ${statusCode}`), { statusCode });
const recovery = () => ({ pollUntilDone: () => Promise.resolve() });

describe('saving a key over a removed one (t/3881)', () => {
  let store: ReturnType<typeof import('../security/keyStore.js').getKeyStore>;

  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    for (const m of [mockGetSecret, mockSetSecret, mockBeginDeleteSecret, mockBeginRecover]) m.mockReset();
    process.env.AZURE_KEYVAULT_URL = 'https://test-vault.vault.azure.net';
    store = (await import('../security/keyStore.js')).getKeyStore(() => '/tmp');
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.AZURE_KEYVAULT_URL;
  });

  /** Run a set() to its end, firing the retry delays. */
  async function save(): Promise<unknown> {
    const outcome = store.set(BACKEND, USER, 'new-key').then(() => 'saved', (err: unknown) => err);
    await vi.runAllTimersAsync();
    return outcome;
  }

  it('recovers the reserved name, then writes the new key', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockResolvedValue({});
    mockBeginRecover.mockResolvedValue(recovery());

    expect(await save()).toBe('saved');
    expect(mockBeginRecover).toHaveBeenCalledTimes(1);
    expect(mockSetSecret).toHaveBeenLastCalledWith(expect.stringContaining('apikey-gemini-'), 'new-key');
    expect(mockBeginDeleteSecret).not.toHaveBeenCalled();
  });

  it('waits while the delete is still running', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockRejectedValueOnce(vaultError(409)).mockResolvedValue({});
    mockBeginRecover.mockRejectedValueOnce(vaultError(409)).mockResolvedValue(recovery());

    expect(await save()).toBe('saved');
    expect(mockBeginRecover).toHaveBeenCalledTimes(2);
    expect(mockBeginDeleteSecret).not.toHaveBeenCalled();
  });

  it('removes the recovered key again when the new one cannot be written', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockRejectedValue(vaultError(500));
    mockBeginRecover.mockResolvedValue(recovery());

    expect(String(await save())).toContain('Save the gemini API key');
    expect(mockBeginDeleteSecret).toHaveBeenCalledTimes(1);
  });

  it('gives up after its attempts', async () => {
    mockSetSecret.mockRejectedValue(vaultError(409));
    mockBeginRecover.mockRejectedValue(vaultError(409));
    mockBeginDeleteSecret.mockRejectedValue(vaultError(404));

    expect(String(await save())).toContain('could not be reused');
    expect(mockBeginRecover).toHaveBeenCalledTimes(6);
  });

  it.each([429, 500])('removes the secret when the recovery takes effect but its poll throws %i', async status => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409));
    mockBeginRecover.mockResolvedValue({ pollUntilDone: () => Promise.reject(vaultError(status)) });

    expect(String(await save())).toContain('could not be reused');
    expect(mockBeginDeleteSecret).toHaveBeenCalledTimes(1);
  });

  it('removes the secret when the answer to the recover call is lost', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409));
    mockBeginRecover.mockRejectedValue(new Error('socket hang up'));

    await save();
    expect(mockBeginDeleteSecret).toHaveBeenCalledTimes(1);
  });

  it.each([409, 404, 500])('tries the removal again after it answers %i', async status => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockRejectedValue(vaultError(500));
    mockBeginRecover.mockResolvedValue(recovery());
    mockBeginDeleteSecret.mockRejectedValueOnce(vaultError(status)).mockResolvedValue({});

    await save();
    expect(mockBeginDeleteSecret).toHaveBeenCalledTimes(2);
  });

  it('says so when the removal never succeeds', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockRejectedValue(vaultError(500));
    mockBeginRecover.mockResolvedValue(recovery());
    mockBeginDeleteSecret.mockRejectedValue(vaultError(409));

    expect(String(await save())).toContain('may be in use again');
    expect(mockBeginDeleteSecret).toHaveBeenCalledTimes(6);
  });

  it('stops waiting on a recovery that never finishes, and removes the secret', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409));
    mockBeginRecover.mockResolvedValue({ pollUntilDone: () => new Promise(() => {}) });

    expect(String(await save())).toContain('did not finish within');
    expect(mockBeginDeleteSecret).toHaveBeenCalledTimes(1);
  });

  it('writes the key when another writer recovered the name first (404)', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockResolvedValue({});
    mockBeginRecover.mockRejectedValue(vaultError(404));

    expect(await save()).toBe('saved');
    expect(mockBeginDeleteSecret).not.toHaveBeenCalled();
  });

  it('serves the new key after saving over a removed one, not a value cached meanwhile', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockResolvedValue({});
    let finishRecovery = () => {};
    mockBeginRecover.mockResolvedValue({ pollUntilDone: () => new Promise<void>(done => { finishRecovery = done; }) });
    mockGetSecret.mockResolvedValueOnce({ value: 'removed-key' }).mockResolvedValue({ value: 'new-key' });

    const outcome = store.set(BACKEND, USER, 'new-key');
    await vi.advanceTimersByTimeAsync(0);
    expect(await store.get(BACKEND, USER)).toBe('removed-key');
    finishRecovery();
    await outcome;
    expect(await store.get(BACKEND, USER)).toBe('new-key');
  });

  it('does not serve the old key from cache after removing it', async () => {
    mockSetSecret.mockRejectedValueOnce(vaultError(409)).mockRejectedValue(vaultError(500));
    mockBeginRecover.mockResolvedValue(recovery());
    mockBeginDeleteSecret.mockRejectedValueOnce(vaultError(409)).mockResolvedValue({});
    mockGetSecret.mockResolvedValueOnce({ value: 'removed-key' }).mockRejectedValue(vaultError(404));

    const outcome = store.set(BACKEND, USER, 'new-key').catch(() => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(await store.get(BACKEND, USER)).toBe('removed-key');
    await vi.runAllTimersAsync();
    await outcome;
    expect(await store.get(BACKEND, USER)).toBeNull();
  });

  it('does not recover on any other write failure', async () => {
    mockSetSecret.mockRejectedValue(vaultError(403));

    expect(String(await save())).toContain('vault 403');
    expect(mockBeginRecover).not.toHaveBeenCalled();
  });
});
