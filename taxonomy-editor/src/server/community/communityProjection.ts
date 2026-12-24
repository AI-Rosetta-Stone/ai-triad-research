// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2446: moved verbatim from community.ts (split by concern; community.ts re-exports the public names).

import crypto from 'crypto';
import { sanitizeUserText, withSanitizeBudget } from '../security/contentSanitizer.js';
import { stripSensitiveKeys as stripSensitiveKeysCore } from '../../../../lib/sanitize/stripSensitiveKeys.js';
import { log } from '../logger.js';
import { communityPseudonym, publicCommunityMetadata } from './submitterPseudonym.js';
import { projectArgumentNetwork, projectDebateExtraKey, projectTopic, projectRoundTitles, narrowTranscriptMetadata, CHAT_TITLE_KEYS, projectChatTitleValue } from './argumentNetworkProjection.js';
import { projectDebatePublicAdditions, projectDegradedMarker, applyDegradedMarker, PUBLIC_ADDITION_KEYS, type PublishedIds, type PublishedOrStored } from './debatePublicAdditions.js';
import { projectDiagnosticsStatus, projectEvidenceCounts } from './communityDiagnostics.js';
import { deriveTruncation, type InquiryResult } from '../../../../lib/inquiry/index.js';
import { projectLeadImageForRead } from './communityLeadImage.js'; // t/2248
import { projectInquiryFields } from './inquiryProjection.js';
import { inquiryCampSet } from '../../../../lib/inquiry/index.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import { stripOpEdStagesForCommunity } from '../../../../lib/oped/communityStrip.js';
import type { Submission, CommunityType } from './communityTypes.js';


// t/2037: the traversal + key-set + secret-prefix screen now live in the shared
// lib/sanitize module (byte-identical logic, parity-verified across the server and
// desktop copies before extraction). This is the server binding: inject the pino +
// ALS-aware `sanitizeUserText` as the per-string sanitizer; the `withSanitizeBudget`
// ALS wrap stays OUTSIDE the traversal (server-HTTP-only concern, t/2033#6). Kept as a
// one-arg export so the t/2032 regression suite exercises the real server wiring
// unchanged — a binding wrapper carries no traversal logic, so it can't drift.
export function stripSensitiveKeys(obj: unknown): unknown {
  return stripSensitiveKeysCore(obj, sanitizeUserText);
}

/** t/856, t/693: community_metadata as served to any reader: no pre-share private UUID, no storage id, and a
 *  pseudonym for an item published before t/693. The stored file is not changed. */
export function stripOriginalId(meta: unknown): unknown {
  return publicCommunityMetadata(meta);
}

/** Project a ChatEntry onto community-safe fields.
 *  Includes raw_prompt and raw_response per PI decision (t/345): submitted chats' raw fields are public. */
function projectChatEntry(entry: unknown): Record<string, unknown> | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const e = entry as Record<string, unknown>;
  return {
    id: e.id,
    timestamp: e.timestamp,
    speaker: e.speaker,
    content: e.content,
    taxonomy_refs: e.taxonomy_refs,
    ...(e.policy_refs !== undefined ? { policy_refs: e.policy_refs } : {}),
    ...(e.metadata !== undefined ? { metadata: e.metadata } : {}),
    ...(e.url_context_metadata !== undefined ? { url_context_metadata: e.url_context_metadata } : {}),
    // t/345: raw_prompt and raw_response are public — submitted chats' context is community-readable
    ...(e.raw_prompt !== undefined ? { raw_prompt: e.raw_prompt } : {}),
    ...(e.raw_response !== undefined ? { raw_response: e.raw_response } : {}),
  };
}

/** Project a DebateTranscriptEntry onto community-safe fields (t/196#25 item 3).
 *  Dropped with no community reader: intervention_metadata, provider_model, degraded, addressing, and
 *  `model` (a model id, owner-only by analogy with debate model ids, t/196#25 item 6). errorMessage is
 *  kept (DebateWorkspace shows it). Never carries raw_prompt or raw_response (debate entries never do). */
function projectTranscriptEntry(entry: unknown, published?: PublishedOrStored): Record<string, unknown> | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const e = entry as Record<string, unknown>;
  const meta = e.metadata && typeof e.metadata === 'object' ? (e.metadata as Record<string, unknown>) : undefined;
  const narrowedMeta = narrowTranscriptMetadata(meta, published); // t/196#25 item 3, t/940, t/1832
  return {
    id: e.id,
    timestamp: e.timestamp,
    type: e.type,
    speaker: e.speaker,
    content: e.content,
    taxonomy_refs: e.taxonomy_refs,
    ...(e.policy_refs !== undefined ? { policy_refs: e.policy_refs } : {}),
    ...(narrowedMeta !== undefined ? { metadata: narrowedMeta } : {}),
    ...(e.summaries !== undefined ? { summaries: e.summaries } : {}),
    ...(e.display_tier !== undefined ? { display_tier: e.display_tier } : {}),
    ...(e.caveats !== undefined ? { caveats: e.caveats } : {}),
    ...(e.status !== undefined ? { status: e.status } : {}),
    ...(e.errorMessage !== undefined ? { errorMessage: e.errorMessage } : {}),
  };
}

/** Keys of a NeutralEvaluation that the community renderer reads. The three diagnostics_* keys
 *  (prompt, raw response, timing) and any future key are owner-only (t/196#25 item 1). evaluation_invalid
 *  and invalid_reason have no community reader (Security, t/196 p/238#2), so they are owner-only. */
const COMMUNITY_NEUTRAL_EVALUATION_KEYS: ReadonlySet<string> = new Set([
  'checkpoint', 'timestamp', 'cruxes', 'claims', 'overall_assessment',
]);

/** Crux keys the community renderer reads. Crux.embedding (a 384-dim vector of the description) is
 *  owner-only: no community reader (Security, t/196 p/238#2). */
const COMMUNITY_CRUX_KEYS: ReadonlySet<string> = new Set([
  'id', 'description', 'disagreement_type', 'speakers_involved', 'status', 'confidence',
]);

/** Structural projection of one neutral evaluation (t/196#25 item 1, p/238#2 blocker). */
function projectNeutralEvaluation(entry: unknown): Record<string, unknown> | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const evaluation = Object.fromEntries(Object.entries(entry as Record<string, unknown>).filter(([k]) => COMMUNITY_NEUTRAL_EVALUATION_KEYS.has(k)));
  if (Array.isArray(evaluation.cruxes)) {
    evaluation.cruxes = evaluation.cruxes
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
      .map(c => Object.fromEntries(Object.entries(c).filter(([k]) => COMMUNITY_CRUX_KEYS.has(k))));
  }
  return evaluation;
}

/** Structural projection of adaptive_staging (t/196#25 item 4): enabled, step_mode, and the phase only. */
function projectAdaptiveStaging(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const a = value as Record<string, unknown>;
  const phase = a.phase_state && typeof a.phase_state === 'object'
    ? { current_phase: (a.phase_state as Record<string, unknown>).current_phase }
    : undefined;
  return {
    enabled: a.enabled,
    ...(a.step_mode !== undefined ? { step_mode: a.step_mode } : {}),
    ...(phase !== undefined ? { phase_state: phase } : {}),
  };
}

/** Module-level allowlist for community projection (t/196).
 *  Each submission type's allowlist is explicitly defined below. Owner-only fields
 *  (source_content, config, etc.) are intentionally excluded. New fields added to a type
 *  must be explicitly allowed here; unknown fields default to dropped (default-deny).
 *  Debate: source_content/source_ref are owner-only (TL ruling t/196#23, fail closed).
 *  - Inquiry: handled separately via fieldClassification matrix (t/3648) */
const COMMUNITY_PROJECTION_ALLOWLIST: Record<Submission['type'], ReadonlySet<string>> = {
  chat: new Set([
    'id', 'title', 'created_at', 'updated_at', 'mode', 'topic', 'pover', 'transcript', 
    'chat_model', 'temperature', 'pov_tag', 'tag_mode', 'community_metadata', ...CHAT_TITLE_KEYS // t/2539: projected by projectChatTitleValue
  ]),
  // Debate: the 13 keys ruled in t/196#25 plus context_summaries (t/918). Transcript, neutral_evaluations,
  // adaptive_staging and argument_network are projected structurally (projectTranscriptEntry,
  // projectNeutralEvaluation, projectAdaptiveStaging, projectArgumentNetwork). Everything else is owner-only, including stages (t/196#19, reverses t/171),
  // prompt_config, origin, metadata, diagnostics, position_drift, convergence_signals, and model ids
  // (debate_model, speaker_models, model_tier, protocol_id: t/196#25 item 6, not covered by t/345).
  // community_metadata is set server-side after projection, so it is not listed here.
  debate: new Set([
    'id', 'title', 'created_at', 'updated_at', 'topic', 'phase', 'audience', 'active_povers',
    'transcript', 'argument_network', 'neutral_evaluations', 'source_type', 'adaptive_staging', 'context_summaries', 'lead_image', 'round_titles', // t/2291 (projectRoundTitles); t/2248: read-side only; set by approval, never from input
    'diagnostics_status', // t/3052: server-set by approval, never from input
    'evidence_counts', // t/3219: per-statement evidence counts; server-set by approval, never from input
    'glossary', // t/1534: the generated glossary (session.glossary), projected by projectSessionGlossary
    'public_additions_degraded', // t/1837: server-set marker of a publish made while the taxonomy lookup was down (t/1838 re-derives those)
    ...PUBLIC_ADDITION_KEYS, // t/1832: built by projectDebatePublicAdditions, never copied from the input (the loop below skips them)
  ]),
  oped: new Set(['id', 'topic', 'params', 'opeds', 'camps', 'voice_count', 'outlet', 'tag', 'created_at', 'updated_at', 'community_metadata', 'set_id', 'schema_version', ...CHAT_TITLE_KEYS]), // t/2546: projected by projectChatTitleValue
  inquiry: new Set(), // inquiry handled separately via fieldClassification
};

/** Per-key value projection for an allowlisted key. Returns undefined to omit the key. Structural
 *  projections (transcript entries, neutral_evaluations, adaptive_staging) run here; all other values
 *  pass through unchanged. */
function projectDebateValue(key: string, value: unknown, published?: PublishedOrStored): unknown {
  if (key === 'transcript') return Array.isArray(value) ? value.map(e => projectTranscriptEntry(e, published)).filter((e): e is Record<string, unknown> => e !== undefined) : undefined;
  if (key === 'neutral_evaluations' && Array.isArray(value)) return value.map(e => projectNeutralEvaluation(e)).filter((e): e is Record<string, unknown> => e !== undefined);
  if (key === 'adaptive_staging') return projectAdaptiveStaging(value);
  if (key === 'argument_network') return projectArgumentNetwork(value);
  if (key === 'public_additions_degraded') return projectDegradedMarker(value);
  if (key === 'diagnostics_status') return projectDiagnosticsStatus(value); // t/3052
  if (key === 'evidence_counts') return projectEvidenceCounts(value); // t/3219
  if (key === 'lead_image') return projectLeadImageForRead(value, published); if (key === 'round_titles') return projectRoundTitles(value); // t/2291
  if (key === 'context_summaries' || key === 'glossary') return projectDebateExtraKey(key, value);
  return key === 'topic' ? projectTopic(value) : value;
}

function projectAllowedValue(type: Submission['type'], key: string, value: unknown, published?: PublishedOrStored): unknown {
  if (type === 'debate') return projectDebateValue(key, value, published);
  if (key === 'transcript') {
    return type === 'chat' && Array.isArray(value)
      ? value.map(e => projectChatEntry(e)).filter((e): e is Record<string, unknown> => e !== undefined)
      : undefined;
  }
  if (key === 'topic') return projectTopic(value);
  return (type === 'chat' || type === 'oped') && CHAT_TITLE_KEYS.includes(key) ? projectChatTitleValue(key, value) : value;
}

/** t/196: allowlist-project a value onto a subset of community-safe fields, dropping unknowns.
 *  Each submission type carries different fields; the allowlist keeps the surface stable when
 *  new fields are added. Structural projection for nested transcript entries excludes owner-only
 *  fields (raw_prompt/raw_response). Per-type, with WARN on dropped fields (log-only in prod, test assertion).
 *  The pattern mirrors @lib/inquiry/fieldClassification (t/3648) — explicit positive projection
 *  beats an ever-growing denylist for security. */
function projectToCommunityAllowlist(
  data: Record<string, unknown> | undefined,
  type: Submission['type'],
  published?: PublishedOrStored,
): { out: Record<string, unknown>; degraded: boolean; omitted: string[] } {
  if (!data) return { out: {}, degraded: false, omitted: [] };
  if (type === 'inquiry') return { out: data, degraded: false, omitted: [] }; // inquiry is handled separately via fieldClassification

  const allowlist = COMMUNITY_PROJECTION_ALLOWLIST[type];
  const out: Record<string, unknown> = {};
  const droppedFields: string[] = [];

  for (const [key, value] of Object.entries(data)) {
    if (type === 'debate' && PUBLIC_ADDITION_KEYS.includes(key)) continue; // t/1832: re-built below, so an input value is never passed through
    if (allowlist.has(key)) {
      const projected = projectAllowedValue(type, key, value, published);
      if (projected !== undefined) out[key] = projected;
    } else {
      droppedFields.push(key);
    }
  }

  // t/196: DEBUG log dropped fields in prod (fields added but not allowlisted — producer oversight we need to catch)
  if (droppedFields.length > 0) {
    if (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development') {
      log.server.warn(
        { type, droppedFields: droppedFields.slice(0, 20) },
        `sanitizeForCommunity: dropped ${droppedFields.length} unknown field(s) from ${type} submission (t/196 — check if these should be allowlisted)`,
      );
    } else {
      log.server.debug(
        { type, fieldCount: droppedFields.length },
        `sanitizeForCommunity: dropped ${droppedFields.length} field(s) from ${type} (prod — debug only)`,
      );
    }
  }

  if (type !== 'debate') return { out, degraded: false, omitted: [] };
  const { additions, degraded, omitted } = projectDebatePublicAdditions(data, published); // t/1832: their own projector, raw at submit, stored at read
  return { out: Object.assign(out, additions), degraded, omitted };
}

/** t/940 (Security t/940#8): blobs stored before the t/196 allowlist reached prod hold owner-only fields (diagnostics,
 *  model ids, source_url). A read serves only allowlisted keys; the stored file is unchanged (cleanup is PI-gated). */
export function projectStoredForRead(type: CommunityType, stored: Record<string, unknown>, published?: PublishedOrStored): Record<string, unknown> {
  const t = ({ chats: 'chat', debates: 'debate', opeds: 'oped' } as const)[type as 'chats' | 'debates' | 'opeds'];
  if (!t) return stored;
  const extra = Object.keys(stored).filter(k => k !== 'community_metadata' && !COMMUNITY_PROJECTION_ALLOWLIST[t].has(k)).length;
  if (extra > 0) log.server.info({ type, id: stored.id, extraKeys: extra }, 'Community read: stored item held non-allowlisted keys; served projected (t/940)');
  const { out, degraded } = projectToCommunityAllowlist(stored, t, published);
  return { ...(t === 'oped' ? stripOpEdStagesForCommunity(out) : out), ...(degraded ? { projection_degraded: ['injection_manifest'] } : {}), ...(stored.community_metadata === undefined ? {} : { community_metadata: stored.community_metadata }) };
}

export function sanitizeForCommunity(data: unknown, submittedBy: string, type: Submission['type'], topic: TopicContext, published?: PublishedIds): unknown {
  // t/2031: bound the ENTIRE recursive strip/sanitize walk under one wall-time
  // budget so a many-field crafted submission can't amplify per-field sanitize cost
  // into a multi-minute event-loop block (Server Community sign-off e/53#3; the
  // budget is re-entrant-safe, so any nested sanitizeDeep composes rather than
  // reseeding). Behavior-preserving: legit submissions finish in ~ms, far under budget.
  let d = withSanitizeBudget(
    () => stripSensitiveKeys(JSON.parse(JSON.stringify(data))),
  ) as Record<string, unknown>;

  // t/196: allowlist-project per submission type (top-level keys only)
  const projected = projectToCommunityAllowlist(d, type, published); // a submit never stores projection_degraded: it is a read-time flag
  d = projected.out; delete d.diagnostics_status; delete d.evidence_counts; delete d.lead_image; // t/2248: a submitted lead_image is never published as is; approval sets it
  applyDegradedMarker(d, projected.omitted); // lookup down + something omitted: record it for t/1838's backfill (a submitted marker is discarded)

  // t/171: an op-ed's per-stage prompts carry the user's source material; never publish them.
  // This is now part of the allowlist-based filtering but needs special handling for nested arrays.
  if (type === 'oped') d = stripOpEdStagesForCommunity(d);

  if (type === 'inquiry') {
    // t/3651: `id`/`created_at` are community-projection-owned bridging fields stamped by
    // submitToCommunity (t/3621), not part of InquiryResultSchema — the matrix classifies only
    // contract fields (t/3651#7's "not part of this matrix" note), so they're preserved explicitly
    // rather than dropped as unclassified. `id` is re-minted below regardless.
    const { id, created_at, ...contractFields } = d;
    const projected = projectInquiryFields(contractFields, 'community', '', inquiryCampSet(topic)) as Record<string, unknown>;
    // t/3742 (TL p/613#61): a degraded run (censored/api_ceiling) must not surface a synthesized
    // headline to ANY reader, community included — this sanitizer, not generation, is the actual
    // security boundary (generation decides whether to PRODUCE a headline; this decides whether to
    // PUBLISH it). Suppress at construction, mirroring the matrix's own field-classification
    // discipline. WARN on suppress: reaching this path means generation populated the field for a
    // degraded run — a producer bug (t/3735's scope), and it must be loud, not silently corrected.
    if (projected.synthesizedHeadline !== undefined) {
      const { truncated, terminationReason } = deriveTruncation(data as InquiryResult);
      if (truncated) {
        delete projected.synthesizedHeadline;
        log.server.warn(
          { terminationReason },
          'sanitizeForCommunity: suppressed synthesizedHeadline on a degraded-trust inquiry run (producer bug — generation should not have populated it, t/3742)',
        );
      }
    }
    d = { ...projected, id, created_at };
  }
  d.community_metadata = {
    submitted_by_display: communityPseudonym(submittedBy),
    owner_storage_id: submittedBy, // t/693: server-only owner key; the display above is a keyed pseudonym
    submitted_at: new Date().toISOString(),
    approved_at: new Date().toISOString(),
    original_id: d.id,
  };
  d.id = crypto.randomUUID();
  return d;
}
