/**
 * Canonical principal name, set once at request entry so every downstream reader
 * (resolvePrincipalIdentity, routes/session.ts, the WebSocket paths, and through them
 * deriveStorageUserId / isAdmin / allowlist / proxyTiers / READ_ONLY_PRINCIPALS) keys on
 * a value the caller cannot choose.
 *
 * Why: for GitHub, Easy Auth's `x-ms-client-principal-name` is the profile display name
 * or public email, which is neither unique nor stable, so it must not be an identity key.
 *
 * GitHub: the name header is ALWAYS replaced.
 *   - Stable id = the `nameidentifier` claim of the sidecar-set `x-ms-client-principal`
 *     (GitHub's numeric user id), else the sidecar-set `x-ms-client-principal-id`.
 *   - Name = the IDENTITY_MAP entry for `github:<id>` (an explicit, admin-held map onto the
 *     user's legacy principal name, so existing data/admin/tier entries keep working),
 *     else `github-<id>`: a fresh namespaced id no display name or email can produce.
 *   - No usable stable id → the name header is removed (anonymous) — fail closed.
 *   This also fixes the 2026-10-21 regression where the name header is absent for GitHub
 *   accounts with no public name/email (TL p/806#48): those users now get `github-<id>`.
 *
 * AAD: the name header is ALWAYS replaced too (t/4326 C4 — PI decision "aad a", t/4326#27).
 * Unlike GitHub, there is no non-spoofable fallback header; the `-name`/`preferred_username`
 * claim is never trusted as a key, because the sidecar's AAD issuer is multi-tenant `common`
 * (any tenant plus personal MSA accounts) and the name/email claim collides with the same
 * `@→-at-`/`.→-` namespace Google uses.
 *   - Stable id = `tid` (tenant id) + `oid` (object id) claims of the sidecar-set
 *     `x-ms-client-principal` — both are required; there is no flat header equivalent to
 *     GitHub's `x-ms-client-principal-id` for these.
 *   - Name = the IDENTITY_MAP entry for `aad:<tid>-<oid>`, else `aad-<tid>-<oid>`.
 *   - Missing/invalid tid or oid → the name header is removed (anonymous) — fail closed.
 *
 * Google: the name is the provider-verified email; unchanged (deferred per the SO, t/4326#19
 * — Google's email claim is verified, unlike AAD's under a multi-tenant common issuer). If
 * missing, it is filled from the same source the header carries (the name_typ claim), else
 * the email claim.
 *
 * Trust: x-ms-* headers are only consulted when WEBSITE_AUTH_ENABLED is on, where the Easy
 * Auth sidecar strips client-supplied x-ms-* headers and sets its own (S9, t/848).
 */
import type { IncomingMessage } from 'http';
import { log } from './logger.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import { isStagingIdentity } from './config.js';

const NAME_HEADER = 'x-ms-client-principal-name';
const PRINCIPAL_HEADER = 'x-ms-client-principal';
const ID_HEADER = 'x-ms-client-principal-id';
const IDP_HEADER = 'x-ms-client-principal-idp';

const NAMEIDENTIFIER_CLAIM = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier';
const DEFAULT_NAME_CLAIM = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name';
const EMAIL_CLAIM = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress';
// Standard Microsoft identity platform claim URIs (t/4326 C4). Not yet empirically
// confirmed against the live sidecar — same open item as C1 for GitHub's nameidentifier
// claim. Verify on the PI's next Microsoft sign-in (t/4326#27) and correct here if wrong;
// a wrong claim name fails closed (anonymous), never silently open.
const TENANT_ID_CLAIM = 'http://schemas.microsoft.com/identity/claims/tenantid';
const OBJECT_ID_CLAIM = 'http://schemas.microsoft.com/identity/claims/objectidentifier';

/** A stable id becomes part of a storage directory name: keep it to a safe charset. */
const STABLE_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

interface PrincipalClaim { typ?: unknown; val?: unknown }
interface ClientPrincipal { auth_typ?: unknown; name_typ?: unknown; claims?: unknown }

function headerString(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  return ((Array.isArray(v) ? v[0] : v) ?? '').trim();
}

function claimValue(claims: PrincipalClaim[], typ: string): string {
  for (const c of claims) {
    if (c && c.typ === typ && typeof c.val === 'string' && c.val.trim()) return c.val.trim();
  }
  return '';
}

interface DecodedPrincipal { ok: boolean; claims: PrincipalClaim[]; nameTyp: string; claimTypes: string[] }

function decodePrincipal(encoded: string): DecodedPrincipal {
  if (!encoded) return { ok: false, claims: [], nameTyp: DEFAULT_NAME_CLAIM, claimTypes: [] };
  let principal: ClientPrincipal;
  try {
    principal = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as ClientPrincipal;
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'principal-name', level: 'warn',
      message: 'x-ms-client-principal could not be decoded',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { ok: false, claims: [], nameTyp: DEFAULT_NAME_CLAIM, claimTypes: [] };
  }
  const claims = Array.isArray(principal?.claims) ? (principal.claims as PrincipalClaim[]) : [];
  const nameTyp = typeof principal?.name_typ === 'string' && principal.name_typ ? principal.name_typ : DEFAULT_NAME_CLAIM;
  // Claim TYPES only (never values) — for logging what the sidecar sends.
  const claimTypes = [...new Set(claims.map(c => (c && typeof c.typ === 'string' ? c.typ : '?')))].sort();
  return { ok: true, claims, nameTyp, claimTypes };
}

/**
 * Parse IDENTITY_MAP: `<idp>:<stableId>=<legacy principal name>,…` — `github:<id>` or
 * `aad:<tid>-<oid>`. Deploy-time, static, admin-held (like READ_ONLY_PRINCIPALS).
 * Malformed entries are skipped with a WARN.
 */
export function parseIdentityMap(raw: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of (raw ?? '').split(',')) {
    const e = entry.trim();
    if (!e) continue;
    const eq = e.indexOf('=');
    const key = eq > 0 ? e.slice(0, eq).trim().toLowerCase() : '';
    const name = eq > 0 ? e.slice(eq + 1).trim() : '';
    const m = /^([a-z]+):(.+)$/.exec(key);
    if (!m || !STABLE_ID_RE.test(m[2]) || !name) {
      log.security.warn({ component: 'principal-name', reason: 'bad_identity_map_entry' },
        'IDENTITY_MAP entry ignored: expected <idp>:<stableId>=<legacy principal name>');
      continue;
    }
    map.set(key, name);
  }
  return map;
}

let identityMap: Map<string, string> | null = null;
function getIdentityMap(): Map<string, string> {
  if (!identityMap) identityMap = parseIdentityMap(process.env.IDENTITY_MAP);
  return identityMap;
}

/** Number of parsed IDENTITY_MAP entries — for the t/4505 boot WARN's "map is empty" flag. */
export function identityMapSize(): number {
  return getIdentityMap().size;
}

// Same shape canonicalizeGithub/canonicalizeAad produce with no IDENTITY_MAP entry —
// `${idp}-${stableId}`, where stableId is STABLE_ID_RE's charset, already lowercased.
const GITHUB_SELF_PRODUCED_RE = /^github-[A-Za-z0-9_-]{1,128}$/;
const AAD_SELF_PRODUCED_RE = /^aad-[A-Za-z0-9_-]{1,128}$/;

/**
 * t/4505: whether some `idp` sign-in, under the CURRENT IDENTITY_MAP, can produce `name` as
 * the canonical x-ms-client-principal-name. Mirrors canonicalizeGithub/canonicalizeAad's two
 * sources (the self-produced `${idp}-<stableId>` shape, or an IDENTITY_MAP entry for that idp
 * whose value is `name`) exactly, so the reachability check used by the boot WARN can never
 * drift from the canonicalization it's auditing — this IS that rule, not a copy of it.
 */
export function canProducePrincipal(idp: 'github' | 'aad', name: string): boolean {
  if (!name) return false;
  const selfProduced = idp === 'github' ? GITHUB_SELF_PRODUCED_RE : AAD_SELF_PRODUCED_RE;
  if (selfProduced.test(name)) return true;
  const prefix = `${idp}:`;
  for (const [key, mapped] of getIdentityMap()) {
    if (key.startsWith(prefix) && mapped === name) return true;
  }
  return false;
}

// t/47: the shapes real providers send. GitHub's nameidentifier is the numeric user id (never
// the login; prod's working admin entry is github:6188114); AAD's tid and oid are both GUIDs.
const GITHUB_REAL_ID_RE = /^\d{1,20}$/;
const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const AAD_REAL_ID_RE = new RegExp(`^${GUID}-${GUID}$`);
// t/1171: Google's OIDC `sub` is a numeric string (21 digits in practice); an email can never match.
const GOOGLE_REAL_ID_RE = /^\d{10,32}$/;

/**
 * t/43: whether some sign-in can record `stableId` as its UserContext.stableId. Mirrors the
 * keys canonicalizeGithub/canonicalizeAad set: `github:<id>` or `aad:<tid>-<oid>`, lowercased.
 * t/47: the id must also have the shape the provider actually sends (numeric GitHub user id,
 * `<tenant-guid>-<object-guid>`), so `github:<login>` or `aad:<oid>` alone read as unreachable.
 * t/1171: Google records `google:<sub>` (the immutable OIDC subject, never the email). Other idps never record a stableId (fillMissingName).
 */
export function canProduceStableId(stableId: string): boolean {
  const m = /^(github|aad|google):(.+)$/.exec(stableId.toLowerCase());
  if (!m || !STABLE_ID_RE.test(m[2])) return false;
  const shape = m[1] === 'github' ? GITHUB_REAL_ID_RE : m[1] === 'aad' ? AAD_REAL_ID_RE : GOOGLE_REAL_ID_RE;
  return shape.test(m[2]);
}

const warned = new Set<string>();
function warnOnce(key: string, fields: Record<string, unknown>, message: string): void {
  if (warned.has(key)) return;
  warned.add(key);
  log.security.warn({ component: 'principal-name', ...fields }, message);
}

/** Test-only: reset the once-per-process WARN dedupe and the cached IDENTITY_MAP. */
export function _resetPrincipalNameForTest(): void { warned.clear(); identityMap = null; }

/**
 * t/4540: the literal IDENTITY_MAP key (e.g. `aad:tenant-1-obj-1`) this request's own
 * (idp, stable id) resolved against, set only by canonicalizeGithub/canonicalizeAad at the
 * exact point their own `getIdentityMap().get(...)` lookup hits. A WeakMap keyed on the live
 * request object, NOT a header: a header is client-writable and its safety would depend on an
 * unconditional clear running on every current and future code path (rejected design, t/4540
 * TL review). This is never client-visible or client-settable — there's nothing to forge.
 * Absence (never set) is the safe default for checkProviderBinding's caller: no override.
 */
const identityMapKeyByRequest = new WeakMap<IncomingMessage, string>();

/** t/4540: read-only accessor for checkProviderBinding's caller. `undefined` unless THIS
 *  request's own (idp, stable id) resolved via an IDENTITY_MAP entry. */
export function getIdentityMapKey(req: IncomingMessage): string | undefined {
  return identityMapKeyByRequest.get(req);
}

/**
 * t/4706: stable identity key for GitHub and AAD (format: `github:<id>` or `aad:<tid>-<oid>`),
 * recorded by canonicalizeGithub/canonicalizeAad whenever a valid stable id is extracted.
 * A WeakMap keyed on the live request object (same safety model as identityMapKeyByRequest):
 * absence means no authenticated stable id for this request (anon or unknown idp).
 */
const stableIdByRequest = new WeakMap<IncomingMessage, string>();

/** t/4706: read-only accessor for UserContext.stableId. Returns `undefined` unless the
 *  request has an authenticated principal with a recordable stable id (GitHub or AAD). */
export function getRequestStableId(req: IncomingMessage): string | undefined {
  return stableIdByRequest.get(req);
}

/** Test-only: reset the stableIdByRequest WeakMap. */
export function _resetRequestStableIdForTest(): void {
  // WeakMaps can't be cleared; this is a no-op placeholder for test symmetry with
  // _resetPrincipalNameForTest. Tests should create fresh request objects instead.
}

/** GitHub: replace the (user-editable) name with a stable-id-derived canonical name. */
function canonicalizeGithub(req: IncomingMessage, decoded: DecodedPrincipal): void {
  const claimId = claimValue(decoded.claims, NAMEIDENTIFIER_CLAIM);
  const headerId = headerString(req, ID_HEADER);
  const stableId = claimId || headerId;
  if (claimId && headerId && claimId !== headerId) {
    warnOnce('github|id_mismatch', { idp: 'github', reason: 'id_mismatch' },
      'GitHub nameidentifier claim and x-ms-client-principal-id differ; using the claim');
  }
  if (!stableId || !STABLE_ID_RE.test(stableId)) {
    delete req.headers[NAME_HEADER];
    warnOnce('github|no_stable_id', { idp: 'github', reason: stableId ? 'bad_stable_id' : 'no_stable_id', claimTypes: decoded.claimTypes },
      'GitHub principal has no usable stable id; request treated as anonymous');
    return;
  }
  const key = `github:${stableId.toLowerCase()}`;
  stableIdByRequest.set(req, key); // t/4706: record the stable id for UserContext
  const mapped = getIdentityMap().get(key);
  if (mapped) identityMapKeyByRequest.set(req, key); // t/4540: this request's own map hit, for checkProviderBinding
  req.headers[NAME_HEADER] = mapped ?? `github-${stableId.toLowerCase()}`;
}

/**
 * AAD: replace the name with a tid+oid-derived canonical name (t/4326 C4). Never falls
 * back to the name/email claim — unlike GitHub there's no flat non-spoofable header, so a
 * missing/invalid tid or oid fails closed (anonymous) rather than degrading to a trusted
 * fallback that doesn't exist.
 */
function canonicalizeAad(req: IncomingMessage, decoded: DecodedPrincipal): void {
  const tid = claimValue(decoded.claims, TENANT_ID_CLAIM);
  const oid = claimValue(decoded.claims, OBJECT_ID_CLAIM);
  if (!tid || !oid) {
    delete req.headers[NAME_HEADER];
    warnOnce('aad|no_stable_id', { idp: 'aad', reason: 'no_stable_id', claimTypes: decoded.claimTypes },
      'AAD principal has no usable tid+oid; request treated as anonymous');
    return;
  }
  const stableId = `${tid}-${oid}`.toLowerCase();
  if (!STABLE_ID_RE.test(stableId)) {
    delete req.headers[NAME_HEADER];
    warnOnce('aad|bad_stable_id', { idp: 'aad', reason: 'bad_stable_id' },
      'AAD tid/oid outside safe charset; request treated as anonymous');
    return;
  }
  const key = `aad:${stableId}`;
  stableIdByRequest.set(req, key); // t/4706: record the stable id for UserContext
  const mapped = getIdentityMap().get(key);
  if (mapped) identityMapKeyByRequest.set(req, key); // t/4540: this request's own map hit, for checkProviderBinding
  req.headers[NAME_HEADER] = mapped ?? `aad-${stableId}`;
}

/**
 * t/1171: Google records its immutable OIDC subject as the stable id (`google:<sub>`) so ADMIN_USERS can name a Google account.
 * ONLY the stable id is set: the name header, and so every storage id, is untouched (deriveStorageUserId stays as it is; changing it
 * would orphan existing Google users' data). Fails closed: a missing, non-numeric (an email) or disagreeing id records no stable id,
 * so the sign-in is simply never admin. The claim and the platform header must agree when both are present.
 */
function recordGoogleStableId(req: IncomingMessage, decoded: DecodedPrincipal): void {
  const claimId = claimValue(decoded.claims, NAMEIDENTIFIER_CLAIM);
  const headerId = headerString(req, ID_HEADER);
  if (claimId && headerId && claimId !== headerId) {
    warnOnce('google|id_mismatch', { idp: 'google', reason: 'id_mismatch' },
      'Google nameidentifier claim and x-ms-client-principal-id differ; no stable id recorded (never admin)');
    return;
  }
  const sub = claimId || headerId;
  if (!sub || !GOOGLE_REAL_ID_RE.test(sub) || !STABLE_ID_RE.test(sub)) {
    warnOnce('google|no_stable_id', { idp: 'google', reason: sub ? 'bad_stable_id' : 'no_stable_id', claimTypes: decoded.claimTypes },
      'Google principal has no usable numeric subject; no stable id recorded (never admin)');
    return;
  }
  stableIdByRequest.set(req, `google:${sub}`);
}

/** Non-GitHub/non-AAD: keep the provider-verified name; fill it from the claims only if missing. */
function fillMissingName(req: IncomingMessage, idp: string, decoded: DecodedPrincipal): void {
  if (headerString(req, NAME_HEADER) || !decoded.ok) return;
  const name = claimValue(decoded.claims, decoded.nameTyp) || claimValue(decoded.claims, EMAIL_CLAIM);
  warnOnce(`${idp || '?'}|fill|${name ? 'ok' : 'none'}`, { idp: idp || null, derived: !!name, claimTypes: decoded.claimTypes },
    name
      ? 'x-ms-client-principal-name missing; filled from x-ms-client-principal claims'
      : 'x-ms-client-principal-name missing and no usable name claim; request stays anonymous');
  if (name) req.headers[NAME_HEADER] = name;
}

// idps whose provider-verified name is deliberately trusted as-is (SO review, t/4326#19).
// Anything else reaching fillMissingName — a typo, a misconfigured sidecar, a future
// provider never reviewed for this trust decision — is a silent fail-open: the request
// takes the trusted-name path nobody decided it should (t/4326, SO follow-up p/822#3).
const TRUSTED_NAME_IDPS = new Set(['google']);

/** WARN once when an idp reaches the trusted-name fallback path without having been
 *  reviewed for it (t/4326 follow-up, T0: observability only, no behavior change). */
function warnOnUnreviewedIdp(idp: string, claimTypes: string[]): void {
  if (!idp || TRUSTED_NAME_IDPS.has(idp)) return;
  warnOnce(`unreviewed-idp|${idp}`, { idp, reason: 'unreviewed_idp_trusted_name_fallback', claimTypes },
    'Unrecognized idp reached the trusted-name fallback path (fail-open) — never reviewed for this trust decision');
}

/**
 * TEMPORARY (t/4436), STAGING-ONLY, single-account-gated. One-time claim-shape capture
 * for Google sign-ins. deriveStorageUserId's email-based derivation for Google is not
 * injective (t/4436); the fix is a stable-id-keyed canonicalizeGoogle, same shape as
 * GitHub/AAD, but the claim carrying Google's OIDC `sub` hasn't been confirmed against
 * the live sidecar. Revised twice by TL review (p/602#31, p/832#3): an always-on design
 * (closed #3928) logged on every environment including prod; a staging-wide opt-in flag
 * design still touched every staging sign-in. This version:
 *   - gated on isStagingIdentity() — structurally cannot fire on prod;
 *   - gated on CLAIM_SHAPE_DIAG_EMAIL — a staging-only env var holding the PI's one test
 *     account email (jsnover2025@gmail.com, p/832#3). Unset by default. The diagnostic
 *     compares the sign-in's email against it IN MEMORY ONLY — that comparison's result
 *     (and the email itself) never reach the log. Every other Google user's sign-in is
 *     completely untouched (not even a presence check runs for them).
 *   - logs claim TYPE NAMES, their presence, hasStableIdClaim (whether a
 *     nameidentifier-shaped claim exists), and stableIdDistinctFromEmail (whether that
 *     claim's value differs from the sign-in email) — booleans/type names only, never any
 *     value, not even the gate email itself;
 *   - once per process.
 * Remove this function, its call site, and CLAIM_SHAPE_DIAG_EMAIL once the claim shape is
 * captured and canonicalizeGoogle ships — tracked as its own removal ticket (t/4569).
 */
function logGoogleClaimShapeDiag(req: IncomingMessage, decoded: DecodedPrincipal): void {
  if (!isStagingIdentity()) return;
  const targetEmail = (process.env.CLAIM_SHAPE_DIAG_EMAIL ?? '').trim().toLowerCase();
  if (!targetEmail) return;
  const signInEmail = (headerString(req, NAME_HEADER) || claimValue(decoded.claims, EMAIL_CLAIM)).toLowerCase();
  if (!signInEmail || signInEmail !== targetEmail) return;
  const stableIdClaim = claimValue(decoded.claims, NAMEIDENTIFIER_CLAIM);
  const hasStableIdClaim = !!stableIdClaim;
  const stableIdDistinctFromEmail = hasStableIdClaim && stableIdClaim.toLowerCase() !== signInEmail;
  warnOnce('google|claim-shape-diag', { idp: 'google', claimTypes: decoded.claimTypes, nameTyp: decoded.nameTyp, decodedOk: decoded.ok, hasStableIdClaim, stableIdDistinctFromEmail },
    'TEMPORARY (t/4436), staging-only, single-account-gated: Google sign-in claim shape captured for the sub-claim investigation — types/booleans only, never values');
}

/**
 * Set the canonical `x-ms-client-principal-name` on the request. Call once per request,
 * at entry, before anything reads principal headers. No-op unless Easy Auth is on.
 */
export function normalizePrincipalNameHeader(req: IncomingMessage, azureAuthEnabled: boolean): void {
  if (!azureAuthEnabled) return;
  const encoded = headerString(req, PRINCIPAL_HEADER);
  const idp = headerString(req, IDP_HEADER).toLowerCase();
  if (idp === 'github') {
    canonicalizeGithub(req, decodePrincipal(encoded));
    return;
  }
  if (idp === 'aad') {
    canonicalizeAad(req, decodePrincipal(encoded));
    return;
  }
  const decoded = decodePrincipal(encoded);
  warnOnUnreviewedIdp(idp, decoded.claimTypes);
  if (idp === 'google') { logGoogleClaimShapeDiag(req, decoded); recordGoogleStableId(req, decoded); }
  if (!encoded) return;
  fillMissingName(req, idp, decoded);
}
