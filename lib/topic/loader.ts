// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The topic loader (design t/1943#7 section C and #11): reads `topic.json` through a TopicReader, parses it with the one
 * version policy and returns a TopicContext. It is an OBJECT the app creates and owns, with its state on the object: no
 * module-level cache (ADR-0004 rule 6).
 *
 * Failure order (the hosted server reads the data repository live, so a bad manifest on main must not break a running server):
 *   1. read and valid          -> build the context, remember it as the last good one for that ref.
 *   2. unreachable, or present but invalid / newer major, and a last good context exists
 *                              -> keep serving the LAST GOOD context; warn (once a minute) and count it.
 *   3. cold start (nothing loaded yet), a fallback given, and the MAIN ref: absent or unreachable -> the fallback context, with a
 *                              warn; present but invalid or a newer major -> the fallback context at ERROR, with `degraded` set on
 *                              stats() (t/2054). A bad file on main must not stop the server at its next restart. It recovers on the
 *                              next read after ttlMs. A non-main (author edit) ref, or nothing to fall back to, throws
 *                              ActionableError, code topic_manifest_unavailable: an author editing topic.json must see the error.
 *   4. the built-in default is used only for "never loaded". It is never an "accept any camp" fallback.
 * Concurrent loads of one ref share one in-flight read. A ref other than `mainRef` is read only with `authorEdit: true`.
 */

import { createHash } from 'node:crypto';
import { ActionableError } from '../debate/errors.js';
import { applyCompatFallback, dropUnknownCompatRecords } from './compatRead.js';
import { readPackContent } from './packContent.js';
import { createTopicContext, type TopicContext } from './context.js';
import { parseTopicManifestResult } from './parse.js';
import type { TopicManifest } from './schema.js';
import type { TopicReader } from './reader.js';

export const TOPIC_MANIFEST_FILE = 'topic.json';
export const TOPIC_MANIFEST_UNAVAILABLE = 'topic_manifest_unavailable';

export type TopicWarnLevel = 'warn' | 'error';
export interface TopicLoaderOptions {
  packRoot: string;
  /** Served only for "never loaded" when the manifest is absent or unreachable. The AI wrapper at the app edge passes BUILTIN_AI_MANIFEST. */
  fallback?: TopicManifest;
  warn: (level: TopicWarnLevel, message: string) => void;
  /** Milliseconds; default Date.now. */
  now?: () => number;
  /** How long a loaded context is served before the manifest is read again. Default 60 000. */
  ttlMs?: number;
  /** The ref every caller reads unless it passes authorEdit. Default 'main'. */
  mainRef?: string;
}
export interface TopicLoadOptions { ref?: string; authorEdit?: boolean }
/** Why the built-in is being served instead of the pack's manifest. `code` is the first parse issue code (e.g. pack_format_newer, schema_invalid). */
export interface TopicDegraded { kind: 'invalid' | 'newer_major'; code: string; reason: string }
export interface TopicLoaderStats { reads: number; fallbacks: number; failures: number; lastGoodAgeMs: number | null; degraded: TopicDegraded | null }
export interface TopicLoader {
  load(opts?: TopicLoadOptions): Promise<TopicContext>;
  stats(): Record<string, TopicLoaderStats>;
  resetForTest(): void;
}

interface RefState {
  good?: { ctx: TopicContext; token: string; at: number };
  fallbackCtx?: TopicContext;
  degraded?: TopicDegraded;
  /** The cold-start error, served again until the next check so a bad manifest is not re-read on every request. */
  coldError?: ActionableError;
  nextCheckAt: number;
  inflight?: Promise<TopicContext>;
  lastWarnAt: number;
  stats: { reads: number; fallbacks: number; failures: number };
}

type Outcome =
  | { kind: 'ok'; ctx: TopicContext; token: string }
  | { kind: 'absent' }
  | { kind: 'unreachable'; reason: string }
  | { kind: 'invalid'; reason: string; code: string };

const describe = (out: Exclude<Outcome, { kind: 'ok' }>): string => out.kind === 'absent' ? 'topic.json is absent' : out.kind === 'unreachable' ? `unreachable (${out.reason})` : `invalid (${out.reason})`;

const errText = (e: unknown): string => (e instanceof ActionableError ? e.problem : e instanceof Error ? e.message : String(e)).slice(0, 300);

export function createTopicLoader(reader: TopicReader, opts: TopicLoaderOptions): TopicLoader {
  const now = opts.now ?? Date.now;
  const ttl = opts.ttlMs ?? 60_000;
  const mainRef = opts.mainRef ?? 'main';
  const states = new Map<string, RefState>();
  /** Refs whose compat fallback has been logged: once per process for each ref, not once per load (the loader reads again every ttl; production has no compat until t/2752). */
  const compatFallbackLogged = new Set<string>();
  /** Once per ref and kind for the other compat warnings (a dropped record id; the topic id that matches the fallback's while its camps do not). */
  const compatNoted = new Set<string>();
  const stateOf = (ref: string): RefState => {
    let s = states.get(ref);
    if (!s) { s = { nextCheckAt: 0, lastWarnAt: -Infinity, stats: { reads: 0, fallbacks: 0, failures: 0 } }; states.set(ref, s); }
    return s;
  };

  const warnOnce = (s: RefState, ref: string, level: TopicWarnLevel, message: string): void => {
    if (now() - s.lastWarnAt < 60_000) return;
    s.lastWarnAt = now();
    opts.warn(level, `topic manifest (ref ${ref}): ${message}`);
  };

  async function read(ref: string): Promise<Outcome> {
    let text: string | null;
    try { text = await reader.readText(TOPIC_MANIFEST_FILE, { ref }); } catch (err) { return { kind: 'unreachable', reason: errText(err) }; }
    if (text === null) return { kind: 'absent' };
    let raw: unknown;
    try { raw = JSON.parse(text); } catch (err) { return { kind: 'invalid', reason: `not valid JSON (${errText(err)})`, code: 'manifest_not_object' }; }
    const topicWarn = (level: TopicWarnLevel, message: string): void => opts.warn(level, `topic pack (ref ${ref}): ${message}`);
    const tolerant = dropUnknownCompatRecords(raw);
    if (tolerant.dropped.length > 0 && !compatNoted.has(`${ref}|dropped|${tolerant.dropped.join(',')}`) && compatNoted.add(`${ref}|dropped|${tolerant.dropped.join(',')}`)) topicWarn('warn', `compat record id(s) the platform does not list ignored (${tolerant.dropped.slice(0, 8).map((d) => `"${d.slice(0, 40)}"`).join(', ')})`);
    const parsed = parseTopicManifestResult(tolerant.raw);
    if (!parsed.ok) return { kind: 'invalid', reason: parsed.issues.slice(0, 5).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '), code: parsed.issues[0].code };
    const withCompat = applyCompatFallback(parsed.manifest, opts.fallback);
    if (withCompat.campsDiffer && !compatNoted.has(`${ref}|camps`) && compatNoted.add(`${ref}|camps`)) topicWarn('warn', `the manifest is topic "${parsed.manifest.topic.id}" but its camps differ from the fallback's, so the fallback compat entry is NOT used`);
    if (withCompat.used && !compatFallbackLogged.has(ref)) {
      compatFallbackLogged.add(ref);
      topicWarn('warn', `PACK_CONTENT_FALLBACK kind=compat topic=${withCompat.manifest.topic.id}: the pack's manifest has no compat entry; using the built-in one (until the pack carries it, t/2752)`);
    }
    const manifest = withCompat.manifest;
    const content = await readPackContent(reader, manifest, ref, topicWarn);
    const token = createHash('sha256').update(text);
    for (const t of content.texts) token.update('\u0000').update(t);
    return { kind: 'ok', ctx: createTopicContext(manifest, { packRoot: opts.packRoot, wording: content.wording, intro: content.intro }), token: token.digest('hex') };
  }

  function unavailable(ref: string, problem: string): ActionableError {
    return new ActionableError({
      goal: 'Load the topic manifest',
      problem,
      location: `${opts.packRoot} (ref ${ref})`,
      nextSteps: ['Check that topic.json exists in the pack and passes taxonomy/schemas/topic.schema.json.', 'Callers that must keep running pass a fallback manifest, which is used only when nothing has loaded yet.'],
      code: TOPIC_MANIFEST_UNAVAILABLE,
    });
  }

  /** The failure paths of one read (t/2054). Returns the context to serve, or undefined when the caller must throw. */
  function coldServe(ref: string, s: RefState, out: Exclude<Outcome, { kind: 'ok' }>): TopicContext | undefined {
    const what = describe(out);
    if (s.good) {
      warnOnce(s, ref, out.kind === 'invalid' ? 'error' : 'warn', `${what}; serving the last good context`);
      return s.good.ctx;
    }
    if (!opts.fallback) return undefined;
    if (out.kind === 'invalid') {
      if (ref !== mainRef) return undefined; // an author edit must see the error
      s.degraded = { kind: out.code === 'pack_format_newer' ? 'newer_major' : 'invalid', code: out.code, reason: out.reason };
      warnOnce(s, ref, 'error', `${what} [${out.code}]; nothing was loaded before, so the built-in fallback applies (ERROR: the pack's manifest is being ignored)`);
    } else {
      s.degraded = undefined;
      warnOnce(s, ref, 'warn', `${what}; nothing was loaded before, so the built-in fallback applies (WARN: fallback taken)`);
    }
    s.stats.fallbacks++;
    s.fallbackCtx ??= createTopicContext(opts.fallback, { packRoot: opts.packRoot });
    return s.fallbackCtx;
  }

  async function refresh(ref: string, s: RefState): Promise<TopicContext> {
    s.stats.reads++;
    const out = await read(ref);
    const t = now();
    s.nextCheckAt = t + ttl;
    if (out.kind === 'ok') {
      s.coldError = undefined;
      s.good = { ctx: s.good && s.good.token === out.token ? s.good.ctx : out.ctx, token: out.token, at: t };
      s.fallbackCtx = undefined;
      s.degraded = undefined;
      return s.good.ctx;
    }
    s.stats.failures++;
    const served = coldServe(ref, s, out);
    if (served) return served;
    s.coldError = unavailable(ref, `the topic manifest cannot be used: ${describe(out)}${out.kind === 'invalid' ? ` [${out.code}]` : ''}`);
    throw s.coldError;
  }

  return {
    async load(o = {}) {
      const ref = o.ref ?? mainRef;
      if (ref !== mainRef && o.authorEdit !== true) {
        throw new ActionableError({
          goal: 'Load the topic manifest',
          problem: `ref "${ref.slice(0, 60)}" is not "${mainRef}" and the caller did not ask for an author edit`,
          location: 'lib/topic/loader.ts',
          nextSteps: ['Read the manifest from the main ref, or pass authorEdit: true on the explicit author-edit route.'],
          code: 'topic_ref_refused',
        });
      }
      const s = stateOf(ref);
      if (s.inflight) return s.inflight;
      if (now() < s.nextCheckAt) {
        if (s.good) return s.good.ctx;
        if (s.fallbackCtx) return s.fallbackCtx;
        if (s.coldError) throw s.coldError;
      }
      const p = refresh(ref, s).finally(() => { s.inflight = undefined; });
      s.inflight = p;
      return p;
    },
    stats() {
      const out: Record<string, TopicLoaderStats> = {};
      for (const [ref, s] of states) out[ref] = { ...s.stats, lastGoodAgeMs: s.good ? now() - s.good.at : null, degraded: s.degraded ?? null };
      return out;
    },
    resetForTest() { states.clear(); compatFallbackLogged.clear(); compatNoted.clear(); },
  };
}
