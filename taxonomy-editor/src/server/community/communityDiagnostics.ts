// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3052 (D-262: b): what of a debate's diagnostics becomes public with its community copy.
 * Publication can't be undone, so this is default-deny: a field not named here stays private
 * (approved key list t/3051#11), everything tied to a statement outside the published transcript
 * is dropped (t/3051#12), and every surviving string AND object key is scrubbed (t/3051#8).
 * "Content as is" applies inside the named fields: no HTML sanitizing and no truncation, so the
 * reader must treat it as untrusted text.
 */

import { evidenceRowsOf } from '../../../../lib/debate/evidenceRows.js';
import { SENSITIVE_KEYS, SECRET_PREFIX_RE } from '../../../../lib/sanitize/stripSensitiveKeys.js';

export const DIAGNOSTIC_ENTRY_FIELDS: ReadonlySet<string> = new Set([
  'prompt', 'raw_response', 'model', 'response_time_ms', 'taxonomy_context', 'commitment_context',
  'extracted_claims', 'claim_extraction', 'extraction_trace', 'edge_tensions', 'argument_network_context',
  'selection_reasoning', 'stage_diagnostics', 'edges_used', 'convergence_signals', 'evaluator_warning',
  'lookahead', 'extraction_status', 'input_tokens', 'output_tokens', 'topic_alignment', 'quality_gate',
  'entailment_repairs', 'extraction_coverage', 'scope_drift_warnings', 'scope_drift_check', 'overgen',
]);

export const DIAGNOSTIC_OVERVIEW_FIELDS: ReadonlySet<string> = new Set([
  'total_ai_calls', 'total_response_time_ms', 'claims_accepted', 'claims_rejected', 'move_type_counts',
  'disagreement_type_counts', 'total_input_tokens', 'total_output_tokens', 'total_elapsed_ms',
  'situation_citations', 'embedding_turn_count',
]);

/** Deeper input than this is replaced by null, so a crafted submission can't overflow the walker. */
const MAX_DEPTH = 64;

/** A key may start right after a `\n`, `\r` or `\t` still escaped in JSON text: that letter is not part of a word (t/3051, Security).
 *  Every quantifier is bounded or cannot restart inside its own match, so each pass is linear (t/3051#8.A). */
const SCRUBS: readonly (readonly [RegExp, string])[] = [
  // A private key with no END line is redacted to the next BEGIN or the end of the string.
  [/-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:(?!-----BEGIN)[\s\S])*?(?:-----END [A-Z ]{0,40}PRIVATE KEY-----|(?=-----BEGIN)|$)/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])AQ\.[A-Za-z0-9_-]{20,}/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])(?:gsk_|xai-)[A-Za-z0-9_-]{20,}/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])tvly-[A-Za-z0-9_-]{16,}/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])AKIA[0-9A-Z]{16}/g, '<redacted-key>'],
  [/(?<!(?<!\\)[A-Za-z0-9])Bearer\s{1,8}[A-Za-z0-9._~+/=-]{20,}/g, 'Bearer <redacted-key>'],
  [/(?<=:\/\/)[^\s/?#@"'<>]{1,512}@/g, '<redacted>@'],
  [/([?&]sig=)[^&\s"'<>]+/g, '$1<redacted-key>'],
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,24}/g, '<email>'],
  // The user name in a home-directory path. A name with spaces is taken whole when a separator follows it.
  [/([A-Za-z]:\\+[Uu]sers\\+|\/(?:Users|home)\/)(?:[^\\/\r\n"'<>|:]{1,64}(?=[\\/])|[^\\/\s"'<>|:,;)\]]{1,64}(?: [A-ZÀ-Þ][^\\/\s"'<>|:,;.)\]]{0,30}){0,2})/g, '$1<user>'],
];

export type DiagnosticsStatus = 'published' | 'not_published' | 'over_cap';

/** The public item's server-set `diagnostics_status`; anything else is dropped. */
export function projectDiagnosticsStatus(value: unknown): DiagnosticsStatus | undefined {
  return value === 'published' || value === 'not_published' || value === 'over_cap' ? value : undefined;
}

export function scrubString(value: string, count: { redactions: number }): string {
  let out = value;
  for (const [re, replacement] of SCRUBS) {
    out = out.replace(re, (match: string, group: unknown) => {
      count.redactions++;
      return replacement.replace('$1', typeof group === 'string' ? group : '');
    });
  }
  return out;
}

function scrub(value: unknown, count: { redactions: number }, depth: number): unknown {
  if (typeof value === 'string') return scrubString(value, count);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(value)) {
    return value.map(v => (typeof v === 'string' && SECRET_PREFIX_RE.test(v) ? '' : scrub(v, count, depth + 1)));
  }
  // fromEntries defines own properties, so a `__proto__` key stays data.
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([k, v]) => !SENSITIVE_KEYS.has(k) && !(typeof v === 'string' && SECRET_PREFIX_RE.test(v)))
    .map(([k, v]) => [scrubString(k, count), scrub(v, count, depth + 1)]));
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? v as Obj : undefined);
const asList = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(asObj).filter((x): x is Obj => x !== undefined) : []);
const pick = (o: Obj, allowed: ReadonlySet<string>): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => allowed.has(k)));

export interface PublishedDiagnostics {
  document: Obj;
  /** How many secret / email / user-name matches were replaced. Never log the values. */
  redactions: number;
}

/** t/3219: how many evidence rows each published statement has, by the app's own rule (lib/debate/evidenceRows.ts, t/3263), so a reader
 *  sees the counts without downloading the diagnostics. Statements with none are left out, as on the Evidence page. */
export function evidenceCountsOf(document: unknown): Record<string, number> {
  const entries = asObj(asObj(asObj(document)?.diagnostics)?.entries) ?? {};
  return Object.fromEntries(Object.entries(entries).flatMap(([id, entry]): [string, number][] => {
    const stage = asList(asObj(entry)?.stage_diagnostics).find(s => s.stage === 'evidence');
    const n = evidenceRowsOf(stage?.work_product).length;
    return n > 0 ? [[id, n]] : [];
  }));
}

/** The public item's server-set `evidence_counts`: positive whole numbers only; anything else is dropped. */
export function projectEvidenceCounts(value: unknown): Record<string, number> | undefined {
  const counts = asObj(value);
  if (!counts) return undefined;
  return Object.fromEntries(Object.entries(counts).filter((e): e is [string, number] => Number.isInteger(e[1]) && (e[1] as number) > 0));
}

/**
 * Build the public diagnostics document from a submitted debate, or `null` when it carries none
 * for any published statement. `publishedEntryIds` are the ids in the published transcript.
 * The keys mirror the debate session's, so a reader can merge them into the public item.
 */
export function buildPublishedDiagnostics(submitted: unknown, publishedEntryIds: ReadonlySet<string>): PublishedDiagnostics | null {
  const session = asObj(submitted);
  const diagnostics = asObj(session?.diagnostics);
  if (!session || !diagnostics) return null;

  const entries = Object.fromEntries(Object.entries(asObj(diagnostics.entries) ?? {})
    .filter(([id, e]) => publishedEntryIds.has(id) && asObj(e) !== undefined)
    .map(([id, e]) => [id, pick(e as Obj, DIAGNOSTIC_ENTRY_FIELDS)]));
  if (Object.keys(entries).length === 0) return null;

  // Claims made by a published statement. Commitments and cruxes carry only claim ids or claim
  // text, so this is how they are tied to the transcript; anything that can't be tied is dropped.
  const nodes = asList(asObj(session.argument_network)?.nodes)
    .filter(n => typeof n.source_entry_id === 'string' && publishedEntryIds.has(n.source_entry_id));
  const claimIds = new Set(nodes.map(n => n.id));
  const claimTexts = new Set(nodes.map(n => n.text));
  const isPublishedClaim = (id: unknown): boolean => claimIds.has(id);

  const commitments = asObj(session.commitments);
  const extraction = asObj(session.extraction_summary);
  const rounds = asObj(session.config)?.rounds;

  const document: Obj = {
    diagnostics: { entries, overview: pick(asObj(diagnostics.overview) ?? {}, DIAGNOSTIC_OVERVIEW_FIELDS) },
    convergence_signals: asList(session.convergence_signals).filter(r => typeof r.entry_id === 'string' && publishedEntryIds.has(r.entry_id)),
    turn_validations: Object.fromEntries(Object.entries(asObj(session.turn_validations) ?? {}).filter(([id]) => publishedEntryIds.has(id))),
    commitments: Object.fromEntries(Object.entries(commitments ?? {}).map(([speaker, store]) => [speaker, Object.fromEntries(
      (['asserted', 'conceded', 'challenged'] as const).map(k => {
        const list = asObj(store)?.[k];
        return [k, Array.isArray(list) ? list.filter(t => claimTexts.has(t)) : []];
      }),
    )])),
    // A crux IS a claim (its `id`, with that claim's text as `description`), so it must be published itself, not only its attackers.
    crux_tracker: asList(session.crux_tracker).filter(c =>
      isPublishedClaim(c.id) && Array.isArray(c.attacking_claim_ids) && c.attacking_claim_ids.length > 0 && c.attacking_claim_ids.every(isPublishedClaim)),
    ...(extraction === undefined ? {} : {
      extraction_summary: isPublishedClaim(extraction.plateau_last_an_id)
        ? extraction
        : Object.fromEntries(Object.entries(extraction).filter(([k]) => k !== 'plateau_last_an_id')),
    }),
    ...(asObj(session.stage_models) === undefined ? {} : { stage_models: session.stage_models }),
    ...(typeof rounds === 'number' ? { config: { rounds } } : {}),
  };

  const count = { redactions: 0 };
  return { document: scrub(document, count, 0) as Obj, redactions: count.redactions };
}
