// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Glossary links (t/1616, HLD docs/design/t1616-glossary-link-kinds-hld.md §3, §5, §10, §11.5): the flag, the one
 * reader of an entry's link, the write-time existence check and the card resolver.
 *
 * The resolver never copies a registry record. Each card is a positive allowlist of named fields (HLD §10.3):
 * organization and dictionary records hold internal fields that must not reach a public reader.
 */

import {
  GLOSSARY_LINK_KIND_LIST,
  type DebateGlossary,
  type DebateGlossaryEntry,
  type GlossaryIssue,
  type GlossaryLink,
  type GlossaryLinkKind,
} from './debateGlossary.js';

/**
 * GLOSSARY_LINK_KINDS (HLD §10.1): whether non-entity links may be written. Off unless the variable is exactly
 * '1' or 'true' (case-insensitive). Pure: the caller passes `process.env`.
 */
export function glossaryLinkKindsEnabled(env: Record<string, string | undefined>): boolean {
  const v = env.GLOSSARY_LINK_KINDS;
  if (typeof v !== 'string') return false;
  const t = v.trim().toLowerCase();
  return t === '1' || t === 'true';
}

/** The single reader of an entry's link: `link` wins, else an older `entity_ref`, else none. */
export function entryLink(entry: Pick<DebateGlossaryEntry, 'link' | 'entity_ref'>): GlossaryLink | undefined {
  if (entry.link) return { kind: entry.link.kind, id: entry.link.id };
  if (entry.entity_ref) return { kind: 'entity', id: entry.entity_ref };
  return undefined;
}

/** The fields a writer sets for a link: `entity_ref` too for kind 'entity', so older readers keep working (HLD §3). */
export function linkFields(link: GlossaryLink): { link: GlossaryLink; entity_ref?: string } {
  const l = { kind: link.kind, id: link.id };
  return link.kind === 'entity' ? { link: l, entity_ref: link.id } : { link: l };
}

/**
 * Minimal shape of a registry record the resolver reads. Extra fields on the real record are ignored, never copied.
 * (PI D-80, HLD §12: an item created from a glossary is a normal registry item, live at once. Nothing is proposed,
 * so there is no per-debate scoping.)
 */
export interface RegistryRecord {
  [key: string]: unknown;
  /** Entities carry 'approved', 'proposed', 'deprecated' ...; only 'approved' resolves for an entity. */
  status?: string;
  /** Set on an entity merged into another: it never resolves. */
  merged_into?: string;
}

export interface LineageRecord {
  /** The exact mapping key. The resolver refuses a record whose name differs from the link id. */
  name: string;
  l1_label?: string;
  l2_label?: string;
}

/**
 * Synchronous lookups over already-loaded registries. A kind whose registry failed to load is simply absent:
 * its links resolve found:false with a WARN, never an error.
 */
export interface LinkRegistries {
  entity?: (id: string) => RegistryRecord | undefined;
  organization?: (id: string) => RegistryRecord | undefined;
  /** Keyed by canonical_form (the id without its 'term:' prefix). */
  vocabulary?: (canonicalForm: string) => RegistryRecord | undefined;
  lineage?: (name: string) => LineageRecord | undefined;
}

/** The card a reader renders. `fields` holds only the allowlisted keys for the kind. */
export interface LinkCard {
  kind: GlossaryLinkKind;
  id: string;
  label: string;
  /** One line shown under the label (the description or definition). */
  summary?: string;
  found: boolean;
  fields?: Record<string, string>;
}

/** The named fields each card may carry (HLD §10.3). Anything else on a record is dropped. */
export const LINK_CARD_FIELDS: Readonly<Record<GlossaryLinkKind, readonly string[]>> = {
  entity: ['name', 'entity_type', 'description'],
  organization: ['name', 'short_name', 'type', 'description'],
  vocabulary: ['canonical_form', 'display_form', 'definition'],
  lineage: ['name', 'l1_label', 'l2_label'],
};

type Warn = (message: string) => void;

/**
 * Length caps on every card string (Security, t/1619): a registry record can hold an arbitrarily long value, and a card is
 * served to anonymous readers. Names, labels and short fields are cut at 120 characters; a description or definition at 600.
 * A cut value ends in an ellipsis and is never longer than its cap.
 */
export const LINK_CARD_MAX_SHORT_CHARS = 120;
export const LINK_CARD_MAX_TEXT_CHARS = 600;
const LONG_TEXT_FIELDS: readonly string[] = ['description', 'definition'];

function capText(v: string, max: number): string {
  const t = v.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

function str(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? capText(v, max) : undefined;
}

function pickFields(kind: GlossaryLinkKind, rec: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of LINK_CARD_FIELDS[kind]) {
    const v = str(rec[f], LONG_TEXT_FIELDS.includes(f) ? LINK_CARD_MAX_TEXT_CHARS : LINK_CARD_MAX_SHORT_CHARS);
    if (v !== undefined) out[f] = v;
  }
  return out;
}

/**
 * Whether a record may be served. An entity resolves only when its status is exactly 'approved' and it was not merged into
 * another (a deprecated, proposed, rejected or merged entity is found:false on every read). Other registries have no approval
 * state; a record they mark 'proposed' still never resolves.
 */
function isApproved(kind: GlossaryLinkKind, rec: RegistryRecord): boolean {
  if (kind === 'entity') return rec.status === 'approved' && !rec.merged_into;
  return rec.status !== 'proposed';
}

function notFound(link: GlossaryLink, warn: Warn | undefined, why: string): LinkCard {
  warn?.(`glossary link ${link.kind}:${link.id} did not resolve (${why}); rendering the term without a card`);
  return { kind: link.kind, id: link.id, label: link.id, found: false };
}

function lookup(link: GlossaryLink, registries: LinkRegistries): { rec?: Record<string, unknown>; why?: string } {
  const fn = registries[link.kind];
  if (!fn) return { why: `the ${link.kind} registry is not loaded` };
  let rec: RegistryRecord | LineageRecord | undefined;
  try {
    rec = link.kind === 'vocabulary'
      ? registries.vocabulary?.(link.id.replace(/^term:/, ''))
      : (fn as (id: string) => RegistryRecord | LineageRecord | undefined)(link.id);
  } catch (err) {
    return { why: `lookup failed: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (!rec) return { why: 'no such item' };
  if (link.kind === 'lineage') {
    // exact key only: a lookup that returns a near-duplicate name must not resolve (HLD §10.4)
    return (rec as LineageRecord).name === link.id ? { rec: rec as unknown as Record<string, unknown> } : { why: 'lineage name is not an exact key' };
  }
  if (!isApproved(link.kind, rec as RegistryRecord)) return { why: 'item is not approved or was merged' };
  return { rec: rec as Record<string, unknown> };
}

function labelOf(kind: GlossaryLinkKind, fields: Record<string, string>, fallback: string): string {
  if (kind === 'vocabulary') return fields.display_form ?? fields.canonical_form ?? fallback;
  return fields.name ?? fallback;
}

function summaryOf(kind: GlossaryLinkKind, fields: Record<string, string>): string | undefined {
  if (kind === 'vocabulary') return fields.definition;
  if (kind === 'lineage') return [fields.l1_label, fields.l2_label].filter(Boolean).join(' › ') || undefined;
  return fields.description;
}

/**
 * Resolves a link to a card. Never throws. An unresolved link is `found:false` with a WARN naming the ref.
 * An item that is not approved (an entity still marked proposed) does not resolve.
 */
export function resolveLinkCard(link: GlossaryLink, registries: LinkRegistries, warn?: Warn): LinkCard {
  if (!(GLOSSARY_LINK_KIND_LIST as readonly string[]).includes(link.kind)) return notFound(link, warn, 'unknown kind');
  const { rec, why } = lookup(link, registries);
  if (!rec) return notFound(link, warn, why ?? 'unresolved');
  const fields = pickFields(link.kind, rec);
  return { kind: link.kind, id: link.id, label: labelOf(link.kind, fields, link.id), summary: summaryOf(link.kind, fields), found: true, fields };
}

/**
 * Write-time existence check (HLD §10.2): one issue per entry whose link does not resolve (a registry item that exists and is approved).
 * Run it after `validateDebateGlossary` on the server PUT and the desktop save.
 */
export function checkGlossaryLinksExist(glossary: DebateGlossary, registries: LinkRegistries): GlossaryIssue[] {
  const issues: GlossaryIssue[] = [];
  glossary.entries.forEach((e, i) => {
    const link = entryLink(e);
    if (!link) return;
    const { rec, why } = lookup(link, registries);
    if (!rec) issues.push({ field: `entries[${i}].link`, message: `${link.kind} '${link.id}' does not exist (${why ?? 'unresolved'})` });
  });
  return issues;
}

/** Builds the lineage lookup from the loaded file: own-property, case-sensitive, no fuzzy match (HLD §10.4). */
export function makeLineageLookup(data: {
  mapping: Record<string, { l1?: string; l2?: string }>;
  categories?: { id: string; label: string }[];
  level2_categories?: { id: string; label: string }[];
}): (name: string) => LineageRecord | undefined {
  const l1 = new Map((data.categories ?? []).map(c => [c.id, c.label]));
  const l2 = new Map((data.level2_categories ?? []).map(c => [c.id, c.label]));
  return (name: string) => {
    if (!Object.hasOwn(data.mapping, name)) return undefined;
    const m = data.mapping[name];
    return { name, l1_label: m.l1 ? l1.get(m.l1) : undefined, l2_label: m.l2 ? l2.get(m.l2) : undefined };
  };
}
