// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2163 D3 (Security, p/93#463): a topic's failure reaches an admin or operator as a CODE and a fixed sentence; raw text goes only to the log,
// scrubbed where it is built. The canary test puts a credentialed URL and a Windows path in a thrown error and checks they appear nowhere that
// is shown: not the block, not the JSON, not the log line.

import { describe, it, expect, vi } from 'vitest';
import { classifyReason, scrubReason, REASON_CODES, REASON_MESSAGES, SCRUBBED_MAX_CHARS, SCRUB_INPUT_MAX_CHARS } from '../reasonScrub.js';
import { createTopicReadiness } from '../topicReadiness.js';
import { log } from '../logger.js';
import type { SiteTopic } from '../../../../lib/topic/siteTopics.js';

const CANARY_URL = 'https://u:ghs_CANARY0123456789abcdef0123456789abcdef@host/o/r.git?x=ghs_CANARY';
const CANARY_PATH = 'C:\\Users\\x\\data\\ai-triad';

describe('the closed code list', () => {
  it('every code has a fixed sentence, and none of them holds a path, a URL or a token', () => {
    for (const code of REASON_CODES) {
      const m = REASON_MESSAGES[code];
      expect(m.length).toBeGreaterThan(10);
      expect(m).not.toMatch(/https?:|[\\/]|ghs_|token=|Bearer/);
    }
  });
  it('an error that carries one of our codes keeps it', () => {
    for (const code of REASON_CODES) expect(classifyReason(Object.assign(new Error('x'), { code }))).toBe(code);
  });
  it('the codes a topic backend throws map to ours: no credential is credentials_missing, a backend that could not be built is store_unreachable (t/2730)', () => {
    expect(classifyReason(Object.assign(new Error('x'), { code: 'topic_credentials_missing' }))).toBe('credentials_missing');
    expect(classifyReason(Object.assign(new Error('x'), { code: 'topic_backend_unavailable' }))).toBe('store_unreachable');
  });
  it('an inherited property name is never an alias', () => {
    for (const code of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) expect(classifyReason(Object.assign(new Error('x'), { code }))).toBe('unknown');
  });
  it('an unknown code or no clue is unknown, never the text', () => {
    expect(classifyReason(Object.assign(new Error('zzz'), { code: 'weird' }))).toBe('unknown');
    expect(classifyReason(new Error('something odd happened'))).toBe('unknown');
    expect(classifyReason(undefined)).toBe('unknown');
    expect(classifyReason({})).toBe('unknown');
  });
  it('maps the usual failures to a code by what the message says', () => {
    expect(classifyReason(new Error('GitHub App credentials are not set'))).toBe('credentials_missing');
    expect(classifyReason(new Error('could not mint an installation token'))).toBe('mint_failed');
    expect(classifyReason(new Error('git clone failed'))).toBe('clone_failed');
    expect(classifyReason(new Error('HTTP 403 Forbidden'))).toBe('auth_refused');
    expect(classifyReason(new Error('topic.json is invalid'))).toBe('manifest_invalid');
    expect(classifyReason(new Error('operation timed out'))).toBe('timeout');
    expect(classifyReason(new Error('ENOENT: no such file'))).toBe('store_unreachable');
    expect(classifyReason(new Error('authentication failed'))).toBe('auth_refused');
    expect(classifyReason(new Error('authorization header missing'))).toBe('auth_refused');
  });
  it('the auth keyword is a WORD: authority, author and oauth-free words do not classify as auth_refused', () => {
    expect(classifyReason(new Error('the authority section is odd'))).toBe('unknown');
    expect(classifyReason(new Error('written by the author'))).toBe('unknown');
  });
});

describe('scrubReason', () => {
  it('strips URL userinfo and the query string: https://user:tok@host/x?y becomes https://host/x', () => {
    expect(scrubReason('failed https://user:tok@host/x?y')).toBe('failed https://host/x');
    expect(scrubReason('GET https://host/x?token=abc#frag now')).toBe('GET https://host/x now');
  });
  it('redacts token shapes and credential headers', () => {
    for (const t of ['ghs_abcDEF123456', 'ghp_abcDEF123456', 'gho_abcDEF123456', 'github_pat_11ABCDEF_abc123']) {
      expect(scrubReason('using ' + t + ' failed')).not.toContain(t);
    }
    expect(scrubReason('sent Bearer abc.def-ghi now')).not.toContain('abc.def-ghi');
    expect(scrubReason('Authorization: token secretvalue')).not.toContain('secretvalue');
  });
  it('redacts a 40 or more character base64 or hex run', () => {
    const run = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0';
    expect(scrubReason('key ' + run + ' bad')).toBe('key <token> bad');
    expect(scrubReason('short abcdef012345 stays')).toBe('short abcdef012345 stays');
  });
  it('redacts a private key block', () => {
    expect(scrubReason('x -----BEGIN RSA PRIVATE KEY----- MIIEow -----END RSA PRIVATE KEY----- y')).toBe('x <key> y');
    expect(scrubReason('x -----BEGIN RSA PRIVATE KEY----- MIIEow')).toBe('x <key>');
  });
  it('replaces absolute paths, Windows and POSIX, with <path>', () => {
    expect(scrubReason('cannot read ' + CANARY_PATH + ' now')).toBe('cannot read <path> now');
    expect(scrubReason('cannot read /home/svc/data/ai-triad now')).toBe('cannot read <path> now');
    expect(scrubReason('cannot read /data/topic-x/taxonomy now')).toBe('cannot read <path> now');
    expect(scrubReason('open \\\\server\\share\\dir failed')).toBe('open <path> failed');
  });
  it('keeps only the first line (no stack lines) and removes control characters', () => {
    expect(scrubReason('boom\n    at fn (/home/x/y.js:1:1)\n    at z')).toBe('boom');
    expect(scrubReason('a' + String.fromCharCode(7) + 'b')).toBe('ab');
  });
  it('cuts the input BEFORE the patterns run: only the first 4096 characters are looked at, so a secret past the cut never reaches (or leaves through) the output', () => {
    const out = scrubReason('x'.repeat(SCRUB_INPUT_MAX_CHARS) + ' AccountKey=SECRETPAST');
    expect(out).not.toContain('SECRETPAST');
    expect(out.length).toBeLessThanOrEqual(SCRUBBED_MAX_CHARS);
  });
  it('a hostile 2 MB message with no newline finishes at once', () => {
    const started = Date.now();
    scrubReason('a'.repeat(2_000_000));
    expect(Date.now() - started).toBeLessThan(500);
  });
  it('redacts Azure shapes by NAME: connection strings, AccountKey, SAS parts, passwords', () => {
    const cs = 'DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=SECRETKEY123==;EndpointSuffix=core.windows.net';
    expect(scrubReason('failed: ' + cs)).toBe('failed: <connection-string>');
    for (const raw of ['AccountKey=SECRETKEY123==', 'sig=SECRETSIG%2Fabc', 'SharedAccessSignature=SECRETSAS', 'Password=SECRETPW', 'client_secret=SECRETCS', 'ApiKey=SECRETAPI']) {
      const out = scrubReason('store said ' + raw + '; retry');
      expect(out).not.toMatch(/SECRET/);
      expect(out).toContain('=<redacted>');
    }
  });
  it('a SAS signature in a URL query does not survive either', () => {
    expect(scrubReason('GET https://acct.blob.core.windows.net/c/b?sv=2024&sig=SECRETSIG failed')).not.toContain('SECRETSIG');
  });
  it('cuts to 300 characters', () => {
    const out = scrubReason('word '.repeat(200));
    expect(out.length).toBeLessThanOrEqual(SCRUBBED_MAX_CHARS);
    expect(out.endsWith('…')).toBe(true);
  });
});

const topic = (id: string): SiteTopic => ({ id, dataRoot: '/data/' + id, stateRoot: '/state/' + id, anonymousReading: false, derived: 'required' });

describe('the canary: a credentialed URL and a path in a thrown error reach nothing that is shown', () => {
  it('not the snapshot, not its JSON, not the log line for the failure', async () => {
    const warn = vi.spyOn(log.server, 'warn');
    const reg = createTopicReadiness({
      topics: [topic('ai-policy'), topic('energy')], defaultId: 'ai-policy', readDefault: () => ({ state: 'ready' }),
      validate: async () => { throw new Error('clone failed for ' + CANARY_URL + ' at ' + CANARY_PATH); },
    });
    await reg.ensure('energy');
    const snap = JSON.stringify(reg.snapshot());
    const logged = JSON.stringify(warn.mock.calls);
    for (const shown of [snap, logged]) {
      expect(shown).not.toContain('CANARY');
      expect(shown).not.toContain('ghs_');
      expect(shown).not.toContain('Users');
      expect(shown).not.toContain('ai-triad');
    }
    expect(reg.get('energy')?.reason).toBe('clone_failed');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it('the default topic reason text also becomes a code', () => {
    const reg = createTopicReadiness({
      topics: [topic('ai-policy')], defaultId: 'ai-policy',
      readDefault: () => ({ state: 'failed', reason: 'data root ' + CANARY_PATH + ' empty ' + CANARY_URL }),
    });
    expect(JSON.stringify(reg.snapshot())).not.toContain('CANARY');
    expect(JSON.stringify(reg.snapshot())).not.toContain('Users');
  });
});
