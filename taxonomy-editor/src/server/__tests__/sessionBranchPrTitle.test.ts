// @vitest-environment node
//
// t/910 (t/677 item 4): the default PR title must not carry the principal. PR titles are public in the
// data repo, and the principal is an email for Google and Entra sign-ins.

import { describe, it, expect, vi } from 'vitest';
import { SessionBranchManager, DEFAULT_PR_TITLE } from '../storage/sessionBranchManager.js';

function managerWithSession(userId: string) {
  const createOrUpdatePR = vi.fn(async () => ({ number: 7, url: 'https://example.invalid/pull/7' }));
  const manager = new SessionBranchManager({ createOrUpdatePR } as never);
  // Seed an active session directly: ensureBranch would call GitHub.
  (manager as unknown as { sessions: Map<string, unknown> }).sessions.set(userId, {
    branchName: 'api-session/x', userId, createdAt: 0, lastCommitAt: 0, lastCommitSha: '', prNumber: null, prUrl: null,
  });
  return { manager, createOrUpdatePR };
}

describe('SessionBranchManager.createPR default title (t/910)', () => {
  it('uses the fixed title, with no @ and no part of the email principal', async () => {
    const { manager, createOrUpdatePR } = managerWithSession('someone@example.com');
    await manager.createPR('someone@example.com');
    const title = createOrUpdatePR.mock.calls[0][1] as string;
    expect(title).toBe(DEFAULT_PR_TITLE);
    expect(title).not.toContain('@');
    expect(title).not.toContain('someone');
    expect(title).not.toContain('example');
  });

  it('a caller-supplied title is still used as given', async () => {
    const { manager, createOrUpdatePR } = managerWithSession('someone@example.com');
    await manager.createPR('someone@example.com', 'Custom title');
    expect(createOrUpdatePR.mock.calls[0][1]).toBe('Custom title');
  });
});
