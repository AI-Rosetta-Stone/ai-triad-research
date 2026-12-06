// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1331 (D-26), TL p/16#781 and Security check 1: a hosted anonymous save now keeps `diagnostics`, `stage_diagnostics` and
// `dialectical_diagnostics`, which hold raw prompts and responses. Hosted calls use server-held keys, but a visitor can paste
// text into a prompt, so a provider key could reach the stored file. This replaces key-shaped strings in those subtrees with
// '[redacted]' BEFORE the write, so the check does not rely on the client. Logs the count only, never a match.

import { log } from '../logger.js';
import { isHostedAnonymousRequest } from '../security/userContext.js';

// One alternation, longest-specific first: Google (AIza + 35), Anthropic (sk-ant-...), OpenAI (sk-..., sk-proj-...),
// xAI (xai-...), Groq (gsk_...), and an HTTP bearer token. The bearer arm keeps the word "Bearer".
const KEY_PATTERN = /AIza[0-9A-Za-z_-]{35}|sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|xai-[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}|\b(Bearer)\s+[A-Za-z0-9._~+/=-]{16,}/g;
const REDACTED = '[redacted]';
const MAX_DEPTH = 64;

/** Redacts key-shaped strings in place under `node`; returns how many it replaced. */
function redactIn(node: unknown, depth: number): number {
  if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return 0;
  let count = 0;
  const holder = node as Record<string, unknown>;
  for (const k of Object.keys(holder)) {
    const v = holder[k];
    if (typeof v === 'string') {
      let n = 0;
      const out = v.replace(KEY_PATTERN, (_m, bearer: string | undefined) => { n++; return bearer ? `${bearer} ${REDACTED}` : REDACTED; });
      if (n > 0) { holder[k] = out; count += n; }
    } else if (v && typeof v === 'object') {
      count += redactIn(v, depth + 1);
    }
  }
  return count;
}

function redactDiagnosticsOf(holder: unknown): number {
  if (!holder || typeof holder !== 'object') return 0;
  const h = holder as Record<string, unknown>;
  let n = redactIn(h.diagnostics, 0) + redactIn(h.dialectical_diagnostics, 0);
  const tv = h.turn_validations;
  if (tv && typeof tv === 'object') {
    for (const trail of Object.values(tv as Record<string, unknown>)) {
      const attempts = (trail as { attempts?: unknown } | null)?.attempts;
      if (!Array.isArray(attempts)) continue;
      for (const a of attempts) n += redactIn((a as { stage_diagnostics?: unknown } | null)?.stage_diagnostics, 0);
    }
  }
  return n;
}

/** Hosted anonymous saves only (a signed-in save is the owner's own data). A PUT body is the session; a PATCH body carries the
 *  same fields under `meta` and `changedFields`. Returns the number of redactions. */
export function redactAnonDiagnosticKeys(payload: unknown, route: string): number {
  if (!isHostedAnonymousRequest() || !payload || typeof payload !== 'object') return 0;
  const p = payload as Record<string, unknown>;
  const n = redactDiagnosticsOf(p) + redactDiagnosticsOf(p.meta) + redactDiagnosticsOf(p.changedFields);
  if (n > 0) log.api.warn({ component: 'anon-limits', route, redacted: n }, 'Anonymous debate save: provider-key patterns redacted from diagnostics (t/1331)');
  return n;
}
