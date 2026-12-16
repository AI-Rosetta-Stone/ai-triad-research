// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * GitHub App installation-token minting for Phase-2 sync.
 *
 * Three credential modes, tried in order:
 *
 *   1. GITHUB_APP_ID + GITHUB_APP_INSTALLATION_ID + (GITHUB_APP_PRIVATE_KEY
 *      inline, or GITHUB_APP_PRIVATE_KEY_SECRET_NAME fetched from Key Vault).
 *      Produces a short-lived installation token (~1 h). Preferred for prod —
 *      commits are attributed to the app bot, web-user email is in the
 *      `author` trailer.
 *
 *   2. GITHUB_TOKEN (personal access token or fine-grained token). Dev/test
 *      convenience. Commits are attributed to the token owner.
 *
 *   3. No credentials set → `getCredentials()` returns null. Callers render
 *      a disabled UI state; endpoints 503 with a clear message.
 *
 * JWT signing uses Node's built-in crypto — no `jsonwebtoken` dependency.
 * HTTP uses the built-in `fetch` (Node 20+).
 */

import crypto from 'crypto';
import { createRequire } from 'module';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getCurrentUserId } from './userContext.js';
import { STORAGE_MODE } from '../config.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { SiteTopicSchema, type SiteTopic } from '../../../../lib/topic/siteTopics.js';
import type { TopicRegistry } from '../topicRegistry.js';

const require = createRequire(import.meta.url);

const GITHUB_API = 'https://api.github.com';
const USER_AGENT = 'ai-triad-taxonomy-editor';

/** t/653: true on the staging Container App (the platform-set name ends in "-staging"; same test as stagingBootGuard). */
function isStagingContainer(): boolean {
  return /-staging$/.test((process.env.CONTAINER_APP_NAME ?? '').trim());
}

// Refresh installation tokens 5 min before they expire so in-flight
// operations never race the expiry clock.
const EXPIRY_SAFETY_MARGIN_MS = 5 * 60 * 1000;

export interface SyncCredentials {
  /** "owner/repo" e.g. "AI-Rosetta-Stone/ai-triad-data" */
  repo: string;
  /** Bearer token for `https://x-access-token:<token>@github.com/...` git pushes */
  token: string;
  /** "app" = installation token; "pat" = user PAT. Purely informational. */
  mode: 'app' | 'pat';
}

// ── Private-key sourcing ──

/**
 * A memoised loader for one App's private key: inline PEM from `inlineEnv` first, else the Key Vault secret named by
 * `secretNameEnv` (via AZURE_KEYVAULT_URL). Each App gets its OWN loader and cache, so the data App and the read-only
 * sources App never share a key or module state (t/2041).
 */
function makePrivateKeyLoader(inlineEnv: string, secretNameEnv: string): () => Promise<string | null> {
  let cached: string | null = null;
  return async function loadPrivateKey(): Promise<string | null> {
    if (cached) return cached;

    const inline = process.env[inlineEnv];
    if (inline && inline.trim()) {
      cached = normalisePem(inline);
      return cached;
    }

    const vaultUrl = process.env.AZURE_KEYVAULT_URL;
    const secretName = process.env[secretNameEnv];
    if (vaultUrl && secretName) {
      try {

        const { SecretClient } = await import('@azure/keyvault-secrets');
        const identity = await import('@azure/identity');

        const credential = process.env.NODE_ENV === 'production'
          ? new identity.ManagedIdentityCredential()
          : new identity.DefaultAzureCredential();
        const client = new SecretClient(vaultUrl, credential);
        const resp = await client.getSecret(secretName);
        if (resp?.value) {
          cached = normalisePem(resp.value);
          return cached;
        }
      } catch (err) {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'github-auth',
          level: 'error',
          message: 'Operation failed',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        log.auth.warn({ err }, 'Failed to load private key from Key Vault');
      }
    }

    return null;
  };
}

const loadDataAppPrivateKey = makePrivateKeyLoader('GITHUB_APP_PRIVATE_KEY', 'GITHUB_APP_PRIVATE_KEY_SECRET_NAME');

/** Strip surrounding quotes, unescape `\n` from env-style single-line PEMs. */
function normalisePem(raw: string): string {
  let s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  if (s.includes('\\n') && !s.includes('\n')) s = s.replace(/\\n/g, '\n');
  return s;
}

// ── JWT (RS256) ──

function b64urlEncode(input: Buffer | string): string {
  return (Buffer.isBuffer(input) ? input : Buffer.from(input))
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function mintJwt(appId: string, privateKey: string): string {
  const now = Math.floor(Date.now() / 1000);
  // GitHub requires iat ≤ now and exp ≤ iat + 600. We give ourselves a 60s
  // skew on iat and a 9-minute window on exp.
  const header = { alg: 'RS256', typ: 'JWT' };
  const payload = { iat: now - 60, exp: now + 9 * 60, iss: appId };

  const unsigned = `${b64urlEncode(JSON.stringify(header))}.${b64urlEncode(JSON.stringify(payload))}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const sig = signer.sign(privateKey);
  return `${unsigned}.${b64urlEncode(sig)}`;
}

// ── Installation-token minting ──

export interface InstallationTokenMinterConfig {
  appId: string;
  installationId: string;
  loadPrivateKey: () => Promise<string | null>;
  /** Repository NAMES (no owner) the token is narrowed to. Absent: the installation's full set (the data App). */
  repositories?: string[];
  /** The owner those repositories must belong to: a minted token listing a repository under another owner is refused. */
  owner?: string;
  /** Permissions the token is narrowed to. Only 'read' is admitted by the type, so a write grant cannot be requested. */
  permissions?: Record<string, 'read'>;
  /** Permissions the token is narrowed to when the App must WRITE (the per-topic data token). Explicit and minimal: the request names exactly these and the
   *  response is checked so no key outside them, and no 'write' where only 'read' was asked, comes back. Mutually exclusive with `permissions`. */
  permissionsRw?: Record<string, 'read' | 'write'>;
  now?: () => number;
  fetchImpl?: typeof fetch;
  /** Abort the mint request after this long. Absent: no timeout (the data App's historical behaviour). */
  timeoutMs?: number;
  /** Failure WARNs at most this often (default 60 s); 0 reports every failure (the data App's historical behaviour). */
  warnIntervalMs?: number;
  /** Rethrow a mint error instead of returning null (the data App's historical behaviour only). Default false. */
  throwOnError?: boolean;
  /** Names the App in log lines (never an id or a value). */
  label?: string;
}

export interface InstallationTokenMinter {
  /** A live installation token, or null when the mint is unavailable. Never throws (unless `throwOnError`). */
  getToken(): Promise<string | null>;
  /** Epoch ms when the cached token expires; 0 when none is cached. */
  tokenExpiresAtMs(): number;
}

/**
 * GitHub adds metadata:read to every token; any other key must be one we asked for, and a 'write' grant needs a 'write' ask.
 * Nothing requested means nothing to check (the data App).
 * `requireAll` (the write-capable topic token, t/2309): ALSO every key we asked for must come back at the level we asked. Without it a weaker
 * grant than asked passes here and only fails at first use (the sources App keeps that behaviour: it asks for read only).
 */
function permissionsMatch(asked: Record<string, 'read' | 'write'> | undefined, granted: unknown, requireAll = false): boolean {
  if (!asked) return true;
  if (!granted || typeof granted !== 'object') return false;
  const g = granted as Record<string, unknown>;
  const noWider = Object.entries(g).every(([k, v]) => (v === 'read' || (v === 'write' && asked[k] === 'write')) && (k === 'metadata' || k in asked));
  return noWider && (!requireAll || Object.entries(asked).every(([k, level]) => g[k] === level));
}

/** A repository-narrowed token must list at least one repository, and only ones we asked for. */
function repositoriesMatch(asked: string[] | undefined, granted: unknown, owner?: string): boolean {
  if (!asked) return true;
  if (!Array.isArray(granted) || granted.length === 0) return false;
  const wanted = new Set(asked.map((r) => r.toLowerCase()));
  return granted.every((r) => {
    const o = r && typeof r === 'object' ? (r as { name?: unknown; full_name?: unknown }) : {};
    if (typeof o.name !== 'string' || !wanted.has(o.name.toLowerCase())) return false;
    // An owner was configured: the installation's repository must live under THAT owner (a same-named repo elsewhere is refused).
    return owner === undefined || (typeof o.full_name === 'string' && o.full_name.toLowerCase() === `${owner}/${o.name}`.toLowerCase());
  });
}

export const MINT_WARN_INTERVAL_MS = 60_000;

/**
 * One installation-token minter with its OWN cache: single-flight, refreshed EXPIRY_SAFETY_MARGIN_MS before expiry, held in
 * memory only. When `permissions` / `repositories` are given they go in the request body and the RESPONSE is checked against
 * them (a token that carries more than was asked for is refused, fail closed). Failure logs carry the HTTP status and the
 * label only: never an App id, an installation id, a key or a token.
 */
export function createInstallationTokenMinter(cfg: InstallationTokenMinterConfig): InstallationTokenMinter {
  const now = cfg.now ?? (() => Date.now()); // read the clock at call time: a captured Date.now would ignore fake timers (t/679 test)
  const doFetch = cfg.fetchImpl ?? fetch;
  const label = cfg.label ?? 'github-app';
  const warnInterval = cfg.warnIntervalMs ?? MINT_WARN_INTERVAL_MS;
  if (cfg.permissions && cfg.permissionsRw) {
    // Both would be ambiguous (one used to win silently): refuse at construction, never mint on a guess (t/2309).
    throw new ActionableError({
      goal: 'Create an installation token minter',
      problem: `the minter "${label}" was given both permissions and permissionsRw`,
      location: 'security/githubAppAuth.ts → createInstallationTokenMinter',
      nextSteps: ['Pass exactly one: permissions for a read-only token, permissionsRw for the write-capable topic token.'],
      code: 'minter_permissions_ambiguous',
    });
  }
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string | null> | null = null;
  let lastWarnMs = Number.NEGATIVE_INFINITY;
  let suppressed = 0;

  function warn(reason: string, status?: number): void {
    const t = now();
    if (warnInterval > 0 && t - lastWarnMs < warnInterval) { suppressed++; return; }
    log.auth.warn({ app: label, reason, ...(status !== undefined ? { status } : {}), suppressedSinceLast: suppressed }, 'Installation token mint failed');
    lastWarnMs = t;
    suppressed = 0;
  }

  /** Does the minted token carry exactly what was asked for (nothing wider)? */
  function grantMatches(data: { permissions?: unknown; repositories?: unknown }): boolean {
    return permissionsMatch(cfg.permissions ?? cfg.permissionsRw, data.permissions, cfg.permissionsRw !== undefined) && repositoriesMatch(cfg.repositories, data.repositories, cfg.owner);
  }

  async function mint(): Promise<string | null> {
    const privateKey = await cfg.loadPrivateKey();
    if (!privateKey) {
      warn('no private key available');
      return null;
    }

    const jwt = mintJwt(cfg.appId, privateKey);
    const body: { permissions?: Record<string, 'read' | 'write'>; repositories?: string[] } = {};
    if (cfg.permissions ?? cfg.permissionsRw) body.permissions = cfg.permissions ?? cfg.permissionsRw;
    if (cfg.repositories) body.repositories = cfg.repositories;
    const hasBody = body.permissions !== undefined || body.repositories !== undefined;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${jwt}`,
      'User-Agent': USER_AGENT,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (hasBody) headers['Content-Type'] = 'application/json';
    const res = await doFetch(`${GITHUB_API}/app/installations/${cfg.installationId}/access_tokens`, {
      method: 'POST',
      headers,
      body: hasBody ? JSON.stringify(body) : undefined,
      signal: cfg.timeoutMs ? AbortSignal.timeout(cfg.timeoutMs) : undefined,
    });

    if (!res.ok) {
      // The error body is read and dropped: it is never logged.
      await res.text().catch((err) => {
        getGlobalRecorder()?.record({
          type: 'system.error',
          component: 'github-app-auth',
          level: 'warn',
          message: 'Failed to read installation token error response body',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
        return '';
      });
      warn('mint rejected', res.status);
      return null;
    }

    const data = (await res.json()) as { token: string; expires_at: string; permissions?: unknown; repositories?: unknown };
    if (!grantMatches(data)) {
      warn('minted token is wider than requested (refused)', res.status);
      return null;
    }
    cached = { token: data.token, expiresAt: new Date(data.expires_at).getTime() };
    return data.token;
  }

  return {
    async getToken(): Promise<string | null> {
      if (cached && cached.expiresAt > now() + EXPIRY_SAFETY_MARGIN_MS) return cached.token;
      if (!inflight) {
        inflight = mint().finally(() => { inflight = null; });
      }
      try {
        return await inflight;
      } catch (err) {
        // The data App rethrows exactly as before (its caller records and absorbs it); no new record or line from here.
        const rethrow = cfg.throwOnError === true;
        // Never the error text or stack: a transport error can carry a URL, and nothing here may carry a secret.
        const errName = (err as Error)?.name ?? 'Error';
        if (!rethrow) {
          getGlobalRecorder()?.record({
            type: 'system.error',
            component: 'github-app-auth',
            level: 'warn',
            message: `Installation token mint errored (${label}); returning no token`,
            error: { name: errName, message: 'mint error (text withheld)' },
          });
          warn(`mint error (${errName})`);
        }
        if (rethrow) throw err;
        return null;
      }
    },
    tokenExpiresAtMs(): number {
      return cached?.expiresAt ?? 0;
    },
  };
}

// ── The data App (GITHUB_APP_*): a user of the minter, behaviour unchanged ──

let dataApp: { key: string; minter: InstallationTokenMinter } | null = null;
let warnedPartialDataApp = false;

async function getInstallationToken(): Promise<string | null> {
  const appId = process.env.GITHUB_APP_ID;
  const installationId = process.env.GITHUB_APP_INSTALLATION_ID;
  if (!appId || !installationId) {
    // Exactly one id set is a half-configured App: say so once per process (names the missing variable, never a value). Both unset stays silent.
    if ((appId || installationId) && !warnedPartialDataApp) {
      warnedPartialDataApp = true;
      log.auth.warn({ app: 'data-app', missing: appId ? 'GITHUB_APP_INSTALLATION_ID' : 'GITHUB_APP_ID' }, 'GitHub App is half-configured (one of GITHUB_APP_ID / GITHUB_APP_INSTALLATION_ID is unset): treated as NOT configured, falling through to GITHUB_TOKEN');
    }
    return null;
  }

  const key = `${appId}/${installationId}`;
  if (!dataApp || dataApp.key !== key) {
    dataApp = {
      key,
      minter: createInstallationTokenMinter({
        appId, installationId, loadPrivateKey: loadDataAppPrivateKey,
        label: 'data-app', warnIntervalMs: 0, throwOnError: true,
      }),
    };
  }
  return dataApp.minter.getToken();
}

// ── The read-only sources App (SOURCES_APP_*, t/2041, D-146) ──
//
// A SECOND App with Contents:read on the ai-triad-sources repo only. Its own id, installation, key and cache: it shares no
// state with the data App and never falls back to GITHUB_TOKEN or to the data App's token. It has no credentials-bundle
// path (getCredentials / githubFetch) and no write method: the only thing it can produce is a read token for one repository.

const SOURCES_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** The sources repository is fixed, not per environment (DeployAzure #6788 sets no SOURCES_REPO), so it is a code default. */
export const DEFAULT_SOURCES_REPO = 'AI-Rosetta-Stone/ai-triad-sources';
let warnedMalformedRepo: string | null = null;

/**
 * The sources repository as owner/name: SOURCES_REPO when it is set and well-formed; DEFAULT_SOURCES_REPO only when it is
 * unset or blank; null when it is set but malformed (NOT a silent fall back to the default: a typo must not quietly point
 * the reader at another repository, so the caller treats null as "sources not configured"). One WARN per bad value.
 */
export function getSourcesRepoSlug(): string | null {
  const raw = (process.env.SOURCES_REPO ?? '').trim();
  if (!raw) return DEFAULT_SOURCES_REPO;
  if (SOURCES_REPO_RE.test(raw) && !raw.split('/').some((p) => p === '.' || p === '..')) return raw;
  if (warnedMalformedRepo !== raw) {
    warnedMalformedRepo = raw;
    log.auth.warn({ app: 'sources-app' }, 'SOURCES_REPO is set but is not of the form owner/name; the sources App is treated as NOT configured (no fallback to the default repository)');
  }
  return null;
}
export const SOURCES_MINT_TIMEOUT_MS = 10_000;

const loadSourcesAppPrivateKey = makePrivateKeyLoader('SOURCES_APP_PRIVATE_KEY', 'SOURCES_APP_PRIVATE_KEY_SECRET_NAME');

let sourcesMinter: InstallationTokenMinter | null = null;
const topicMinters = new Map<string, InstallationTokenMinter>(); // t/2162: one minter per app/installation/repository
const warnedTopicCreds = new Set<string>();

/**
 * The read-only sources App's minter, or null when it is unconfigured (SOURCES_APP_ID and SOURCES_APP_INSTALLATION_ID are
 * required; SOURCES_REPO is optional and defaults to DEFAULT_SOURCES_REPO, but a malformed one makes this null; plus a key: SOURCES_APP_PRIVATE_KEY inline for tests and local use,
 * or SOURCES_APP_PRIVATE_KEY_SECRET_NAME with AZURE_KEYVAULT_URL).
 *
 * Memoised on the FIRST SUCCESSFUL configuration and never re-reads the environment: a changed SOURCES_* value, a Key Vault
 * rotation or a new key takes effect only on a container restart (the key is also cached once loaded). While unconfigured it
 * keeps returning null and re-checks the environment on each call.
 */
export function getSourcesTokenMinter(): InstallationTokenMinter | null {
  if (sourcesMinter) return sourcesMinter;
  const appId = (process.env.SOURCES_APP_ID ?? '').trim();
  const installationId = (process.env.SOURCES_APP_INSTALLATION_ID ?? '').trim();
  const repo = getSourcesRepoSlug();
  if (!appId || !installationId || repo === null) return null;
  const hasKeySource = Boolean((process.env.SOURCES_APP_PRIVATE_KEY ?? '').trim())
    || Boolean((process.env.AZURE_KEYVAULT_URL ?? '').trim() && (process.env.SOURCES_APP_PRIVATE_KEY_SECRET_NAME ?? '').trim());
  if (!hasKeySource) return null;
  sourcesMinter = createInstallationTokenMinter({
    appId, installationId, loadPrivateKey: loadSourcesAppPrivateKey,
    repositories: [repo.split('/')[1]],
    owner: repo.split('/')[0],   // the installation's repository must belong to this owner (checked on the minted token)
    permissions: { contents: 'read' },
    timeoutMs: SOURCES_MINT_TIMEOUT_MS,
    label: 'sources-app',
  });
  return sourcesMinter;
}

/** @internal test seam: forget the memoised sources minter (and the data App's). */
export function __resetAppMintersForTest(): void {
  sourcesMinter = null;
  dataApp = null;
  topicMinters.clear();
  warnedTopicCreds.clear();
  warnedPartialDataApp = false;
  warnedMalformedRepo = null;
}

// ── Runtime credential store (set via /api/sync/credentials) ──
//
// t/847: scoped PER USER, keyed by getCurrentUserId(). Previously a single
// process-global PAT meant one user's runtime credential was used for every
// other user's sync/PR/push (confused-deputy / cross-user PAT leak). The map
// keys on the ALS principal: single-user/Electron collapses to one "_local"
// entry (identical to the old behavior), while a multi-user Azure deployment
// isolates each authenticated user's PAT.

interface RuntimeCreds { repo: string | null; token: string | null }
// t/2895: per-user runtime creds deprecated in hosted mode (single-shared-repo; App-install token
// is canonical). Scale-guard marker removed; map retained for filesystem/local-dev mode only.
const runtimeCredsByUser = new Map<string, RuntimeCreds>();

/**
 * Store credentials at runtime (from the UI), scoped to the current user. These
 * take priority over env vars so users can configure credentials without
 * restarting the server.
 */
export function setRuntimeCredentials(repo: string, token: string): void {
  // t/2895: not supported in hosted mode — App-install token is canonical for single-shared-repo.
  if (STORAGE_MODE !== 'filesystem') {
    throw Object.assign(new ActionableError({
      goal: 'Configure per-user GitHub credentials',
      problem: 'Runtime per-user credential override is not supported in hosted mode. All hosted users share the repository configured at deployment time via the GitHub App installation token.',
      location: 'security/githubAppAuth.ts → setRuntimeCredentials',
      nextSteps: [
        'In hosted mode, repository access is managed via the GitHub App installation token — no per-user override is needed.',
        'Contact the deployment administrator to change the shared repository (GITHUB_REPO env var).',
      ],
    }), { statusCode: 409 });
  }
  runtimeCredsByUser.set(getCurrentUserId(), {
    repo: repo && repo.includes('/') ? repo : null,
    token: token && token.trim() ? token.trim() : null,
  });
}

export function clearRuntimeCredentials(): void {
  // t/2895: no-op in hosted mode — map is never populated there.
  if (STORAGE_MODE !== 'filesystem') return;
  runtimeCredsByUser.delete(getCurrentUserId());
}

// ── Public API ──

/** Repo in "owner/repo" form, or null when unset. */
export function getRepoSlug(): string | null {
  // t/2895: hosted mode is single-shared-repo — always use the deployment env var, never the per-user map.
  if (STORAGE_MODE !== 'filesystem') {
    const repo = process.env.GITHUB_REPO;
    return repo && repo.includes('/') ? repo : null;
  }
  const runtimeRepo = runtimeCredsByUser.get(getCurrentUserId())?.repo;
  if (runtimeRepo) return runtimeRepo;
  const repo = process.env.GITHUB_REPO;
  return repo && repo.includes('/') ? repo : null;
}

/**
 * Returns the epoch-ms when the cached installation token expires,
 * or 0 if no token is cached (PAT mode or no credentials).
 * Used by SessionBranchManager to validate >60 s remaining before
 * starting a multi-step batch commit.
 */
export function getTokenExpiryMs(): number {
  return dataApp?.minter.tokenExpiresAtMs() ?? 0;
}

/**
 * t/653 (TL p/102#327): the hosted App → GITHUB_TOKEN fallback changes the write identity, so it is never
 * silent. A staging container never takes it (its writes must go out as the staging App, which the boot
 * guard verifies, t/77): null plus a flight-recorder error. Any other hosted container takes it with a WARN
 * and a flight-recorder event. The token value is never logged.
 */
function hostedPatFallback(repo: string, envPat: string): SyncCredentials | null {
  const appConfigured = Boolean(process.env.GITHUB_APP_ID && process.env.GITHUB_APP_INSTALLATION_ID);
  const reason = appConfigured ? 'GitHub App installation token mint failed' : 'GitHub App not configured';
  if (isStagingContainer()) {
    log.auth.error({ reason, containerAppName: process.env.CONTAINER_APP_NAME }, 'getCredentials: staging refuses the GITHUB_TOKEN fallback; no credentials (fail closed)');
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'github-auth',
      level: 'error',
      message: `getCredentials() refused the GITHUB_TOKEN fallback on a staging container (${reason}); returning null`,
      error: { name: 'StagingPatFallbackRefused', message: reason },
    });
    return null;
  }
  const suppressed = patFallbackWarnDue(reason, Date.now());
  if (suppressed !== null) {
    log.auth.warn({ reason, repo, suppressedSinceLast: suppressed }, 'getCredentials: FALLBACK taken, writing with GITHUB_TOKEN instead of the GitHub App (write identity changes to the token owner)');
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'github-auth',
      level: 'warn',
      message: `getCredentials() fell back from the GitHub App to GITHUB_TOKEN (${reason}); writes go out as the token owner${suppressed > 0 ? `; ${suppressed} more fallback(s) since the last report` : ''}`,
      error: { name: 'PatFallbackTaken', message: reason },
    });
  }
  return { repo, token: envPat, mode: 'pat' };
}

/** t/679: the fallback WARN is loud but bounded (Quality via TL p/102#357). */
export const PAT_FALLBACK_WARN_INTERVAL_MS = 60_000;
let patFallbackWarn: { reason: string; lastMs: number; suppressed: number } | null = null;

/**
 * Whether this fallback should be reported: always on the first, and whenever the reason changes; otherwise at most
 * once per PAT_FALLBACK_WARN_INTERVAL_MS. Returns the number of fallbacks suppressed since the last report when one
 * is due, or null when this one is suppressed (and counted).
 */
function patFallbackWarnDue(reason: string, nowMs: number): number | null {
  const s = patFallbackWarn;
  if (!s || s.reason !== reason || nowMs - s.lastMs >= PAT_FALLBACK_WARN_INTERVAL_MS) {
    const suppressed = s && s.reason === reason ? s.suppressed : 0;
    patFallbackWarn = { reason, lastMs: nowMs, suppressed: 0 };
    return suppressed;
  }
  s.suppressed++;
  return null;
}

/** Test seam: forget the fallback-report state. */
export function resetPatFallbackWarnState(): void {
  patFallbackWarn = null;
}

/**
 * Returns a usable credential bundle, or null when no credentials are
 * configured. Callers should 503 (or render a disabled UI) on null.
 *
 * t/2895: in hosted (non-filesystem) mode the per-user runtime map is never
 * consulted — App-install token → GITHUB_TOKEN env only. A FR error is emitted
 * when all rungs are exhausted so auth failures are diagnosable.
 */
export async function getCredentials(): Promise<SyncCredentials | null> {
  if (STORAGE_MODE !== 'filesystem') {
    // Hosted mode: single-shared-repo. Never consults per-user map (defense-in-depth, t/2895).
    const repo = process.env.GITHUB_REPO ?? null;
    const repoValid = repo != null && repo.includes('/');

    // t/2895: .catch(() => null) — a network blip or JSON parse error in getInstallationToken()
    // must NOT throw out of getCredentials(), bypassing the GITHUB_TOKEN fallback and the
    // Condition-1 FR-error/graceful-null path. Absorb the throw; treat mint failure as null.
    const installToken = await getInstallationToken().catch(() => null);
    if (installToken && repoValid) return { repo: repo!, token: installToken, mode: 'app' };

    const envPat = (process.env.GITHUB_TOKEN ?? '').trim() || null;
    if (envPat && repoValid) return hostedPatFallback(repo!, envPat);

    // All rungs exhausted — emit an observable signal so failures are diagnosable (t/2895 Condition 1).
    const tried: string[] = [];
    if (!installToken) tried.push('GitHub App installation token (GITHUB_APP_ID/INSTALLATION_ID/private key not configured or token mint failed)');
    if (!envPat) tried.push('GITHUB_TOKEN env var (not set)');
    if (!repoValid) tried.push(`GITHUB_REPO env var (${repo == null ? 'not set' : `"${repo}" is not in owner/repo form`})`);
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'github-auth',
      level: 'error',
      message: `getCredentials() resolved to null in hosted mode — credential rungs exhausted: ${tried.join('; ')}`,
      error: { name: 'MissingCredentials', message: tried.join('; ') },
    });
    return null;
  }

  // Filesystem/single-user mode: existing priority order unchanged (t/847).
  const repo = getRepoSlug();
  if (!repo) return null;

  // 1. Runtime PAT (set via UI), scoped to the current user (t/847)
  const runtimeToken = runtimeCredsByUser.get(getCurrentUserId())?.token;
  if (runtimeToken) return { repo, token: runtimeToken, mode: 'pat' };

  // 2. GitHub App installation token
  const installToken = await getInstallationToken();
  if (installToken) return { repo, token: installToken, mode: 'app' };

  // 3. Env var PAT
  const pat = process.env.GITHUB_TOKEN;
  if (pat && pat.trim()) return { repo, token: pat.trim(), mode: 'pat' };

  return null;
}

// ── Per-topic repository credentials (t/2162, ADR-0004 section 4 condition 2) ──

/** What the minter needs of a topic entry: the real SiteTopic fields, nothing else. Extra keys on an entry are ignored. */
export type TopicCredentialSource = Pick<SiteTopic, 'id' | 'repo' | 'installationId'>;

export const TOPIC_CREDENTIALS_MISSING_CODE = 'topic_credentials_missing';
/** The patterns (and length limits) of lib/topic's SiteTopic, reused rather than copied. */
const TOPIC_CREDENTIAL_FIELDS = SiteTopicSchema.pick({ repo: true, installationId: true });
/** The topic token's permissions, explicit and minimal: what githubAPIBackend uses (contents, git data, compare, merges) and pull requests. Nothing else. */
export const TOPIC_TOKEN_PERMISSIONS = { contents: 'write', pull_requests: 'write' } as const;

/**
 * A credential bundle for the repository of ONE topic, or null. Fail closed:
 *  - the token is minted for THAT entry's installation, narrowed to THAT entry's repository and to TOPIC_TOKEN_PERMISSIONS (a token for another
 *    topic's repository cannot come out of this call: the cache key is app + installation + owner + repository and the request names the one repository);
 *  - it never reads GITHUB_REPO or GITHUB_APP_INSTALLATION_ID for an explicit-list entry, never consults the per-user runtime map, and never falls
 *    back to GITHUB_TOKEN or to another topic's installation (a missing field, an invalid field or a failed mint is null, with one ERROR per topic and reason);
 *  - the App identity (GITHUB_APP_ID and its private key) is the site's and is shared; the installation and the repository are the topic's.
 * There is NO flag on the entry that selects the historical ladder: an entry (even one carrying extra keys such as processWide) always gets the narrowed path.
 * The one-entry form derived from today's process-wide settings is served by getCredentialsForDerivedTopic(), which checks the registry itself.
 * An explicit-list desktop site (filesystem mode) gets null here, NOT the runtime PAT of the signed-in user: a per-user PAT is never a topic credential.
 */
export async function getCredentialsFor(topic: TopicCredentialSource): Promise<SyncCredentials | null> {
  const label = JSON.stringify(topic.id);
  const fail = (why: string): null => {
    const warnKey = `${topic.id}|${why}`; // once per topic AND reason: a new reason is a new signal
    if (!warnedTopicCreds.has(warnKey)) {
      warnedTopicCreds.add(warnKey);
      log.auth.error({ topic: topic.id, code: TOPIC_CREDENTIALS_MISSING_CODE }, `getCredentialsFor: topic ${label} has no usable repository credentials (${why}); failing closed, no fallback`);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'github-auth', level: 'error', message: `getCredentialsFor(${label}) returned null: ${why}`, error: { name: 'TopicCredentialsMissing', message: why } });
    }
    return null;
  };
  const fields = TOPIC_CREDENTIAL_FIELDS.safeParse({ repo: topic.repo, installationId: topic.installationId });
  if (!fields.success || !fields.data.repo) return fail('the topic entry has no valid repo');
  if (!fields.data.installationId) return fail('the topic entry has no valid installationId');
  const { repo, installationId } = fields.data;
  const appId = process.env.GITHUB_APP_ID;
  if (!appId) return fail('GITHUB_APP_ID is not set');
  const [owner, name] = repo.split('/') as [string, string];
  const key = `${appId}/${installationId}/${owner}/${name}`.toLowerCase();
  let minter = topicMinters.get(key);
  if (!minter) {
    minter = createInstallationTokenMinter({
      appId, installationId, loadPrivateKey: loadDataAppPrivateKey,
      repositories: [name], owner, permissionsRw: TOPIC_TOKEN_PERMISSIONS, label: `topic-app:${topic.id}`, warnIntervalMs: MINT_WARN_INTERVAL_MS,
    });
    topicMinters.set(key, minter);
  }
  const token = await minter.getToken();
  if (!token) return fail('the installation token could not be minted for the topic repository');
  return { repo, token, mode: 'app' };
}

/**
 * t/2162 (TL review of #7501): the historical ladder (App token, then GITHUB_TOKEN) for the ONE topic derived from process-wide settings.
 * The guard lives HERE, not in the caller: it takes the registry and answers null plus an ERROR unless the registry's list was derived from
 * those settings (`derived === true`) AND names exactly one topic. A site with an explicit list, or with two topics, can never reach the
 * process-wide token through this function. A throw from the registry or from the ladder is null plus an ERROR, never an exception.
 */
export async function getCredentialsForDerivedTopic(registry: Pick<TopicRegistry, 'derived' | 'ids'>): Promise<SyncCredentials | null> {
  const refuse = (why: string, name: string): null => {
    const warnKey = `derived|${why}`;
    if (!warnedTopicCreds.has(warnKey)) {
      warnedTopicCreds.add(warnKey);
      log.auth.error({ code: TOPIC_CREDENTIALS_MISSING_CODE }, `getCredentialsForDerivedTopic: refused (${why}); the process-wide credentials are never handed to an explicit-list site`);
      getGlobalRecorder()?.record({ type: 'system.error', component: 'github-auth', level: 'error', message: `getCredentialsForDerivedTopic refused: ${why}`, error: { name, message: why } });
    }
    return null;
  };
  try {
    const count = registry.ids().length;
    if (registry.derived !== true) return refuse('the topic list is not derived from the process-wide settings', 'DerivedTopicCredentialsRefused');
    if (count !== 1) return refuse(`the site has ${count} topics, not one`, 'DerivedTopicCredentialsRefused');
    return await getCredentials();
  } catch (err) {
    log.auth.error({ code: TOPIC_CREDENTIALS_MISSING_CODE, err: (err as Error)?.name }, 'getCredentialsForDerivedTopic: the registry or the credential ladder threw; failing closed');
    return refuse(`the derived-topic credentials could not be resolved (${(err as Error)?.name ?? 'error'})`, 'DerivedTopicCredentialsError');
  }
}

/**
 * Thin authenticated fetch against api.github.com with the given path
 * (e.g. "/repos/owner/repo/pulls").
 */
export async function githubFetch(
  creds: SyncCredentials,
  pathAndQuery: string,
  init: { method?: string; body?: unknown } = {},
): Promise<{ ok: boolean; status: number; data: unknown; error?: string }> {
  const url = `${GITHUB_API}${pathAndQuery}`;
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${creds.token}`,
    'User-Agent': USER_AGENT,
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method: init.method ?? 'GET',
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });

  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* telemetry — silent by design */ data = text; }

  if (!res.ok) {
    const message = (data && typeof data === 'object' && 'message' in data)
      ? String((data as { message: unknown }).message)
      : text || `HTTP ${res.status}`;
    return { ok: false, status: res.status, data, error: message };
  }
  return { ok: true, status: res.status, data };
}
