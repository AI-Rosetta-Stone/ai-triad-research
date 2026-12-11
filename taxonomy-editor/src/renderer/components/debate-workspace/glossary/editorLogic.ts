// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1532 (docs/ux/debate-glossary.md §3.1, §5): the pure parts of the Define-this-term editor and the Terms list.

import { countWords, GLOSSARY_LIMITS, type DebateGlossaryEntry } from './types';
import { uniqueGlossaryId } from '@lib/debate/debateGlossary';
import { normTerm } from './matcher';
import { GROUP_LABEL } from './linkPickerLogic';
import { entryLink } from '@lib/debate/glossaryLinks';
import { aliasBlockReason } from '@lib/entities/nameRules';
import type { EntityType, GlossaryLinkKind, OrganizationType, RegistryAddRequest } from '../../../bridge/debateGlossaryTypes';

/** The on-screen label of a transcript entry: the statement header shows `S${index + 1}` (DebateWorkspace statementId), so a
 *  stored 0-based index is always shown as S{index+1}, never raw (TL t/1532, p/11#250). */
export const turnLabel = (index: number): string => `S${index + 1}`;

/** Turn indexes as a short string of on-screen labels: runs collapse ('S23-S31'). */
export function formatTurns(turns: readonly number[]): string {
  const t = [...new Set(turns)].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < t.length;) {
    let j = i;
    while (j + 1 < t.length && t[j + 1] === t[j] + 1) j++;
    out.push(j - i >= 2 ? `${turnLabel(t[i])}-${turnLabel(t[j])}` : t.slice(i, j + 1).map(turnLabel).join(', '));
    i = j + 1;
  }
  return out.join(', ');
}

/** The card's turn list: 'From turns 22, 25, 30'; more than 6 shows the first 5 and '+N more'. Empty when there are none. */
export function fromTurnsParts(turns: readonly number[]): { shown: number[]; more: number } {
  const t = [...new Set(turns)].sort((a, b) => a - b);
  return t.length > 6 ? { shown: t.slice(0, 5), more: t.length - 5 } : { shown: t, more: 0 };
}

/** The editor's 'Appears in' line, or '' when the term appears nowhere. */
export function appearsInLine(turns: readonly number[]): string {
  const t = [...new Set(turns)].sort((a, b) => a - b);
  if (t.length === 0) return '';
  if (t.length <= 2) return `Appears in turn${t.length > 1 ? 's' : ''} ${t.map(turnLabel).join(' and ')}.`;
  return `Appears in turns ${turnLabel(t[0])}, ${turnLabel(t[1])} and ${t.length - 2} more.`;
}

export type WordTone = 'muted' | 'warn' | 'danger';
export function wordTone(words: number): WordTone {
  return words > GLOSSARY_LIMITS.definitionWords ? 'danger' : words > 50 ? 'warn' : 'muted';
}

/** The origin line on a text card (spec §3.1). */
export function originLine(e: DebateGlossaryEntry): string {
  if (e.origin === 'ai') return 'Generated from this debate';
  return e.drafted_by_ai ? 'Drafted by AI, edited by an admin' : 'Defined by an admin';
}

/** The Terms list's Source column. */
export function sourceLabel(e: DebateGlossaryEntry): string {
  if (e.origin === 'ai') return 'Generated';
  if (e.added_to_registry) return `Admin, added to ${GROUP_LABEL[e.added_to_registry]}`;
  return e.drafted_by_ai ? 'AI draft, edited' : 'Admin';
}

export function entryId(term: string, taken: ReadonlySet<string>): string {
  return uniqueGlossaryId(term, new Set(taken));
}

/** The fields "Also add it to <registry>" needs besides the term (Design §12.9; the contract's closed lists). */
export interface AddFields { entityType: EntityType | ''; orgType: OrganizationType | ''; shortName: string; url: string; headquarters: string; founded: string }
export const EMPTY_ADD_FIELDS: AddFields = { entityType: '', orgType: '', shortName: '', url: '', headquarters: '', founded: '' };

export interface EditorForm {
  term: string;
  aliases: string[];
  /** 'link': the entry points at a registry item (entity, organization, vocabulary term, lineage item). 'text': the admin's own definition. */
  choice: 'link' | 'text';
  link: { kind: GlossaryLinkKind; id: string } | null;
  definition: string;
  /** The text began as an AI draft (and was not discarded for the admin's own). */
  draftedByAi: boolean;
  /** 'Write a definition': what kind of thing it is (a label only; null = none). */
  termKind: GlossaryLinkKind | null;
  /** Tick of 'Also add it to <registry>'; the fields it needs. */
  alsoAdd: boolean;
  addFields: AddFields;
}

export const formFromEntry = (e: DebateGlossaryEntry | undefined, term: string): EditorForm => ({
  term: e?.term ?? term,
  aliases: e?.aliases ?? [],
  // A new term starts on Link: the search decides (spec 5, 5.1); an empty result keeps the panel with its 'Write a definition instead'.
  choice: !e || e.kind === 'entity' ? 'link' : 'text',
  link: e ? entryLink(e) ?? null : null,
  definition: e?.definition ?? '',
  draftedByAi: e?.drafted_by_ai === true,
  termKind: e?.term_kind ?? null,
  alsoAdd: false,
  addFields: EMPTY_ADD_FIELDS,
});

/** Names the registry-add would refuse (the same rule the write applies), by surface, with the wording of the write-time refusal. Only when 'Also add' is ticked. */
export function blockedNames(f: EditorForm): Record<string, string> {
  if (f.choice !== 'text' || !f.alsoAdd) return {};
  const out: Record<string, string> = {};
  for (const surface of [f.term.trim(), ...f.aliases]) {
    const reason = surface ? aliasBlockReason(surface) : undefined;
    if (reason) out[surface] = `“${surface}” ${reason}`;
  }
  return out;
}

export interface FormProblem { field: 'term' | 'aliases' | 'definition' | 'link' | 'type'; message: string }

export function validateForm(f: EditorForm): FormProblem | null {
  const term = f.term.trim();
  if (term.length < 1 || term.length > GLOSSARY_LIMITS.termMax) return { field: 'term', message: 'Term: must be 1 to 80 characters.' };
  if (f.aliases.length > GLOSSARY_LIMITS.aliasMax) return { field: 'aliases', message: 'Up to 10 names.' };
  if (f.choice === 'link') return f.link ? null : { field: 'link', message: 'Choose what to link to.' };
  const words = countWords(f.definition);
  if (words === 0) return { field: 'definition', message: 'Definition: write one, or draft one with AI.' };
  if (words > GLOSSARY_LIMITS.definitionWords) return { field: 'definition', message: 'The limit is 60 words.' };
  const blocked = Object.values(blockedNames(f))[0];
  if (blocked) return { field: 'aliases', message: blocked };
  if (f.alsoAdd && f.termKind === 'entity' && !f.addFields.entityType) return { field: 'type', message: 'Type: choose what kind of entity it is.' };
  if (f.alsoAdd && f.termKind === 'organization' && !f.addFields.orgType) return { field: 'type', message: 'Type: choose what kind of organization it is.' };
  return null;
}

/** The admin entry this form saves. A save replaces the same-id entry; the caller removes the old one. */
export function buildAdminEntry(f: EditorForm, o: { id: string; turns: number[]; now: string; model?: string; promptVersion?: string }): DebateGlossaryEntry {
  const base = {
    id: o.id, term: f.term.trim(), aliases: f.aliases, origin: 'admin' as const,
    source_turns: o.turns, first_turn: o.turns.length ? Math.min(...o.turns) : undefined, updated_at: o.now,
  };
  if (f.choice === 'link' && f.link) {
    return { ...base, kind: 'entity', link: f.link, ...(f.link.kind === 'entity' ? { entity_ref: f.link.id } : {}) };
  }
  return {
    ...base, kind: 'text', definition: f.definition.trim(),
    ...(f.termKind ? { term_kind: f.termKind } : {}),
    ...(f.draftedByAi ? { drafted_by_ai: true, model: o.model, prompt_version: o.promptVersion } : {}),
  };
}

/** The registry-add this form asks for, or null (ticked on 'Write a definition' with a kind that has a registry). At most one per save. */
export function buildRegistryAdd(f: EditorForm, entryId: string): RegistryAddRequest | null {
  if (f.choice !== 'text' || !f.alsoAdd || !f.termKind) return null;
  const a = f.addFields;
  if (f.termKind === 'vocabulary') return { entryId, kind: 'vocabulary' };
  if (f.termKind === 'entity') return a.entityType ? { entryId, kind: 'entity', fields: { entity_type: a.entityType } } : null;
  if (f.termKind === 'organization') {
    if (!a.orgType) return null;
    const founded = Number.parseInt(a.founded, 10);
    return {
      entryId, kind: 'organization',
      fields: { type: a.orgType, ...(a.shortName.trim() ? { short_name: a.shortName.trim() } : {}), ...(a.url.trim() ? { url: a.url.trim() } : {}), ...(a.headquarters.trim() ? { headquarters: a.headquarters.trim() } : {}), ...(Number.isFinite(founded) ? { founded } : {}) },
    };
  }
  return null;
}

export type SaveFailure =
  | { kind: 'conflict'; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'field'; field: string; message: string }
  | { kind: 'network'; message: string }
  /** t/1885: the desktop refused the save with an ActionableError (a flag off, a rule). The reason is shown as it is; retrying cannot help. */
  | { kind: 'refused'; message: string };

/** t/1885: the problem line of a desktop ActionableError that came over IPC ("Error invoking remote method 'x': ActionableError: Goal: .. Error: <problem> Location: .."), or null when the error is not one. */
export function actionableReason(message: string): string | null {
  if (!/ActionableError/.test(message)) return null;
  const line = /^\s*Error:\s+(.+)$/m.exec(message)?.[1]?.trim();
  if (!line) return null;
  if (/GLOSSARY_LINK_KINDS/.test(line)) return "Linking to organizations and vocabulary isn't enabled in this build.";
  const sentence = (/^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line).trim();
  return sentence.charAt(0).toUpperCase() + sentence.slice(1) + (/[.!?]$/.test(sentence) ? '' : '.');
}

/** Map a bridge error (typed `.status`, `.field`) to the spec's §5.3 outcomes. */
export function mapSaveError(err: unknown): SaveFailure {
  const e = err as { status?: number; httpStatus?: number; field?: string; message?: string };
  const status = e?.status ?? e?.httpStatus;
  // The desktop signals a version mismatch with an ActionableError, not a status.
  if (status === 409 || /changed since it was loaded/i.test(e?.message ?? '')) return { kind: 'conflict', message: "Someone else changed this debate's glossary. Reload to see their changes." };
  if (status === 403) return { kind: 'forbidden', message: 'You no longer have permission to edit this glossary.' };
  if (status === 400) {
    const msg = e.message?.trim();
    return { kind: 'field', field: e.field ?? '', message: msg || "The server refused this entry." };
  }
  const reason = actionableReason(e?.message ?? '');
  if (reason) return { kind: 'refused', message: reason };
  return { kind: 'network', message: "Couldn't save. Your text is still here. Try again." };
}

/** Whether the form differs from where it opened (Escape asks only then). */
export function isDirty(a: EditorForm, b: EditorForm): boolean {
  return a.term !== b.term || a.definition !== b.definition || a.choice !== b.choice
    || a.termKind !== b.termKind || a.alsoAdd !== b.alsoAdd || a.link?.kind !== b.link?.kind || a.link?.id !== b.link?.id || a.aliases.join('\n') !== b.aliases.join('\n');
}
