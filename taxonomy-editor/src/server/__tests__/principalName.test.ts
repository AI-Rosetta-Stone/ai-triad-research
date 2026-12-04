// @vitest-environment node
//
// GitHub identity keys on the stable provider id, not the profile display name / public
// email (p/806#48, #57), including accounts with no public name or email.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IncomingMessage } from 'http';

const { warnMock } = vi.hoisted(() => ({ warnMock: vi.fn() }));
vi.mock('../logger.js', async (importOriginal) => {
  const orig = await importOriginal<typeof import('../logger.js')>();
  return { ...orig, log: { ...orig.log, security: { ...orig.log.security, warn: warnMock } } };
});

import { normalizePrincipalNameHeader, parseIdentityMap, canProducePrincipal, identityMapSize, getIdentityMapKey, getRequestStableId, _resetPrincipalNameForTest } from '../principalName.js';
import { deriveStorageUserId } from '../security/userContext.js';
import { isAdmin, isAdminStableId } from '../community/community.js';

const NAME_TYP = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name';
const NAMEID = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier';
const EMAIL = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress';
const TID = 'http://schemas.microsoft.com/identity/claims/tenantid';
const OID = 'http://schemas.microsoft.com/identity/claims/objectidentifier';

function encode(p: unknown): string {
  return Buffer.from(JSON.stringify(p), 'utf8').toString('base64');
}

function principal(claims: Array<[string, string]>, authTyp = 'github'): string {
  return encode({ auth_typ: authTyp, name_typ: NAME_TYP, claims: claims.map(([typ, val]) => ({ typ, val })) });
}

function githubReq(opts: { id?: string; headerId?: string; displayName?: string; login?: string; email?: string; nameHeader?: string }): IncomingMessage {
  const claims: Array<[string, string]> = [];
  if (opts.id) claims.push([NAMEID, opts.id]);
  if (opts.login) claims.push(['urn:github:login', opts.login]);
  if (opts.displayName) claims.push([NAME_TYP, opts.displayName]);
  if (opts.email) claims.push([EMAIL, opts.email]);
  const headers: Record<string, string> = {
    'x-ms-client-principal': principal(claims),
    'x-ms-client-principal-idp': 'github',
  };
  if (opts.headerId ?? opts.id) headers['x-ms-client-principal-id'] = (opts.headerId ?? opts.id)!;
  if (opts.nameHeader !== undefined) headers['x-ms-client-principal-name'] = opts.nameHeader;
  return { headers } as unknown as IncomingMessage;
}

function nameOf(r: IncomingMessage): string | undefined {
  return r.headers['x-ms-client-principal-name'] as string | undefined;
}

function aadReq(opts: { tid?: string; oid?: string; name?: string; email?: string; nameHeader?: string }): IncomingMessage {
  const claims: Array<[string, string]> = [];
  if (opts.tid) claims.push([TID, opts.tid]);
  if (opts.oid) claims.push([OID, opts.oid]);
  if (opts.name) claims.push([NAME_TYP, opts.name]);
  if (opts.email) claims.push([EMAIL, opts.email]);
  const headers: Record<string, string> = {
    'x-ms-client-principal': principal(claims, 'aad'),
    'x-ms-client-principal-idp': 'aad',
  };
  if (opts.nameHeader !== undefined) headers['x-ms-client-principal-name'] = opts.nameHeader;
  return { headers } as unknown as IncomingMessage;
}

let prevMap: string | undefined;
let prevAdmins: string | undefined;
let prevContainerAppName: string | undefined;
let prevAiTriadEnv: string | undefined;
let prevClaimShapeDiagEmail: string | undefined;
beforeEach(() => {
  prevMap = process.env.IDENTITY_MAP;
  prevAdmins = process.env.ADMIN_USERS;
  prevContainerAppName = process.env.CONTAINER_APP_NAME;
  prevAiTriadEnv = process.env.AI_TRIAD_ENV;
  prevClaimShapeDiagEmail = process.env.CLAIM_SHAPE_DIAG_EMAIL;
  process.env.ADMIN_USERS = 'jpsnover,jsnover13-at-gmail-com';
  delete process.env.IDENTITY_MAP;
  delete process.env.CONTAINER_APP_NAME;
  delete process.env.AI_TRIAD_ENV;
  delete process.env.CLAIM_SHAPE_DIAG_EMAIL;
  warnMock.mockClear();
  _resetPrincipalNameForTest();
});
afterEach(() => {
  if (prevMap === undefined) delete process.env.IDENTITY_MAP; else process.env.IDENTITY_MAP = prevMap;
  if (prevAdmins === undefined) delete process.env.ADMIN_USERS; else process.env.ADMIN_USERS = prevAdmins;
  if (prevContainerAppName === undefined) delete process.env.CONTAINER_APP_NAME; else process.env.CONTAINER_APP_NAME = prevContainerAppName;
  if (prevAiTriadEnv === undefined) delete process.env.AI_TRIAD_ENV; else process.env.AI_TRIAD_ENV = prevAiTriadEnv;
  if (prevClaimShapeDiagEmail === undefined) delete process.env.CLAIM_SHAPE_DIAG_EMAIL; else process.env.CLAIM_SHAPE_DIAG_EMAIL = prevClaimShapeDiagEmail;
});

/** Sets the two env vars that make isStagingIdentity() true, for the diagnostic's gate tests. */
function enableStaging(): void {
  process.env.CONTAINER_APP_NAME = 'taxonomy-editor-staging';
}

describe('GitHub identity keys on the stable provider id', () => {
  it.each([
    ['an admin GitHub id', 'jpsnover'],
    ['an admin Google-derived id', 'jsnover13-at-gmail-com'],
    ['an admin email', 'jsnover13@gmail.com'],
  ])('display name equal to %s does not determine the id', (_label, display) => {
    const r = githubReq({ id: '999001', displayName: display, nameHeader: display });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('github-999001');
    const id = deriveStorageUserId(nameOf(r)!, 'github');
    expect(id).toBe('github-999001');
    expect(isAdmin(id)).toBe(false);
  });

  it('public email does not determine the id', () => {
    const r = githubReq({ id: '999002', email: 'jsnover13@gmail.com', nameHeader: 'jsnover13@gmail.com' });
    normalizePrincipalNameHeader(r, true);
    expect(isAdmin(deriveStorageUserId(nameOf(r)!, 'github'))).toBe(false);
  });

  it('renaming the display name does not change the id', () => {
    const a = githubReq({ id: '4242', displayName: 'Before', nameHeader: 'Before' });
    const b = githubReq({ id: '4242', displayName: 'After', nameHeader: 'After' });
    normalizePrincipalNameHeader(a, true);
    normalizePrincipalNameHeader(b, true);
    expect(nameOf(a)).toBe(nameOf(b));
  });

  it('no -name header and no public name/email (p/806#48 regression): signed in as github-<id>', () => {
    const r = githubReq({ id: '777', login: 'ai-triad-smoke' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('github-777');
  });

  it('falls back to x-ms-client-principal-id when the claim is absent', () => {
    const r = githubReq({ headerId: '888' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('github-888');
  });

  it('claim and -id header disagree: uses the claim and WARNs', () => {
    const r = githubReq({ id: '111', headerId: '222' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('github-111');
    expect(warnMock.mock.calls[0][0]).toMatchObject({ reason: 'id_mismatch' });
  });
});

describe('AAD identity keys on tid+oid, not the name/email claim (t/4326 C4)', () => {
  it.each([
    ['an admin AAD-shaped id', 'jsnover15-at-hotmail-com'],
    ['an admin email', 'jsnover15@hotmail.com'],
  ])('name/email equal to %s does not determine the id', (_label, display) => {
    const r = aadReq({ tid: 'tenant-1', oid: 'obj-1', name: display, email: display, nameHeader: display });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('aad-tenant-1-obj-1');
    expect(isAdmin(deriveStorageUserId(nameOf(r)!, 'aad'))).toBe(false);
  });

  it('renaming the display name/email does not change the id', () => {
    const a = aadReq({ tid: 't', oid: 'o', name: 'Before', nameHeader: 'Before' });
    const b = aadReq({ tid: 't', oid: 'o', name: 'After', nameHeader: 'After' });
    normalizePrincipalNameHeader(a, true);
    normalizePrincipalNameHeader(b, true);
    expect(nameOf(a)).toBe(nameOf(b));
  });

  it('a mapped tid+oid resolves to the legacy principal name (keeps data, tiers); admin keys on the stableId', () => {
    process.env.IDENTITY_MAP = 'aad:tenant-1-obj-1=jsnover15-at-hotmail-com';
    process.env.ADMIN_USERS = 'jsnover15-at-hotmail-com,aad:tenant-1-obj-1';
    const r = aadReq({ tid: 'tenant-1', oid: 'obj-1', name: 'Anything', nameHeader: 'Anything' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('jsnover15-at-hotmail-com');
    // t/4328 Option B: bare ADMIN_USERS entries never match; the request's qualified stableId does.
    expect(isAdmin(deriveStorageUserId(nameOf(r)!, 'aad'))).toBe(false);
    expect(isAdminStableId(getRequestStableId(r))).toBe(true);
  });

  it('missing oid → anonymous, WARN with claim types only', () => {
    const r = aadReq({ tid: 'tenant-1', name: 'jpsnover', nameHeader: 'jpsnover' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBeUndefined();
    const [fields] = warnMock.mock.calls[0] as [Record<string, unknown>];
    expect(fields).toMatchObject({ idp: 'aad', reason: 'no_stable_id' });
  });

  it('missing tid → anonymous', () => {
    const r = aadReq({ oid: 'obj-1', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBeUndefined();
  });

  it('tid/oid outside the safe charset → anonymous', () => {
    const r = aadReq({ tid: '../admin', oid: 'obj-1', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBeUndefined();
  });

  it('never falls back to the name or email claim — no non-spoofable header exists for AAD', () => {
    // Same tid+oid as a mapped admin, but no map entry configured: must NOT grant via name/email.
    const r = aadReq({ tid: 'unmapped-tenant', oid: 'unmapped-obj', name: 'jpsnover', email: 'jsnover15@hotmail.com', nameHeader: 'jpsnover' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('aad-unmapped-tenant-unmapped-obj');
  });
});

describe('IDENTITY_MAP: explicit legacy mapping', () => {
  it('a mapped stable id resolves to the legacy principal name (keeps data, tiers); admin keys on the stableId', () => {
    process.env.IDENTITY_MAP = 'github:1234=jpsnover, github:5678=ai-triad-smoke';
    process.env.ADMIN_USERS = 'jpsnover,github:1234';
    const r = githubReq({ id: '1234', displayName: 'Anything', nameHeader: 'Anything' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('jpsnover');
    // t/4328 Option B: bare ADMIN_USERS entries never match; the request's qualified stableId does.
    expect(isAdmin(deriveStorageUserId(nameOf(r)!, 'github'))).toBe(false);
    expect(isAdminStableId(getRequestStableId(r))).toBe(true);
  });

  it('only the mapped id gets the legacy name', () => {
    process.env.IDENTITY_MAP = 'github:1234=jpsnover';
    const r = githubReq({ id: '9999', displayName: 'jpsnover', nameHeader: 'jpsnover' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('github-9999');
  });

  it('malformed entries are skipped with a WARN, valid ones kept', () => {
    const m = parseIdentityMap('github:1=a, nonsense, github:bad id=x, github:2=');
    expect([...m.entries()]).toEqual([['github:1', 'a']]);
    expect(warnMock).toHaveBeenCalledTimes(3);
  });
});

describe('fail closed', () => {
  it('no stable id anywhere → anonymous (name header removed), WARN with claim types only', () => {
    const r = githubReq({ displayName: 'jpsnover', nameHeader: 'jpsnover' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBeUndefined();
    const [fields, message] = warnMock.mock.calls[0] as [Record<string, unknown>, string];
    expect(fields).toMatchObject({ reason: 'no_stable_id', claimTypes: [NAME_TYP] });
    expect(JSON.stringify(fields) + message).not.toContain('jpsnover');
  });

  it('a stable id outside the safe charset → anonymous', () => {
    const r = githubReq({ id: '../admin' });
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBeUndefined();
  });

  it('undecodable principal and no -id header → anonymous, no throw', () => {
    const r = { headers: { 'x-ms-client-principal': '%%%', 'x-ms-client-principal-idp': 'github', 'x-ms-client-principal-name': 'jpsnover' } } as unknown as IncomingMessage;
    expect(() => normalizePrincipalNameHeader(r, true)).not.toThrow();
    expect(nameOf(r)).toBeUndefined();
  });
});

describe('canProducePrincipal (t/4505): round-trips with what normalizePrincipalNameHeader actually produces', () => {
  it('a self-produced github-<id> name (no map entry) is accepted', () => {
    const r = githubReq({ id: '555' });
    normalizePrincipalNameHeader(r, true);
    expect(canProducePrincipal('github', nameOf(r)!)).toBe(true);
  });

  it('a self-produced aad-<tid>-<oid> name (no map entry) is accepted', () => {
    const r = aadReq({ tid: 't1', oid: 'o1', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, true);
    expect(canProducePrincipal('aad', nameOf(r)!)).toBe(true);
  });

  it('a mapped github name is accepted for github, not for aad', () => {
    process.env.IDENTITY_MAP = 'github:1234=jpsnover';
    const r = githubReq({ id: '1234' });
    normalizePrincipalNameHeader(r, true);
    expect(canProducePrincipal('github', nameOf(r)!)).toBe(true);
    expect(canProducePrincipal('aad', nameOf(r)!)).toBe(false);
  });

  it('a bare legacy name with no map entry is rejected by both idps', () => {
    expect(canProducePrincipal('github', 'jpsnover')).toBe(false);
    expect(canProducePrincipal('aad', 'jpsnover')).toBe(false);
  });

  it('an empty name is never producible', () => {
    expect(canProducePrincipal('github', '')).toBe(false);
  });

  it('identityMapSize reflects the parsed IDENTITY_MAP', () => {
    expect(identityMapSize()).toBe(0);
    process.env.IDENTITY_MAP = 'github:1=a, github:2=b';
    _resetPrincipalNameForTest();
    expect(identityMapSize()).toBe(2);
  });
});

describe('getIdentityMapKey (t/4540): the per-request IDENTITY_MAP hit, for checkProviderBinding', () => {
  it('AC1: set to the exact map key when this request\'s own (idp, stable id) resolved via IDENTITY_MAP', () => {
    process.env.IDENTITY_MAP = 'aad:tenant-1-obj-1=jpsnover';
    const r = aadReq({ tid: 'tenant-1', oid: 'obj-1', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, true);
    expect(getIdentityMapKey(r)).toBe('aad:tenant-1-obj-1');
  });

  it('unset for a self-produced name (no map entry) — AC2 regression path', () => {
    const r = aadReq({ tid: 'tenant-2', oid: 'obj-2', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, true);
    expect(getIdentityMapKey(r)).toBeUndefined();
  });

  it('AC3: a DIFFERENT stable id\'s map entry never leaks into this request\'s key, even with both present in IDENTITY_MAP', () => {
    process.env.IDENTITY_MAP = 'aad:tenant-1-obj-1=jpsnover, github:999=someone-else';
    const mapped = aadReq({ tid: 'tenant-1', oid: 'obj-1', nameHeader: 'x' });
    const unmapped = aadReq({ tid: 'tenant-9', oid: 'obj-9', nameHeader: 'x' }); // no entry for this id
    normalizePrincipalNameHeader(mapped, true);
    normalizePrincipalNameHeader(unmapped, true);
    expect(getIdentityMapKey(mapped)).toBe('aad:tenant-1-obj-1');
    expect(getIdentityMapKey(unmapped)).toBeUndefined(); // the OTHER entries don't unlock this request
  });

  it('C1: azureAuthEnabled=false — a forged x-ms-client-principal*/-idp pair that WOULD map produces no key', () => {
    process.env.IDENTITY_MAP = 'aad:tenant-1-obj-1=jpsnover';
    const r = aadReq({ tid: 'tenant-1', oid: 'obj-1', nameHeader: 'forged' });
    normalizePrincipalNameHeader(r, false); // Easy Auth disabled — the whole function no-ops
    expect(getIdentityMapKey(r)).toBeUndefined();
  });

  it('no key for a request that never went through canonicalization at all (fresh object)', () => {
    const r = { headers: {} } as unknown as IncomingMessage;
    expect(getIdentityMapKey(r)).toBeUndefined();
  });
});

describe('other idps and no-ops', () => {
  it('Google: the provider-verified name is kept unchanged', () => {
    const r = { headers: {
      'x-ms-client-principal-name': 'user@gmail.com', 'x-ms-client-principal-idp': 'google',
      'x-ms-client-principal': principal([[NAMEID, '104729385610293847561']], 'google'),
    } } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('user@gmail.com');
    expect(warnMock).not.toHaveBeenCalled();
  });

  it('Google with the name header missing: filled from the email claim', () => {
    const r = { headers: {
      'x-ms-client-principal-idp': 'google',
      'x-ms-client-principal': principal([[NAMEID, '104729385610293847561'], [EMAIL, 'user@gmail.com']], 'google'),
    } } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('user@gmail.com');
  });

  it('Easy Auth disabled: x-ms-* headers are not touched or trusted', () => {
    const r = githubReq({ id: '1', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, false);
    expect(nameOf(r)).toBe('x');
  });

  it('anonymous request (no principal headers): nothing happens', () => {
    const r = { headers: {} } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBeUndefined();
    expect(warnMock).not.toHaveBeenCalled();
  });
});

describe('unreviewed idp WARN (t/4326 follow-up, p/822#3)', () => {
  it('an idp other than github/google reaching the trusted-name path WARNs once', () => {
    const r = { headers: {
      'x-ms-client-principal-name': 'someone@example.com', 'x-ms-client-principal-idp': 'facebook',
      'x-ms-client-principal': principal([[EMAIL, 'someone@example.com']], 'facebook'),
    } } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(nameOf(r)).toBe('someone@example.com'); // behavior unchanged — still trusted as-is
    expect(warnMock.mock.calls.some(([fields]) => (fields as Record<string, unknown>).reason === 'unreviewed_idp_trusted_name_fallback' && (fields as Record<string, unknown>).idp === 'facebook')).toBe(true);
  });

  it('google does not WARN (explicitly reviewed)', () => {
    const r = { headers: {
      'x-ms-client-principal-name': 'user@gmail.com', 'x-ms-client-principal-idp': 'google',
      'x-ms-client-principal': principal([[EMAIL, 'user@gmail.com']], 'google'),
    } } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(warnMock.mock.calls.some(([fields]) => (fields as Record<string, unknown>).reason === 'unreviewed_idp_trusted_name_fallback')).toBe(false);
  });

  it('github does not WARN (has its own canonicalization path)', () => {
    const r = githubReq({ id: '1', nameHeader: 'x' });
    normalizePrincipalNameHeader(r, true);
    expect(warnMock.mock.calls.some(([fields]) => (fields as Record<string, unknown>).reason === 'unreviewed_idp_trusted_name_fallback')).toBe(false);
  });

  it('an unreviewed idp with no claims blob at all still WARNs (no encoded principal to decode)', () => {
    const r = { headers: { 'x-ms-client-principal-idp': 'okta', 'x-ms-client-principal-name': 'x' } } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(warnMock.mock.calls.some(([fields]) => (fields as Record<string, unknown>).reason === 'unreviewed_idp_trusted_name_fallback' && (fields as Record<string, unknown>).idp === 'okta')).toBe(true);
  });
});

function googleDiagReq(claims: Array<[string, string]>, name = 'user@gmail.com'): IncomingMessage {
  return { headers: {
    'x-ms-client-principal-name': name, 'x-ms-client-principal-idp': 'google',
    'x-ms-client-principal': principal(claims, 'google'),
  } } as unknown as IncomingMessage;
}

function diagCall(): [Record<string, unknown>, string] | undefined {
  return warnMock.mock.calls.find(([fields]) => 'hasStableIdClaim' in (fields as Record<string, unknown>)) as [Record<string, unknown>, string] | undefined;
}

describe('Google claim-shape diagnostic (TEMPORARY, staging-only, single-account-gated — t/4436)', () => {
  const TEST_EMAIL = 'jsnover2025@gmail.com';

  it('off by default, even on staging: no diagnostic WARN for any sign-in', () => {
    enableStaging();
    normalizePrincipalNameHeader(googleDiagReq([[NAMEID, 'sub-123'], [EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    expect(diagCall()).toBeUndefined();
  });

  it('off on prod even with the gate email set — isStagingIdentity() is the hard gate', () => {
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    // deliberately NOT calling enableStaging() — this simulates prod with the var mistakenly set
    normalizePrincipalNameHeader(googleDiagReq([[NAMEID, 'sub-123'], [EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    expect(diagCall()).toBeUndefined();
  });

  it('on staging, gated email set: a DIFFERENT user\'s sign-in is completely untouched', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    normalizePrincipalNameHeader(googleDiagReq([[NAMEID, 'sub-999'], [EMAIL, 'someone-else@gmail.com']], 'someone-else@gmail.com'), true);
    expect(diagCall()).toBeUndefined();
  });

  it('on staging, the gated account signs in: captures claim types, presence, hasStableIdClaim, stableIdDistinctFromEmail — never values', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    normalizePrincipalNameHeader(googleDiagReq([[NAMEID, 'sub-123-distinct'], [EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    const call = diagCall();
    expect(call).toBeDefined();
    const [fields, message] = call!;
    expect(fields).toMatchObject({
      idp: 'google', claimTypes: [EMAIL, NAMEID].sort(), decodedOk: true,
      hasStableIdClaim: true, stableIdDistinctFromEmail: true,
    });
    // The core requirement (TL p/602#31 cond. 2, p/832#3): no claim value — including the
    // gate email itself — ever appears in the log line.
    const serialized = JSON.stringify(fields) + message;
    expect(serialized).not.toContain('sub-123-distinct');
    expect(serialized).not.toContain(TEST_EMAIL);
  });

  it('stableIdDistinctFromEmail is false when the nameidentifier claim IS the email (not a real stable id)', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    normalizePrincipalNameHeader(googleDiagReq([[NAMEID, TEST_EMAIL], [EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    expect(diagCall()?.[0]).toMatchObject({ hasStableIdClaim: true, stableIdDistinctFromEmail: false });
  });

  it('hasStableIdClaim (and stableIdDistinctFromEmail) are false with no nameidentifier claim at all', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    normalizePrincipalNameHeader(googleDiagReq([[EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    expect(diagCall()?.[0]).toMatchObject({ hasStableIdClaim: false, stableIdDistinctFromEmail: false });
  });

  it('matches case-insensitively (email headers are not guaranteed to preserve case)', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL.toUpperCase();
    normalizePrincipalNameHeader(googleDiagReq([[EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    expect(diagCall()).toBeDefined();
  });

  it('fires once per process even across multiple sign-ins by the gated account', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    normalizePrincipalNameHeader(googleDiagReq([[EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    normalizePrincipalNameHeader(googleDiagReq([[EMAIL, TEST_EMAIL]], TEST_EMAIL), true);
    expect(warnMock.mock.calls.filter(([fields]) => 'hasStableIdClaim' in (fields as Record<string, unknown>)).length).toBe(1);
  });

  it('never fires for non-google idps', () => {
    enableStaging();
    process.env.CLAIM_SHAPE_DIAG_EMAIL = TEST_EMAIL;
    normalizePrincipalNameHeader(githubReq({ id: '1', nameHeader: 'x' }), true);
    expect(diagCall()).toBeUndefined();
  });
});

const SUB = '104729385610293847561';
function googleSignIn(opts: { claimId?: string; headerId?: string; name?: string }): IncomingMessage {
  const claims: Array<[string, string]> = [];
  if (opts.claimId) claims.push([NAMEID, opts.claimId]);
  const headers: Record<string, string> = { 'x-ms-client-principal': principal(claims, 'google'), 'x-ms-client-principal-idp': 'google' };
  if (opts.headerId) headers['x-ms-client-principal-id'] = opts.headerId;
  if (opts.name) headers['x-ms-client-principal-name'] = opts.name;
  return { headers } as unknown as IncomingMessage;
}

describe('getRequestStableId: t/4706', () => {
  it('GitHub: extracts stable id from the nameidentifier claim', () => {
    const r = githubReq({ id: '12345' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:12345');
  });

  it('GitHub: falls back to x-ms-client-principal-id when no nameidentifier claim', () => {
    const r = githubReq({ headerId: '67890', displayName: 'octocat' }); // no id claim
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:67890');
  });

  it('GitHub: claim takes precedence over header when both present', () => {
    const r = githubReq({ id: '12345', headerId: '67890' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:12345');
  });

  it('GitHub: lowercase the stable id', () => {
    const r = githubReq({ id: 'MIXED_Case_123' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:mixed_case_123');
  });

  it('GitHub: undefined when no stable id at all (anonymous)', () => {
    const r = githubReq({ displayName: 'octocat', nameHeader: 'x' }); // no id or headerId
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('AAD: extracts stable id from tid+oid claims', () => {
    const r = aadReq({ tid: 'tenant-1', oid: 'obj-1' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('aad:tenant-1-obj-1');
  });

  it('AAD: undefined when tid is missing', () => {
    const r = aadReq({ oid: 'obj-1', email: 'user@example.com' }); // no tid
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('AAD: undefined when oid is missing', () => {
    const r = aadReq({ tid: 'tenant-1', email: 'user@example.com' }); // no oid
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('AAD: lowercase the stable id', () => {
    const r = aadReq({ tid: 'TENANT-1', oid: 'OBJ-1' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('aad:tenant-1-obj-1');
  });

  it('AAD: invalid charset → undefined', () => {
    const r = aadReq({ tid: 'tenant\x00', oid: 'obj-1' }); // null byte fails charset check
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('Google: records google:<sub> from the nameidentifier claim, name header untouched (t/1171)', () => {
    const r = googleSignIn({ claimId: SUB, name: 'user@gmail.com' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe(`google:${SUB}`);
    expect(nameOf(r)).toBe('user@gmail.com');
  });

  it('Google: falls back to x-ms-client-principal-id when there is no nameidentifier claim (t/1171)', () => {
    const r = googleSignIn({ headerId: SUB, name: 'user@gmail.com' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe(`google:${SUB}`);
  });

  it('Google: a claim and a header that disagree record no stable id, with a WARN (t/1171)', () => {
    const r = googleSignIn({ claimId: SUB, headerId: '999999999999999999999', name: 'user@gmail.com' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
    expect(warnMock).toHaveBeenCalledWith(expect.objectContaining({ idp: 'google', reason: 'id_mismatch' }), expect.any(String));
  });

  it('Google: an email, a short or a non-numeric id is never a stable id (t/1171)', () => {
    for (const bad of ['user@gmail.com', 'g-1', '12345', 'abc104729385610293847']) {
      const r = googleSignIn({ claimId: bad, name: 'user@gmail.com' });
      normalizePrincipalNameHeader(r, true);
      expect(getRequestStableId(r), bad).toBeUndefined();
      expect(nameOf(r)).toBe('user@gmail.com');
    }
  });

  it('Google: no id at all records no stable id (t/1171)', () => {
    const r = googleSignIn({ name: 'user@gmail.com' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('Google admin: ADMIN_USERS=google:<sub> makes that sign-in admin; another sub and a bare email do not (t/1171)', () => {
    process.env.ADMIN_USERS = `google:${SUB}, user@gmail.com`;
    const admin = googleSignIn({ claimId: SUB, name: 'user@gmail.com' });
    normalizePrincipalNameHeader(admin, true);
    expect(isAdminStableId(getRequestStableId(admin))).toBe(true);
    const other = googleSignIn({ claimId: '999999999999999999999', name: 'user@gmail.com' });
    normalizePrincipalNameHeader(other, true);
    expect(isAdminStableId(getRequestStableId(other))).toBe(false);
    expect(isAdminStableId('user@gmail.com')).toBe(false); // a bare email never matches
    delete process.env.ADMIN_USERS;
  });

  it('other unknown idp: undefined', () => {
    const r = { headers: {
      'x-ms-client-principal-name': 'user@example.com', 'x-ms-client-principal-idp': 'okta',
      'x-ms-client-principal': principal([[EMAIL, 'user@example.com']], 'okta'),
    } } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('anonymous request: undefined', () => {
    const r = { headers: {} } as unknown as IncomingMessage;
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBeUndefined();
  });

  it('matches IDENTITY_MAP key when mapped', () => {
    process.env.IDENTITY_MAP = 'github:12345=jpsnover';
    const r = githubReq({ id: '12345' });
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:12345');
    expect(getIdentityMapKey(r)).toBe('github:12345'); // both refer to the same key
  });

  it('recorded even when IDENTITY_MAP has no entry for this id', () => {
    process.env.IDENTITY_MAP = 'github:999=someone-else';
    const r = githubReq({ id: '12345' }); // no entry for 12345
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:12345'); // still recorded
    expect(getIdentityMapKey(r)).toBeUndefined(); // but no map entry
  });

  it('forged x-ms-client-principal-name (or -id) header does not change stableId', () => {
    // Attacker forges the name header to a different value while keeping the claim unchanged.
    // stableId must come from the claim, not the header, so the forge has no effect.
    const r = githubReq({ id: '12345', nameHeader: 'forged-name' }); // claim id=12345, forged name header
    normalizePrincipalNameHeader(r, true);
    expect(getRequestStableId(r)).toBe('github:12345'); // stableId is from claim, not forged header
  });
});
