// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2573 (t/2494, TL p/156#137): the pure core of the Community op-ed short-title backfill. No network, no storage, no clock.
 *
 * A Community op-ed file has the same top-level `id`, `topic`, `short_title`, `title_provenance` and `title_model` fields as a chat, so the WRITE side is the chat core's, unchanged:
 * `applyShortTitle` (adds exactly those three fields, serialised as before, never a fallback, never a human-edited one), `chatApply` (plan hash, exclude, canary, backup, conflicts) and
 * `chatPlanHash`. A plan entry's `chatId` field holds the op-ed's id here. What differs is WHICH op-eds are targets and WHAT text is drafted from, which is the renderer's rule
 * (`hooks/opedTitleRun.ts`, #7853): the first complete voice's headline plus its lede, a headline of 48 characters or fewer needs nothing. One fix on top of the renderer's rule (Rosetta Stone 2,
 * t/2573#5): the lede is the first PROSE paragraph, never a markdown heading.
 */

import { sha256, SpendMeter } from './debateTitleBackfill.js';
import { applyShortTitle, chatPlanHash, type ChatPlan, type ChatPlanEntry, type ChatListed, type ChatDraft } from './chatTitleBackfill.js';

/** The same cap as a chat's and the renderer's OPED_TITLE_MAX_CHARS. */
export const OPED_SHORT_TITLE_MAX_CHARS = 48;
const LEDE_MAX_CHARS = 600;
const LEDE_PREFERRED_MIN_CHARS = 40;

export type OpedSkipReason = 'not_roundtrip' | 'has_short_title' | 'human_edited' | 'no_complete_member' | 'headline_within_cap' | 'not_an_oped' | 'unparseable';

interface Member { status?: unknown; headline?: unknown; body?: unknown }

const nonEmptyText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

/** The first voice that finished with a headline: the one the list row shows. */
function firstCompleteMember(opeds: readonly unknown[]): { headline: string; body: string } | undefined {
  for (const m of opeds as Member[]) {
    if (m && typeof m === 'object' && m.status === 'complete' && nonEmptyText(m.headline)) return { headline: m.headline.trim(), body: typeof m.body === 'string' ? m.body : '' };
  }
  return undefined;
}

/** The lede: the first paragraph of prose. Markdown heading LINES are dropped (also one with text right under it, no blank line); the first paragraph of at least 40 characters wins, else the first. */
export function ledeOf(body: string): string {
  const prose = body.replace(/^[ \t]*#{1,6}(?:[ \t].*)?$/gm, '');
  const paragraphs = prose.split(/\n\s*\n/).map((p) => p.trim()).filter((p) => p !== '');
  return (paragraphs.find((p) => p.length >= LEDE_PREFERRED_MIN_CHARS) ?? paragraphs[0] ?? '').slice(0, LEDE_MAX_CHARS);
}

export interface OpedTarget { opedId: string; headline: string; lede: string; sourceText: string }
export type OpedClassification = { kind: 'target'; target: OpedTarget } | { kind: 'skip'; reason: OpedSkipReason };

export function classifyOped(raw: string, maxChars = OPED_SHORT_TITLE_MAX_CHARS): OpedClassification {
  let data: unknown;
  try { data = JSON.parse(raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as the skip reason 'unparseable' */ return { kind: 'skip', reason: 'unparseable' }; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return { kind: 'skip', reason: 'not_an_oped' };
  const d = data as Record<string, unknown>;
  if (!nonEmptyText(d.id) || !Array.isArray(d.opeds)) return { kind: 'skip', reason: 'not_an_oped' };
  if (d.title_provenance === 'human-edited') return { kind: 'skip', reason: 'human_edited' }; // checked first: a person's rename is never touched
  if (nonEmptyText(d.short_title)) return { kind: 'skip', reason: 'has_short_title' };
  const first = firstCompleteMember(d.opeds);
  if (!first) return { kind: 'skip', reason: 'no_complete_member' };
  if (first.headline.replace(/\s+/g, ' ').length <= maxChars) return { kind: 'skip', reason: 'headline_within_cap' }; // the row shows a short headline as it is
  const lede = ledeOf(first.body);
  return { kind: 'target', target: { opedId: d.id, headline: first.headline, lede, sourceText: `${first.headline}\n\n${lede}`.trim() } };
}

export interface OpedDryRunDeps {
  files: AsyncIterable<{ key: string; raw: string }>;
  /** One short-title call for a target, through `meter`. Null when nothing is drafted. */
  draft: (target: OpedTarget) => Promise<ChatDraft | null>;
  meter: SpendMeter; ticket: string; store: string; model: string;
}

/** The plan, plus what the readers need to judge each proposed title: per entry key, the headline and the lede as fed to the drafter (private text, never in the plan file). */
export interface OpedDryRunResult { plan: ChatPlan; sources: Map<string, { headline: string; lede: string }> }

export async function opedDryRun(deps: OpedDryRunDeps): Promise<OpedDryRunResult> {
  const entries: ChatPlanEntry[] = []; const listed: ChatListed[] = []; const skipCounts: Record<string, number> = {};
  const sources = new Map<string, { headline: string; lede: string }>();
  const bump = (r: string): void => { skipCounts[r] = (skipCounts[r] ?? 0) + 1; };
  for await (const f of deps.files) {
    const c = classifyOped(f.raw);
    if (c.kind === 'skip') { bump(c.reason); continue; }
    const keySha256 = sha256(f.key);
    try { applyShortTitle(f.raw, { shortTitle: 'probe', model: 'probe' }); } catch { /* telemetry — silent by design: a file that does not round-trip is counted as a skip, before any AI call is spent on it */ bump('not_roundtrip'); continue; }
    const skip = (reason: string): void => { listed.push({ keySha256, chatId: c.target.opedId, reason }); bump(reason); };
    if (deps.meter.isStopped) { skip('not_attempted_spend_cap'); continue; }
    let d: ChatDraft | null = null;
    try { d = await deps.draft(c.target); } catch { /* telemetry — silent by design: a failed draft is listed as 'no_draft' in the plan */ d = null; }
    if (deps.meter.isStopped && d?.provenance !== 'ai-drafted') { skip('not_attempted_spend_cap'); continue; }
    if (!d || d.provenance !== 'ai-drafted' || !d.model) { skip(d ? 'fallback_not_written' : 'no_draft'); continue; } // a failed or fallback draft is listed, never written
    const after = applyShortTitle(f.raw, { shortTitle: d.title, model: d.model });
    entries.push({ keySha256, chatId: c.target.opedId, sha256Before: sha256(f.raw), sha256After: sha256(after), shortTitle: d.title, model: d.model });
    sources.set(keySha256, { headline: c.target.headline, lede: c.target.lede });
  }
  const plan: ChatPlan = { ticket: deps.ticket, store: deps.store, model: deps.model, capUsd: deps.meter.cap, spentUsd: Number(deps.meter.spent.toFixed(6)), calls: deps.meter.callCount, capReached: deps.meter.isStopped, entries, listed, skipCounts, planSha256: chatPlanHash(entries) };
  return { plan, sources };
}
