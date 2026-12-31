// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3809, t/3839: which AI companies a Test my draft debate's text goes to, and the parts saved with that choice.

import type { BackendId } from '@lib/ai-client/types';
import { draftCheckCompany } from '@lib/debate/draftTest/host';
import { splitDraft } from '@lib/debate/draftTest/parts';
import type { DraftTest } from '@lib/debate/draftTest/types';
import { getModelRegistry } from '../../hooks/useDebateStore/shared/modelConfig';
import { DRAFT_PARTS_ENABLED } from './draftParts.flag';

/** The company that runs the debate, and the second one the author may let check the list. */
export interface DraftCompanies { run: BackendId; check?: BackendId }

/** A second company is offered only for a key the author holds. The free tier has one company: its pinned model's. */
export function draftCompanies(run: BackendId, hasKey: Readonly<Record<string, boolean>>, freeTier: boolean): DraftCompanies {
  const withKey = (Object.keys(hasKey) as BackendId[]).filter(b => hasKey[b]);
  const check = freeTier ? undefined : draftCheckCompany(run, withKey);
  return check ? { run, check } : { run };
}

/** The model registry's name for a company; the author's own Ollama server is not a company. */
export function companyName(backend: string): string {
  if (backend === 'ollama') return 'your Ollama server';
  return getModelRegistry().backends.find(b => b.id === backend)?.label ?? backend;
}

/** Design's words (t/3858#3). The app can't tell whether a Google key is billed. */
export const OWN_GOOGLE_KEY_NOTE = 'Note: if your Google key has no billing, Google may use your draft to improve its products, and people may read it. Google says not to send it confidential information.';

/** Design's words (t/3858#3, #5; D-343). */
export const MOONSHOT_NOTE = 'Note: Moonshot may train its models on your draft.';
export const DEEPSEEK_NOTE = 'Note: DeepSeek makes no promise not to train on your draft. It is a company in China, under Chinese law.';

/** The warning each company's terms call for, by backend id. */
export const COMPANY_NOTES: Readonly<Partial<Record<string, string>>> = { gemini: OWN_GOOGLE_KEY_NOTE, moonshot: MOONSHOT_NOTE, deepseek: DEEPSEEK_NOTE };

/** What the author must be told about the companies that will receive the draft: the runner's, and a second reader they kept. */
export function recipientWarnings({ run, check }: { run: string; check?: string }, useBoth: boolean): string[] {
  const receivers = [run, ...(check && useBoth ? [check] : [])];
  return receivers.flatMap(backend => COMPANY_NOTES[backend] ?? []);
}

/** The draft as parts, all on the agenda, with only the companies the author kept. Nothing is sent. */
export function newDraftTest(text: string, { run, check }: DraftCompanies, useBoth: boolean): DraftTest {
  const parts = splitDraft(text);
  return { agenda: parts.map(p => p.id), parts, ai_companies: { run, ...(check && useBoth && { check }) } };
}

/** What Start adds for a draft. `companies` is null unless the draft is to be cut into parts; then the debate keeps the
 *  model whose company the author was shown, and saves the parts with the choice. */
export function draftSetup(
  { drafting, useBoth }: { drafting: boolean; useBoth: boolean }, model: string, backend: BackendId,
  hasKey: Readonly<Record<string, boolean>>, freeTier: boolean,
): { companies: DraftCompanies | null; atStart: (text: string, override: string | undefined) => { debateModel: string | undefined; options: { draftTest?: DraftTest } } } {
  const companies = drafting && DRAFT_PARTS_ENABLED ? draftCompanies(backend, hasKey, freeTier) : null;
  return {
    companies,
    atStart: (text, override) => (companies
      ? { debateModel: model, options: { draftTest: newDraftTest(text, companies, useBoth) } }
      : { debateModel: override, options: {} }),
  };
}
