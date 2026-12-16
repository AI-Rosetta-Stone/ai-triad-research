// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2284 (t/2243): the renderer's trigger of the lead-image pick. Once per debate, after its first synthesis is saved, and only when the
// debate has neither `lead_image` nor `lead_image_attempt`, this asks main/the server to pick and store one (`api.pickDebateLeadImage`,
// which takes the debate id and nothing else) and merges the answer into the in-memory debate, so the next save carries both fields
// (the full-object desktop save would otherwise drop them). Fire and forget: it never blocks or fails the synthesis; a failure is a WARN
// and changes nothing. A published community copy is skipped. Modelled on debateTitleRun.ts.
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** Debates this window has already asked for (once per debate); a failed ask is not retried until the debate is reopened. */
const asked = new Set<string>();

/** Test hook. */
export function __resetLeadImageAskedForTests(): void { asked.clear(); }

const hasSynthesis = (debate: any): boolean => Array.isArray(debate?.transcript) && debate.transcript.some((e: any) => e?.type === 'synthesis' && e.metadata?.synthesis);

/** The pick is wanted: this debate is open, is not a community copy, has a synthesis and neither field yet, and was not asked for already. */
function pickWanted(state: any, debateId: string): boolean {
  const debate = state.activeDebate;
  if (state.communityReadOnly || !debate || debate.id !== debateId) return false;
  if (debate.lead_image || debate.lead_image_attempt || !hasSynthesis(debate)) return false;
  return !asked.has(debateId);
}

/** The debate with the answer merged in: the image only when there is one, the attempt always. */
function mergeAnswer(debate: any, answer: { lead_image?: unknown; lead_image_attempt: unknown }): any {
  return { ...debate, ...(answer.lead_image ? { lead_image: answer.lead_image } : {}), lead_image_attempt: answer.lead_image_attempt };
}

/**
 * Ask for the lead image of the active debate and merge the answer. Call without awaiting after the synthesis save. Never throws.
 */
export async function runLeadImagePick(get: () => any, set: (partial: any) => void, debateId: string): Promise<void> {
  try {
    if (!pickWanted(get(), debateId)) return;
    asked.add(debateId);
    const answer = await api.pickDebateLeadImage(debateId);
    if (!answer) return;
    // The CURRENT debate, not the copy captured when the call started: the user may have switched debates, or the transcript moved on.
    const current = get().activeDebate;
    if (!current || current.id !== debateId) return;
    set({ activeDebate: mergeAnswer(current, answer) });
    await get().saveDebate('leadImage');
  } catch (err) {
    getGlobalRecorder()?.record({ type: 'system.error', debate_id: debateId, component: 'debate-store', level: 'warn', message: 'Lead image pick: Non-critical, the debate has no lead image', error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack } });
    console.warn('[LeadImage] Non-critical failure:', err);
  }
}
