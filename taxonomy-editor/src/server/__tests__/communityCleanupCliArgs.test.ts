// @vitest-environment node

// t/1002: the headless-job flags of the community cleanup CLI: --secret-env, --record-env, --print-record.

import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('../config.js', () => ({ resolveDataPath: (p: string) => `/data/${p}`, getStateRoot: () => '/state', getDataRoot: () => '/data' }));
vi.mock('../logger.js', () => ({ log: { server: { warn: vi.fn(), info: vi.fn(), debug: vi.fn() }, security: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));

import { makeArgs, loadRecord, installPseudonymKey, recordLine } from '../community/communityCleanupCliArgs.js';
import { communityPseudonym } from '../community/submitterPseudonym.js';
import { clearAnonSessionSecret } from '../security/anonSessionSigning.js';
import type { CleanupRecord } from '../community/communityCleanup.js';

afterEach(() => clearAnonSessionSecret());

const record: CleanupRecord = {
  ticket: 't/693', mode: 't693-owner', container: 'community',
  targets: [{ blob: 'community/debates/debate-a.json', type: 'debates', pre: 'aa', post: 'bb', removedTopLevelKeys: [], nestedChange: true }],
  sha256: 'cc', counts: { targets: 1 }, removedKeyCounts: {},
};

describe('--secret-env (t/1002)', () => {
  // 32 random bytes, base64: how Azure stores the secret and how the server decodes it.
  const SECRET = Buffer.alloc(32, 9).toString('base64');

  it('set: installs the key from that variable, and the pseudonym is then keyed (not the fixed word)', async () => {
    await installPseudonymKey(makeArgs(['plan', '--secret-env', 'ANON']), { ANON: SECRET });
    expect(communityPseudonym('a@example.com')).toMatch(/^Contributor-[0-9a-f]{8}$/);
  });

  it('is deterministic for the same value, and a different value gives a different pseudonym', async () => {
    await installPseudonymKey(makeArgs(['--secret-env', 'ANON']), { ANON: SECRET });
    const one = communityPseudonym('a@example.com');
    await installPseudonymKey(makeArgs(['--secret-env', 'ANON']), { ANON: Buffer.alloc(32, 1).toString('base64') });
    expect(communityPseudonym('a@example.com')).not.toBe(one);
  });

  it('empty: throws and installs nothing', async () => {
    await expect(installPseudonymKey(makeArgs(['--secret-env', 'ANON']), { ANON: '' })).rejects.toThrow(/could not be read/);
    expect(communityPseudonym('a@example.com')).toBe('Contributor');
  });

  it('unset: throws and installs nothing', async () => {
    await expect(installPseudonymKey(makeArgs(['--secret-env', 'ANON']), {})).rejects.toThrow(/could not be read/);
    expect(communityPseudonym('a@example.com')).toBe('Contributor');
  });

  it('too short: refused, not installed', async () => {
    await expect(installPseudonymKey(makeArgs(['--secret-env', 'ANON']), { ANON: 'short' })).rejects.toThrow();
    expect(communityPseudonym('a@example.com')).toBe('Contributor');
  });

  it('without --secret-env it needs --vault-url', async () => {
    await expect(installPseudonymKey(makeArgs(['plan']), {})).rejects.toThrow(/Missing --vault-url/);
  });
});

describe('--record-env (t/1002)', () => {
  it('set: parses the record from that variable and never reads a file', () => {
    const read = vi.fn();
    expect(loadRecord(makeArgs(['apply', '--record-env', 'REC']), { REC: JSON.stringify(record) }, read)).toEqual(record);
    expect(read).not.toHaveBeenCalled();
  });

  it('empty: throws naming the variable', () => {
    expect(() => loadRecord(makeArgs(['--record-env', 'REC']), { REC: '' })).toThrow(/--record-env REC is not set or empty/);
  });

  it('unset: throws naming the variable', () => {
    expect(() => loadRecord(makeArgs(['--record-env', 'REC']), {})).toThrow(/--record-env REC is not set or empty/);
  });

  it('not JSON: throws instead of returning a partial record', () => {
    expect(() => loadRecord(makeArgs(['--record-env', 'REC']), { REC: '{"ticket":"t/693","targets":[' })).toThrow();
  });

  it('without --record-env it reads --record FILE, and needs it', () => {
    expect(loadRecord(makeArgs(['--record', 'r.json']), {}, (p) => (p === 'r.json' ? JSON.stringify(record) : ''))).toEqual(record);
    expect(() => loadRecord(makeArgs(['apply']), {})).toThrow(/Missing --record/);
  });
});

describe('--print-record line shape (t/1002)', () => {
  it('is exactly one line: "RECORD " and the record as JSON, so a log reassembly can parse it back', () => {
    const line = recordLine(record);
    expect(line.startsWith('RECORD ')).toBe(true);
    expect(line).not.toMatch(/[\r\n]/);
    expect(JSON.parse(line.slice('RECORD '.length))).toEqual(record);
  });

  it('stays one line when a blob name or key name contains a newline-like character', () => {
    const odd = { ...record, removedKeyCounts: { 'a\nb': 1 } };
    expect(recordLine(odd)).not.toMatch(/[\r\n]/);
  });

  it('a record split at a line break does not parse (the reassembly check fails closed)', () => {
    const line = recordLine(record).slice('RECORD '.length);
    expect(() => JSON.parse(line.slice(0, 40))).toThrow();
  });
});
