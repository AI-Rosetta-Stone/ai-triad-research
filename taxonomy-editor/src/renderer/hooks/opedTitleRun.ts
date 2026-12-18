// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2494 (PI UX t/2492): the Op-Ed list's "Headline" column showed the typed topic (often a link) or a long headline. A finished op-ed set now gets an AI short
// title (`short_title`, at most OPED_TITLE_MAX_CHARS, no ellipsis) drafted once from its first complete voice's headline and lede by the shared generator
// (draftShortTitle, kind 'oped') through the renderer's own AI path (api.generateText: the same spend and limit gates as every other call). Same rules as the
// chat title (chatTitleRun.ts): never blocks and never fails; on any failure `short_title` stays unset and the row shows the headline, with a WARN; a set that
// already has a short title (or a human-edited one) is never drafted again, and a human edit always wins.
import { draftShortTitle, type DraftedTitle } from '@lib/debate/debateTitle';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { OpEdMember, OpEdSet } from '@lib/oped/types';
import { api } from '@bridge';

/** The title cap: the same as a chat's. A headline this short or shorter is already a good title: no call is made. */
export const OPED_TITLE_MAX_CHARS = 48;
const LEDE_MAX_CHARS = 600;
const TITLE_TIMEOUT_MS = 60_000;
const TITLE_MAX_TOKENS = 1024;
const TITLE_TEMPERATURE = 0.2;

/** The first voice that finished with a headline: the one the list row shows (the same rule the summary uses). */
export function firstCompleteMember(set: Pick<OpEdSet, 'opeds'>): OpEdMember | undefined {
  return set.opeds.find((m) => m.status === 'complete' && m.headline.trim() !== '');
}

/** The text to title: the headline plus the lede (the first paragraph of the body), capped. Empty when no voice finished. */
export function titleSourceText(set: Pick<OpEdSet, 'opeds'>): string {
  const m = firstCompleteMember(set);
  if (!m) return '';
  // A markdown heading is not prose (a real op-ed opened with '## The 3 a.m. Question'): the lede is the first paragraph that is not one.
  const lede = m.body.split(/\n\s*\n/).map((p) => p.trim()).find((p) => p !== '' && !p.startsWith('#')) ?? '';
  return `${m.headline.trim()}\n\n${lede.slice(0, LEDE_MAX_CHARS)}`.trim();
}

/** A set that already has a short title (any provenance) is never drafted again. */
export const hasShortTitle = (set: Pick<OpEdSet, 'short_title' | 'title_provenance'>): boolean =>
  Boolean(set.short_title) || set.title_provenance === 'human-edited';

/** The set with the draft stored on it; null when there is nothing to store (a fallback is never stored: the row shows the headline instead). */
export function withOpEdShortTitle(set: OpEdSet, drafted: DraftedTitle | null): OpEdSet | null {
  if (!drafted || drafted.provenance !== 'ai-drafted' || hasShortTitle(set)) return null;
  return { ...set, short_title: drafted.title, title_provenance: 'ai-drafted', ...(drafted.model ? { title_model: drafted.model } : {}) };
}

/** A person's rename: sets the topic AND a human-edited short title, drops the drafter model. */
export function withHumanTitle<T extends { short_title?: string; title_provenance?: string; title_model?: string }>(item: T, name: string): T {
  const { title_model: _drop, ...rest } = item;
  return { ...rest, short_title: name, title_provenance: 'human-edited' } as T;
}

function warnTitle(setId: string, operation: string, error: unknown, recovery: string): void {
  const e = error as Error;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'oped-title', level: 'warn', message: `${operation}: ${recovery} (set ${setId})`,
    error: { name: e?.name ?? 'Error', message: String(error), stack: e?.stack },
  });
  console.warn(`[OpEdTitle] ${operation}: ${recovery}`, error);
}

/** The AI draft for a set, or null when there is nothing to draft (a short title is there, no voice finished, or the headline is already short enough). */
async function draftFor(set: OpEdSet, setId: string): Promise<DraftedTitle | null> {
  const head = firstCompleteMember(set)?.headline.trim() ?? '';
  if (hasShortTitle(set) || head === '' || head.length <= OPED_TITLE_MAX_CHARS) return null; // the row shows a short headline as it is
  // Loaded here, not at the top: modelConfig imports the debate store (a load-time cycle risk, as in chatTitleRun.ts).
  const { getCritiqueModel } = await import('./useDebateStore/shared/modelConfig');
  const model = set.params?.model ? getCritiqueModel(set.params.model) : '';
  return draftShortTitle({
    kind: 'oped',
    text: titleSourceText(set),
    maxChars: OPED_TITLE_MAX_CHARS,
    model,
    generate: async (prompt: string) => {
      const r = await api.generateText(prompt, model, TITLE_TIMEOUT_MS, TITLE_TEMPERATURE, { maxTokens: TITLE_MAX_TOKENS, purpose: 'op-ed title' });
      return { text: r.text, ...(r.servedModel ? { model: r.servedModel } : {}) };
    },
    warn: (operation, error, recovery) => warnTitle(setId, operation, error, recovery),
  });
}

/** Sets already tried this session: a failed or refused draft is not retried on every open of an older set (one AI call each on hosted). A reload tries again. */
const attempted = new Set<string>();
/** For tests: forget which sets were tried. */
export function resetOpEdTitleAttempts(): void { attempted.clear(); }

/**
 * Draft the short title of a finished set and save it. Loads the CURRENT document before saving so a rename or a later edit that landed while the call was out
 * is kept (a human edit wins). The call uses the backend's cheap tier for the set's own model. Resolves true when a title was stored. Never throws.
 */
export async function runOpEdTitleDraft(setId: string, onStored?: () => void): Promise<boolean> {
  if (attempted.has(setId)) return false;
  attempted.add(setId);
  try {
    const drafted = await draftFor(await api.loadOpEdSet(setId), setId);
    if (drafted?.provenance !== 'ai-drafted') return false;
    const next = withOpEdShortTitle(await api.loadOpEdSet(setId), drafted); // a rename may have landed while the call was out
    if (!next) return false;
    await api.saveOpEdSet(next);
    onStored?.();
    return true;
  } catch (err) {
    // ADR-003: the record stays literally in the catch.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'oped-title', level: 'warn',
      message: `Op-ed title: non-critical, the row keeps showing the headline (set ${setId})`,
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    console.warn('[OpEdTitle] Op-ed title: non-critical, the row keeps showing the headline', err);
    return false;
  }
}
