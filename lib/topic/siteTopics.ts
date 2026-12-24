// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The site's topic list (the registry): which topics one site hosts and where each one lives (D-158; format proposed on t/1951#5,
 * confirmed by the TL). It is ONE app setting holding this JSON, set by the deployment template, so adding or removing a topic is a
 * reviewed deploy that goes to staging first. The server, the template's test and CI all parse it through `parseSiteTopicList`.
 *
 * No secret is in it: a private key stays in the Key Vault, and an installation id is not a secret. Every object is STRICT, so a field
 * named `privateKey` or `token` is refused instead of carried (the opposite of the manifest, whose unknown keys pass through). Site-wide
 * state (feature flags, quotas, stored keys, the allowlist) is not here.
 *
 * Isolation rules a schema cannot say, checked by the parser: ids are unique, `default` names an entry, no root has a '.' or '..' segment,
 * and no root of one topic (data or state) is the same as, inside, or around a root of another topic (a root inside another topic's root
 * would read or write that topic's data). The check compares TEXT: it cannot see symlinks, junctions or 8.3 short names, so the server must
 * still resolve real paths before it uses a root.
 * Browser-safe, like the rest of lib/topic's entry points that import this file.
 */

import { z } from 'zod';
import { normalizeStableId } from '../allowlist/identity.js';
import { ActionableError } from '../debate/errors.js';
import { PLAIN_TEXT, TOOL_TAB_IDS } from './schema.js';
import { isTopicId } from './topicId.js';

/** The list's own codes, asserted instead of English text. */
export const SITE_TOPICS_ERROR_CODES = [
  'site_topics_not_json', 'site_topics_invalid', 'site_topic_id_duplicate', 'site_topic_default_missing', 'site_topic_root_overlap',
] as const;
export type SiteTopicsErrorCode = (typeof SITE_TOPICS_ERROR_CODES)[number];

const topicId = z.string().refine(isTopicId, 'a topic id (3 to 40 lowercase letters, digits and hyphens; not a reserved name or a device name)');
/** A path segment that is '.' or '..' (either separator): the parser compares roots as text, so a root that climbs could hide an overlap. */
const CLIMBING = /(^|[\\/])\.{1,2}($|[\\/])/;
/** An absolute path: POSIX root, a drive letter, or a UNC share. A relative root would mean whatever the process's working directory is. */
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\)/;
const root = z.string().min(1).max(500).regex(PLAIN_TEXT, 'a path with no markup and no control characters')
  .refine((r) => ABSOLUTE.test(r), 'an absolute path')
  .refine((r) => !CLIMBING.test(r), "no '.' or '..' segment in a root");
/** `owner/name`: GitHub login and repository characters; an owner starts with a letter or digit, and '.' or '..' is not a name. */
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,99}\/(?!\.{1,2}$)[A-Za-z0-9_.-]{1,100}$/;
/** A branch name the site may create: letters, digits and `._-/`, no '..', no empty segment, no trailing '.', '/' or '.lock'. */
const BRANCH = /^(?!.*\.\.)(?!.*\/\/)(?!.*(\.lock|[./])$)[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
/** A GitHub App installation id: digits only. */
const INSTALLATION_ID = /^[0-9]{1,20}$/;
/** A reader id: an idp-qualified stable id, the admin allow-list's identity form (github:<id>, aad:<tid>-<oid>, google:<sub>; t/4328, t/4706, t/1171).
 *  The schema checks the FORM; whether a sign-in can produce an entry is the server's reachability check (taxonomy-editor principalName.ts). */
const READER_ID = /^(github:[A-Za-z0-9_-]{1,128}|aad:[A-Za-z0-9_-]{1,128}-[A-Za-z0-9_-]{1,128}|google:[A-Za-z0-9_-]{1,128})$/;

export const SiteTopicSchema = z.strictObject({
  id: topicId,
  dataRoot: root,
  stateRoot: root,
  repo: z.string().regex(REPO, 'owner/name').optional(),
  branch: z.string().regex(BRANCH, 'a branch name').optional(),
  installationId: z.string().regex(INSTALLATION_ID, 'digits only').optional(),
  /**
   * Absent means false, applied here so that no consumer picks its own default: a forgotten field never opens a topic to anonymous reading (PA, p/476#73).
   *
   * Wording rule (Security, t/3070#4): `true` publishes EVERY wording slot and persona file of the topic (`GET /api/topic/personas`); nothing marked private is
   * held back. A topic with wording that must not be public keeps this false and names who may read it in `readers` (without `readers`, admins only). The default
   * topic is public whatever this says. Never put secrets, personal data or unreleased material in wording slots or persona files.
   */
  anonymousReading: z.boolean().default(false),
  /**
   * Whether this topic's DERIVED files must exist for the topic to report ready: the embeddings file plus the dictionary, entities, organizations and edges files (t/2420,
   * renamed from `embeddings`, t/2357; TL ruling t/2418#5; no alias, nothing deployed used the old name, and `strictObject` now refuses it). Absent means 'required', applied
   * here like `anonymousReading`, so a forgotten field never lets an established topic that lost a file report ready. A new pack that has not produced them yet is marked
   * 'optional' by the operator, in this deployment list: the server cannot tell the two cases apart from the pack, and the pack manifest has no field for it (it is deployment configuration).
   */
  derived: z.enum(['required', 'optional']).default('required'),
  /**
   * Who may read a non-public topic (D-211 (b), t/2589): idp-qualified stable ids in the admin allow-list's form. Absent means [], applied here so no
   * consumer picks its own default; every entry is trimmed and case-folded here. The server enforces the rule: anonymousReading true makes the topic
   * public and readers is ignored; otherwise a signed-in caller reads only if admin or listed. An empty list means admins only (D-211 fallback).
   */
  readers: z.array(z.string().refine((s) => READER_ID.test(normalizeStableId(s)), 'a reader id: github:<id>, aad:<tid>-<oid> or google:<sub>'))
    .max(64).default([]).transform((rs) => rs.map(normalizeStableId)),
  /**
   * Which tools a hosted topic offers (t/2592, D-212): the word 'all', or a list of tool ids (TOOL_TAB_IDS) with no duplicates. Reading is always
   * offered and is not an id, so [] is a reading-only topic. Absent means [], applied here, so a forgotten field never offers a tool; the entry derived
   * from today's settings is the server's to derive as 'all' (t/2593).
   */
  tools: z.union([
    z.literal('all'),
    z.array(z.string().refine((id) => TOOL_TAB_IDS.includes(id), `a tool id: ${TOOL_TAB_IDS.join(', ')}`)).refine((ids) => new Set(ids).size === ids.length, 'no duplicate tool ids'),
  ]).default([]),
});
export type SiteTopic = z.infer<typeof SiteTopicSchema>;
/** The tools field's shape: the word 'all', or a list of tool ids (t/2592). Exported for the server and the client. */
export type SiteTopicTools = SiteTopic['tools'];

export const SiteTopicListSchema = z.strictObject({
  default: topicId,
  topics: z.array(SiteTopicSchema).min(1).max(50),
});
export type SiteTopicList = z.infer<typeof SiteTopicListSchema>;

export interface SiteTopicsIssue { code: SiteTopicsErrorCode; path: string; message: string }
export type SiteTopicsParseResult = { ok: true; list: SiteTopicList } | { ok: false; issues: SiteTopicsIssue[] };

const pathText = (p: readonly PropertyKey[]): string => p.map((x) => (typeof x === 'number' ? `[${x}]` : `.${String(x)}`)).join('').replace(/^[.]/, '');
/** A root compared the way the file systems do: separators unified, case folded, no trailing separator. */
const normalRoot = (r: string): string => r.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '').toLowerCase();
const overlaps = (a: string, b: string): boolean => a === b || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);

function crossChecks(list: SiteTopicList): SiteTopicsIssue[] {
  const out: SiteTopicsIssue[] = [];
  const seen = new Map<string, number>();
  list.topics.forEach((t, i) => {
    const first = seen.get(t.id);
    if (first !== undefined) out.push({ code: 'site_topic_id_duplicate', path: `topics[${i}].id`, message: `the id "${t.id}" is already topics[${first}]` });
    else seen.set(t.id, i);
  });
  if (!seen.has(list.default)) out.push({ code: 'site_topic_default_missing', path: 'default', message: `default "${list.default}" is not the id of any topic` });
  // Every root of a topic (data and state) against every root of every OTHER topic: topic B must not read the tree topic A writes its state into.
  // One topic's own dataRoot may equal its own stateRoot (production today).
  const roots = list.topics.map((t) => ({ data: normalRoot(t.dataRoot), state: normalRoot(t.stateRoot) }));
  for (let j = 1; j < roots.length; j++) {
    for (let i = 0; i < j; i++) {
      for (const fj of ['data', 'state'] as const) {
        for (const fi of ['data', 'state'] as const) {
          if (overlaps(roots[i][fi], roots[j][fj])) {
            out.push({ code: 'site_topic_root_overlap', path: `topics[${j}].${fj}Root`, message: `${fj}Root of topics[${j}] is the same as, or inside or around, the ${fi}Root of topics[${i}]` });
          }
        }
      }
    }
  }
  return out;
}

/** Parses the list from its setting text or from an already parsed value. Never throws; the list is deeply frozen. */
export function parseSiteTopicListResult(input: unknown): SiteTopicsParseResult {
  let raw = input;
  if (typeof input === 'string') {
    try { raw = JSON.parse(input); } catch (err) {
      // The position only: V8's message can quote the setting text itself ("Unexpected token 's', "{...}" is not valid JSON"), and a mistyped setting must not echo into a log or an error.
      const at = err instanceof Error ? /\bposition (\d+)/.exec(err.message)?.[1] : undefined;
      return { ok: false, issues: [{ code: 'site_topics_not_json', path: '', message: `the topic list is not JSON${at === undefined ? '' : ` (at position ${at})`}` }] };
    }
  }
  const parsed = SiteTopicListSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, issues: parsed.error.issues.map((i) => ({ code: 'site_topics_invalid' as const, path: pathText(i.path), message: i.message })) };
  const cross = crossChecks(parsed.data);
  if (cross.length > 0) return { ok: false, issues: cross };
  const topics: SiteTopic[] = parsed.data.topics.map((t) => Object.freeze({ ...t }));
  return { ok: true, list: Object.freeze({ default: parsed.data.default, topics: Object.freeze(topics) as SiteTopic[] }) };
}

/** Parse or throw an ActionableError (code = the first issue's code; up to 10 issues in the problem). */
export function parseSiteTopicList(input: unknown, source = 'the site topic list'): SiteTopicList {
  const r = parseSiteTopicListResult(input);
  if (r.ok) return r.list;
  const shown = r.issues.slice(0, 10).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message));
  throw new ActionableError({
    goal: `Read ${source}`,
    problem: `${r.issues.length} problem(s): ${shown.join('; ')}${r.issues.length > 10 ? '; …' : ''}`,
    location: source,
    nextSteps: ['Fix the setting in the deployment template (shape: docs/design, ADR-0004; t/1951#5), and check it on staging first.'],
    code: r.issues[0].code,
  });
}

/** The topics by id, as a Map (never a plain object: an id such as "constructor" must not reach an inherited member). */
export function siteTopicsById(list: SiteTopicList): ReadonlyMap<string, SiteTopic> {
  return new Map(list.topics.map((t) => [t.id, t]));
}

/** Whether a topic offers a tool (t/2592#5): 'all' offers everything; a reading-only topic offers nothing but reading, and reading is not an id. Server and client ask it the same way. */
export function topicOffers(topic: Pick<SiteTopic, 'tools'>, toolId: string): boolean {
  return topic.tools === 'all' || topic.tools.includes(toolId);
}
