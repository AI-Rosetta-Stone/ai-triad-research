// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import path from 'path';
import { readFileWithMtime } from './fsCache.js';
import { getStateRoot } from '../config.js';
import { log } from '../logger.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { getConfig as getRuntimeConfig } from '../runtimeConfig.js';
import { OperatorList } from '../storage/operatorListState.js';

// ── Types ──

export type TierLevel = 'platform' | 'byok' | 'anonymous' | 'free';

export interface TierLimits {
  requestsPerMinute: number;
  tokensPerDay: number;
}

export interface ResolvedTier {
  level: TierLevel;
  limits: TierLimits;
  allowedBackends: string[];
  /**
   * Free tier (t/793): the server injects FREE_TIER_GEMINI_KEY and the model is
   * pinned. Absent/undefined for all other tiers. Cost is bounded by
   * tokensPerDay + per-IP rate limits (no char cap — removed in t/812).
   */
  serverProvidedKey?: boolean;
  pinnedModel?: string;
  /**
   * t/4296: orthogonal to `level` (AI quota/backend access) — a read-only user still
   * gets their normal AI tier, but every mutating `/api/*` route rejects them (server.ts
   * enforceReadOnlyGuard). Absent/false for everyone except explicitly configured entries.
   */
  readOnly?: boolean;
}

interface TierDefaults {
  platform: TierLimits & { allowedBackends: string[] };
  byok: TierLimits & { allowedBackends: string[] };
  anonymous: TierLimits & { allowedBackends: string[] };
}

/** The tiers a person can be assigned (the `tier` of a proxy-tiers.json user). t/2174: role records validate `tier:<name>` against this. */
export const ASSIGNABLE_TIER_NAMES = ['platform', 'byok'] as const;

interface TierUserEntry {
  name: string;
  emails?: string[];
  github?: string;
  tier: (typeof ASSIGNABLE_TIER_NAMES)[number];
  overrides?: Partial<TierLimits>;
  /** t/4296: see ResolvedTier.readOnly. */
  readOnly?: boolean;
}

interface TierConfig {
  defaults: TierDefaults;
  users: TierUserEntry[];
}

// t/929: default tier limits now come from runtime-config (getConfig().tiers).
// proxy-tiers.json still supplies per-user entries + an optional `defaults` override.
function tierDefaults(): TierDefaults {
  const t = getRuntimeConfig().tiers;
  return {
    platform:  { requestsPerMinute: t.platform.requestsPerMinute,  tokensPerDay: t.platform.tokensPerDay,  allowedBackends: [...t.platform.allowedBackends] },
    byok:      { requestsPerMinute: t.byok.requestsPerMinute,      tokensPerDay: t.byok.tokensPerDay,      allowedBackends: [...t.byok.allowedBackends] },
    anonymous: { requestsPerMinute: t.anonymous.requestsPerMinute, tokensPerDay: t.anonymous.tokensPerDay, allowedBackends: [...t.anonymous.allowedBackends] },
  };
}

function defaultTierConfig(): TierConfig {
  return { defaults: tierDefaults(), users: [] };
}

/**
 * proxy-tiers.json text, decoded exactly as the loader always has (t/2457): `JSON.parse`, then the file's `defaults` spread over
 * `baseDefaults()` (called first, as before) and `users` or []. Throws what the loader catches: a SyntaxError for text that is not
 * JSON, a TypeError for JSON `null`.
 */
function decodeTierConfig(text: string, baseDefaults: () => TierDefaults): TierConfig {
  const data = JSON.parse(text) as Partial<TierConfig>;
  return {
    defaults: { ...baseDefaults(), ...data.defaults },
    users: data.users ?? [],
  };
}

/**
 * Pure check of a proxy-tiers.json text (t/2456: the operator validator runs the server's own parser). It is the decode the loader
 * uses, with no runtime-config defaults, so the text is `ok` exactly when the loader would accept the file. `entries` is the number
 * of user entries (0 when `users` is absent or not an array, which the loader also accepts). Refusal `code`: `not-json` or `shape`.
 * No fs, no logging.
 */
export function parseProxyTiers(text: string): { ok: true; entries: number } | { ok: false; code: string } {
  try {
    const { users } = decodeTierConfig(text, () => ({}) as TierDefaults);
    return { ok: true, entries: Array.isArray(users) ? users.length : 0 };
  } catch (err) {
    /* telemetry — silent by design: a pure parser (t/2456) never logs; the caller reports the code */
    return { ok: false, code: err instanceof SyntaxError ? 'not-json' : 'shape' };
  }
}

// ── Config loading with cache ──

let _cache: TierConfig | null = null;
let _cacheMtime = 0;

function loadTierConfig(): TierConfig {
  const candidates = [
    // t/625 (t/617 B): per-deployment config comes from the state root. On prod that IS the data root (no change);
    // on staging it is staging's own share, never prod's grounding data.
    path.join(getStateRoot(), 'proxy-tiers.json'),
  ];
  for (const p of candidates) {
    try {
      const { content, mtimeMs } = readFileWithMtime(p, _cache ? _cacheMtime : undefined);
      if (content === null) return _cache ?? defaultTierConfig();
      _cache = decodeTierConfig(content, tierDefaults);
      _cacheMtime = mtimeMs;
      log.server.debug({ count: _cache.users.length, path: p }, 'Loaded tier entries');
      return _cache;
    } catch (err) {
      // ENOENT is expected (no override file → built-in defaults). A malformed
      // proxy-tiers.json, however, silently demotes EVERY user to anonymous
      // limits, so surface that loudly.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.server.warn(
          { component: 'proxy-tiers', path: p, err: (err as Error).message },
          'Tier config unreadable — falling back to DEFAULT_CONFIG (all users get anonymous limits)',
        );
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'proxy-tiers', level: 'warn',
          message: 'Tier config load failed — using DEFAULT_CONFIG',
          data: { path: p },
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      }
    }
  }
  return defaultTierConfig();
}

let _lastLoadTime = 0;

/** t/2431: the same file in blob storage, for the phases that compare it (2) or serve it (3+). Configured by storage/siteStateWiring.ts. It keeps its last good copy and reads
 *  the file only if it never had one (Security t/2431#9: a `readOnly` block written to the blob first must not be lifted). The held value is the text, so that the
 *  runtime-config defaults are applied when it is used. */
export const proxyTiersList = new OperatorList<string>({
  store: 'proxy-tiers',
  file: 'proxy-tiers.json',
  decode: (text) => { decodeTierConfig(text, () => ({}) as TierDefaults); return text; },
  keepLastGood: true,
});

function getConfig(): TierConfig {
  return proxyTiersList.current(
    getFileConfig,
    (text) => decodeTierConfig(text, tierDefaults),
    defaultTierConfig,
  );
}

function getFileConfig(): TierConfig {
  const now = Date.now();
  if (now - _lastLoadTime > getRuntimeConfig().cache.defaultTtlMs) {
    _lastLoadTime = now;
    return loadTierConfig();
  }
  return _cache ?? loadTierConfig();
}

// ── Tier resolution ──

function findUser(config: TierConfig, principalName: string, idp: string): TierUserEntry | undefined {
  const name = principalName.toLowerCase();
  for (const user of config.users) {
    if (idp === 'github' && user.github && user.github.toLowerCase() === name) return user;
    if (user.emails?.some(e => e.toLowerCase() === name)) return user;
    if (user.name.toLowerCase() === name) return user;
  }
  return undefined;
}

/** Whether `backend` is authorized for the resolved tier (canonical check, t/772). */
export function isBackendAllowed(tier: ResolvedTier, backend: string): boolean {
  return tier.allowedBackends.includes(backend);
}

// Free tier (t/793): keyless web users get limited Gemini access via a
// server-provided key — but only when FREE_TIER_GEMINI_KEY is configured (set by
// the deployment, t/795). Without it, keyless users stay 'anonymous' (no AI), so
// this is inert until deliberately deployed. Pinned to a cheap model with tight
// per-IP limits to bound cost/abuse.
function freeTierBase(): ResolvedTier {
  const f = getRuntimeConfig().tiers.free;
  return {
    level: 'free',
    limits: { requestsPerMinute: f.requestsPerMinute, tokensPerDay: f.tokensPerDay },
    allowedBackends: [...f.allowedBackends],
    serverProvidedKey: true,
    pinnedModel: f.pinnedModel,
  };
}

/**
 * Parse FREE_TIER_GEMINI_KEY into a key list (t/846). Accepts a single key or a
 * comma-separated list (`key1,key2,key3`) to round-robin across server-provided
 * keys. Trims blanks; an unset/blank value yields [].
 */
export function parseFreeTierKeys(raw: string | undefined): string[] {
  return (raw ?? '').split(',').map(k => k.trim()).filter(Boolean);
}

/** Whether the server-provided free tier is configured (≥1 FREE_TIER_GEMINI_KEY). */
export function freeTierEnabled(): boolean {
  return parseFreeTierKeys(process.env.FREE_TIER_GEMINI_KEY).length > 0;
}

/** t/4486: a diagnostics/count-only read of the pool size — NOT for key injection. Routes that
 *  log `freeKeyCount` for a fallback/overflow record use this instead of reading
 *  `process.env.FREE_TIER_GEMINI_KEY` directly, so the sole-reader test (freePoolKeyAccess.ts)
 *  only has to allowlist this module, not every call site that merely counts. */
export function freeTierKeyCount(): number {
  return parseFreeTierKeys(process.env.FREE_TIER_GEMINI_KEY).length;
}

/**
 * t/945: a BYOK user with no key for the requested backend falls back to the
 * free-tier Gemini pool — so a Claude-only user isn't 422'd on the Gemini-pinned
 * helper stages (BRIEF/CITE). PURE decision only — whether the fallback applies —
 * with NO env read: it does NOT return a key (t/4486#4, TL review — the previous
 * version read `process.env.FREE_TIER_GEMINI_KEY` directly here, a fourth bypass
 * of the free-pool geo gate that the per-file sole-reader allowlist couldn't see).
 * The caller, on `true`, fetches the actual key(s) through
 * `ai/freePoolKeyAccess.ts`'s `getFreePoolKeys` — the same geo-gated accessor the
 * free tier itself uses — so a BYOK fallback is checked exactly like free-tier
 * traffic. Per-user rate limiting still bounds usage (the caller keys on the
 * principal).
 */
export function byokGeminiFallbackApplies(
  tierLevel: TierLevel,
  backend: string,
  currentKey: string | string[] | undefined,
): boolean {
  const haveKey = (typeof currentKey === 'string' && currentKey.length > 0)
    || (Array.isArray(currentKey) && currentKey.length > 0);
  return !haveKey && tierLevel === 'byok' && backend === 'gemini';
}

/** Per-Gemini-key free-tier RPM — single source of truth (also used by keyRotator.ts).
 * t/3111: reverted 24→12. The t/3104 raise to 24 was sized against a *paid* Tier-2 key
 * (10k RPM ceiling), which was the wrong shape — the anon pool should be FREE keys as
 * primary with a single paid key as overflow-only fallback (generateWithPaidFallback,
 * t/948). On a real free key the upstream ceiling is P_free≈15 RPM (firm, AI Studio),
 * so 24 (> 0.8·P=12) would trip an UPSTREAM Gemini 429. 12 = 0.8·15 stays safe, and the
 * debate's ~20/min burst is cleared by POOL SIZE: with K=2 free keys, front-door =
 * min(12×2, 30) = 24 ≥ 1.2·T. The paid fallback catches rare >24 bursts. (TL-locked
 * V=12/K=2, p/542.) Scale to a 3rd free key only if the paid-overflow alert (t/3110)
 * shows frequent paid hits — data-driven, not now. */
export const FREE_TIER_RPM_PER_KEY = 12;

/**
 * Per-IP RPM for LOCAL embedding + NLI ops (ONNX / Python encoder — zero Gemini quota).
 * Separate from the API RPM bucket so generate rate-limits don't block local compute.
 * Generous (10× API limit) but bounded to prevent CPU-abuse from anon burst (t/3061).
 */
export const LOCAL_EMBED_RPM_PER_IP = 60;

/** t/1026: per-principal RPM for the same local embedding + NLI ops when the caller is NOT free tier. These routes left the
 *  generic write limiter (writeRateLimit.ts), so this bucket is the bound that keeps a signed-in caller from unlimited CPU use.
 *  A debate bursts a few dozen calls a minute; 300 leaves headroom and still bounds abuse. */
export const LOCAL_EMBED_RPM_PER_USER = 300;

/**
 * Free-tier per-minute request budget scaled by the key-pool size (t/906): each
 * Gemini key carries its own FREE_TIER_RPM_PER_KEY RPM and the rotator spreads
 * load across them, so the server limit is FREE_TIER_RPM_PER_KEY × keyCount,
 * capped at 30 to bound abuse.
 */
export function scaledFreeTierRpm(keyCount: number): number {
  return Math.min(FREE_TIER_RPM_PER_KEY * Math.max(0, keyCount), 30);
}

export function resolveTier(principalName: string, idp: string): ResolvedTier {
  const config = getConfig();

  if (!principalName || principalName === '_local') {
    // Keyless web users (no principal) get the free tier when it's configured;
    // local single-user (_local) and the no-key fallback stay 'anonymous'.
    if (!principalName && freeTierEnabled()) {
      // t/906: each free-tier Gemini key carries its own 6 RPM at Gemini and the
      // rotator (t/846) spreads load across the pool — so scale the server-side
      // limit with the key count instead of the hardcoded 6 (capped to bound abuse).
      const rpm = scaledFreeTierRpm(freeTierKeyCount());
      const base = freeTierBase();
      return { ...base, limits: { ...base.limits, requestsPerMinute: rpm } };
    }
    const d = config.defaults.anonymous;
    return { level: 'anonymous', limits: { requestsPerMinute: d.requestsPerMinute, tokensPerDay: d.tokensPerDay }, allowedBackends: d.allowedBackends };
  }

  const user = findUser(config, principalName, idp);
  const level: TierLevel = user?.tier ?? 'byok';
  const d = config.defaults[level];
  return {
    level,
    limits: {
      requestsPerMinute: user?.overrides?.requestsPerMinute ?? d.requestsPerMinute,
      tokensPerDay: user?.overrides?.tokensPerDay ?? d.tokensPerDay,
    },
    allowedBackends: d.allowedBackends,
    readOnly: user?.readOnly ?? false,
  };
}
