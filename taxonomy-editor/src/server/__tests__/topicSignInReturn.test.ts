// @vitest-environment node
// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2383 (PA t/2383#1): a sign-in started under /t/<id>/ returns to /t/<id>/. The target is REBUILT from the topic id the request resolved to, never read from a parameter; the default topic's
// strings are byte for byte what they always were. Arms: fresh-login, the server-rendered login page and its anonymous link, GET /login for a signed-in visitor, GET /.auth/anonymous, and
// the path sanitizer (a /t/<id>/ path is a return target only for the request's OWN topic).
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'http';

vi.mock('../logger.js', () => {
  const l = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return { log: { server: l(), api: l(), ai: l(), security: l() }, getRequestId: () => 'r' };
});
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

import { freshLoginReturnTarget, freshLoginLocation } from '../routes/freshLoginReturn.js';
import { sanitizeReturnPath } from '../returnPath.js';
import { buildLoginPage } from '../loginPage.js';
import { enforceOptionalAuthGate } from '../authGates.js';
import { topicUrlPrefix } from '../topicReturn.js';
import { handleAnonAuthEndpoints } from '../anonAuthEndpoints.js';
import { setAnonSessionSecret } from '../security/anonSessionSigning.js';
import crypto from 'node:crypto';

const ID = `drf_${'a1b2c3d4'.repeat(4)}`;
const DRAFT = `/community/draft/${ID}`;
const T = 'energy-policy';

describe('topicUrlPrefix', () => {
  it('is /t/<id> for a valid topic id and empty for the default topic or anything that is not an id', () => {
    expect(topicUrlPrefix(T)).toBe('/t/energy-policy');
    for (const bad of [undefined, '', 'Energy', '../x', 'a/b', 'a b', 'x'.repeat(80)]) expect(topicUrlPrefix(bad as string | undefined)).toBe('');
  });
});

describe('fresh-login under a topic (t/2383)', () => {
  it('the default topic keeps today strings byte for byte', () => {
    expect(freshLoginLocation('github', '/api/auth/fresh-login/github')).toBe('/.auth/login/github?post_login_redirect_uri=/');
    expect(freshLoginLocation('github', `/api/auth/fresh-login/github?return=${DRAFT}`)).toBe(`/.auth/login/github?post_login_redirect_uri=${encodeURIComponent(DRAFT)}`);
  });
  it('a sign-in under /t/<id>/ returns to the topic root, encoded', () => {
    expect(freshLoginReturnTarget('/api/auth/fresh-login/github', T)).toBe('/t/energy-policy/');
    expect(freshLoginLocation('google', '/api/auth/fresh-login/google', T)).toBe(`/.auth/login/google?post_login_redirect_uri=${encodeURIComponent('/t/energy-policy/')}`);
  });
  it('the draft link keeps its rule and gains the topic prefix', () => {
    expect(freshLoginReturnTarget(`/api/auth/fresh-login/github?return=${DRAFT}`, T)).toBe(`/t/energy-policy${DRAFT}`);
  });
  it('a forged return, another topic prefix, a pollution and a bad id all give the request own root', () => {
    for (const value of ['/t/other-topic/', '/t/other-topic/community/draft/' + ID, '//evil.example', '/t/energy-policy/', 'https://evil.example/']) {
      expect(freshLoginReturnTarget(`/api/auth/fresh-login/github?return=${encodeURIComponent(value)}`, T), value).toBe('/t/energy-policy/');
    }
    expect(freshLoginReturnTarget(`/api/auth/fresh-login/github?return=${DRAFT}&return=${DRAFT}`, T)).toBe('/t/energy-policy/');
    expect(freshLoginReturnTarget('/api/auth/fresh-login/github', '../evil')).toBe('/'); // a value that is not a topic id is the default arm
  });
  it('the topic can only come from the request: a parameter named topic changes nothing', () => {
    expect(freshLoginReturnTarget('/api/auth/fresh-login/github?topic=other-topic&t=other-topic', T)).toBe('/t/energy-policy/');
    expect(freshLoginReturnTarget('/api/auth/fresh-login/github?topic=other-topic')).toBe('/');
  });
});

describe('sanitizeReturnPath and a topic path (t/2383)', () => {
  it('a path under /t/<id>/ is accepted only for the request own topic', () => {
    expect(sanitizeReturnPath('/t/energy-policy/debate', T)).toBe('/t/energy-policy/debate');
    expect(sanitizeReturnPath('/t/energy-policy', T)).toBe('/t/energy-policy');
    expect(sanitizeReturnPath('/t/other-topic/debate', T)).toBeNull();
    expect(sanitizeReturnPath('/t/energy-policy/debate')).toBeNull(); // a request with no topic of its own refuses every topic address
    expect(sanitizeReturnPath('/t', T)).toBeNull();
  });
  it('dot-segment and percent-encoded forms that a browser resolves to ANOTHER topic are refused like the plain form (Security p/93#656)', () => {
    for (const evil of ['/./t/other-topic/', '/x/../t/other-topic/', '/t/energy-policy/../other-topic/', '/t/energy-policy/%2e%2e/other-topic/', '/%74/other-topic/', '/%2e/t/other-topic/', '/%2e%2e/t/other-topic/', '/a/%2e%2e/%74/other-topic/x']) {
      expect(sanitizeReturnPath(evil, T), evil).toBeNull();
      expect(sanitizeReturnPath(evil), evil).toBeNull(); // and a request with no topic of its own
    }
  });
  it('the same forms that stay inside the request own topic are still accepted', () => {
    expect(sanitizeReturnPath('/t/energy-policy/x/../y', T)).toBe('/t/energy-policy/x/../y');
    expect(sanitizeReturnPath('/./t/energy-policy/debate', T)).toBe('/./t/energy-policy/debate');
    expect(sanitizeReturnPath('/x/../debate', T)).toBe('/x/../debate');
  });
  it('an ordinary path is unchanged, with or without a topic (including /tasks, which only starts with /t)', () => {
    for (const own of [undefined, T]) {
      expect(sanitizeReturnPath('/debate', own)).toBe('/debate');
      expect(sanitizeReturnPath('/tasks/1', own)).toBe('/tasks/1');
    }
    expect(sanitizeReturnPath('/api/x', T)).toBeNull();
    expect(sanitizeReturnPath('//evil.example', T)).toBeNull();
  });
});

describe('the server-rendered login page (t/2383)', () => {
  it('the default page has no prefix anywhere', () => {
    const page = buildLoginPage(true, null);
    expect(page).toContain('href="/api/auth/fresh-login/github"');
    expect(page).toContain('href="/.auth/anonymous"');
    expect(page).not.toContain('/t/');
  });
  it('under a topic every sign-in link and the anonymous link carry the prefix, and the return is the topic own', () => {
    const page = buildLoginPage(true, '/t/energy-policy/debate', T);
    for (const p of ['github', 'google', 'aad']) expect(page).toContain(`href="/t/energy-policy/api/auth/fresh-login/${p}"`);
    expect(page).toContain(`href="/t/energy-policy/.auth/anonymous?next=${encodeURIComponent('/t/energy-policy/debate')}"`);
    const forged = buildLoginPage(true, '/t/other-topic/debate', T);
    expect(forged).toContain('href="/t/energy-policy/.auth/anonymous"');
    expect(forged).not.toContain('other-topic');
  });
});

function fakeRes() {
  const out = { status: 0, headers: {} as Record<string, unknown>, body: '' };
  const res = { writeHead: (s: number, h?: Record<string, unknown>) => { out.status = s; out.headers = h ?? {}; }, end: (b?: string) => { out.body = b ?? ''; } } as unknown as ServerResponse;
  return { out, res };
}

describe('GET /login for a signed-in visitor (t/2383)', () => {
  const gate = (topicId: string | undefined, principalName: string) => {
    const { out, res } = fakeRes();
    enforceOptionalAuthGate({ method: 'GET', url: '/login', headers: {} } as IncomingMessage, res, { urlPath: '/login', isPublicPath: true, authDisabled: false, authOptional: true, principalName, idp: 'github', ...(topicId ? { topicId } : {}) });
    return out;
  };
  it('a signed-in visitor at /t/<id>/login is sent to the topic root; at /login, to /', () => {
    expect(gate(T, 'someone').headers.Location).toBe('/t/energy-policy/');
    expect(gate(undefined, 'someone').headers.Location).toBe('/');
  });
  it('a signed-out visitor gets the page built for the topic', () => {
    const out = gate(T, '');
    expect(out.status).toBe(200);
    expect(out.body).toContain('href="/t/energy-policy/api/auth/fresh-login/github"');
  });
});

describe('GET /.auth/anonymous under a topic (t/2383)', () => {
  const visit = (url: string, topicId?: string): string | undefined => {
    setAnonSessionSecret(crypto.randomBytes(32));
    const { out, res } = fakeRes();
    handleAnonAuthEndpoints({ method: 'GET', url, headers: {}, socket: {} } as unknown as IncomingMessage, res, '/.auth/anonymous', true, topicId);
    return out.headers.Location as string | undefined;
  };
  it('lands on the topic root by default, on the topic own next, and on the topic root for another topic next', () => {
    expect(visit('/.auth/anonymous', T)).toBe('/t/energy-policy/');
    expect(visit(`/.auth/anonymous?next=${encodeURIComponent('/t/energy-policy/debate')}`, T)).toBe('/t/energy-policy/debate');
    expect(visit(`/.auth/anonymous?next=${encodeURIComponent('/t/other-topic/debate')}`, T)).toBe('/t/energy-policy/');
  });
  it('the default arm is unchanged: / by default, and a topic next is refused', () => {
    expect(visit('/.auth/anonymous')).toBe('/');
    expect(visit(`/.auth/anonymous?next=${encodeURIComponent('/t/energy-policy/debate')}`)).toBe('/');
    expect(visit(`/.auth/anonymous?next=${encodeURIComponent('/debate')}`)).toBe('/debate');
  });
});

describe('server.ts hands the request topic to the sign-in arms (a source pin: a fake context would not see it)', () => {
  const src = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'server.ts'), 'utf8');
  it('the anonymous endpoints, the auth gate context and the fresh-login handler all get the non-default topic id', () => {
    expect(src).toContain('handleAnonAuthEndpoints(req, res, urlPath, authOptional, returnTopicId)');
    expect(src).toContain('...(returnTopicId ? { topicId: returnTopicId } : {})');
    expect(src).toContain('nonDefaultRequestTopicId,');
    const ai = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'routes', 'ai.ts'), 'utf8');
    expect(ai).toContain('freshLoginLocation(provider, req.url, ctx.nonDefaultRequestTopicId?.())');
  });
});
