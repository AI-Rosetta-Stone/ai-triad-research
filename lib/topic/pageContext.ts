// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * A page's topic context (t/2673; ruling t/2673#4). A web page never holds a topic's whole manifest: the server answers
 * `GET /api/topic` with an allow-listed projection (the PUBLIC FORM, no file names), and the page builds its context from that
 * plus the topic id. This file is the one definition of the public form (strict: an unknown key is refused, the opposite of the
 * manifest's loose objects), the builder (`createPageTopicContext`) and the projection (`toPublicTopic`, context to public form),
 * so the server and the page cannot drift.
 *
 * BROWSER-SAFE and PURE: no I/O, no node: import, no module state. A page's context has NO pack layout, so every member that
 * would return a pack path (or the manifest, or a file-name-derived value) throws an ActionableError with code
 * `page_context_no_pack_layout`. No guessed path is ever returned. Every throwing member is NON-ENUMERABLE, so `{ ...ctx }`,
 * `Object.keys`, `JSON.stringify` and a deep-equality helper never trip it. `ctx.hasPackLayout` says which kind a context is.
 */

import { z } from 'zod';
import { ActionableError } from '../debate/errors.js';
import {
  BDI_CATEGORIES, capitalise, deepFreeze,
  type CampInfo, type TopicContext,
} from './context.js';
import { BUILTIN_GLYPHS, CAMP_ROLES, CAMP_SLOTS, COMPAT_NAME, COMPAT_RECORD_IDS, CAMP_COLOR_PATTERN, CAMP_KEY, CAMP_PREFIX, GLYPH_PATH_PATTERN, TOPIC_LIMITS, plainText, type CampVariant, type CompatRecordId, type TopicId } from './schema.js';
import { parseIgnoringUnknownKeys } from './ignoreUnknown.js';
import { assertTopicId } from './topicId.js';
import { IntroFieldsSchema, type IntroFields } from './intro.js';
import type { TopicContent } from './context.js';
import type { WordingSlotId, WordingSlots } from './wording.js';


const PublicGlyphSchema = z.union([
  z.enum(BUILTIN_GLYPHS),
  z.strictObject({ paths: z.array(z.string().regex(GLYPH_PATH_PATTERN)).min(1).max(TOPIC_LIMITS.glyphPaths) }),
]);

const PublicVariantSchema = z.strictObject({ id: z.string().regex(CAMP_KEY), label: plainText(TOPIC_LIMITS.variantLabel), description: plainText(TOPIC_LIMITS.variantDescription) });

const PublicCampSchema = z.strictObject({
  key: z.string().regex(CAMP_KEY),
  prefix: z.string().regex(CAMP_PREFIX),
  label: plainText(TOPIC_LIMITS.campLabel),
  /** The RESOLVED short label (the manifest's, else the capitalised prefix). Optional on input: the builder resolves a missing one. */
  shortLabel: plainText(TOPIC_LIMITS.campShortLabel).optional(),
  role: z.enum(CAMP_ROLES),
  description: plainText(TOPIC_LIMITS.campDescription),
  wants: plainText(TOPIC_LIMITS.campWants).optional(),
  color: z.string().regex(CAMP_COLOR_PATTERN),
  glyph: PublicGlyphSchema,
  /** The palette slot, present only when the manifest declares them (all camps or none); absent means the camp's position. */
  slot: z.enum(CAMP_SLOTS).optional(),
  variants: z.array(PublicVariantSchema).max(TOPIC_LIMITS.variants),
});

/** The public form of a topic, as `GET /api/topic` answers it (the topic id travels beside it). STRICT. */
export const PublicTopicSchema = z.strictObject({
  name: plainText(TOPIC_LIMITS.name),
  issue: plainText(TOPIC_LIMITS.issue),
  domainPhrase: plainText(TOPIC_LIMITS.domainPhrase),
  subtopics: z.array(plainText(TOPIC_LIMITS.subtopic)).max(TOPIC_LIMITS.subtopics),
  /** The switcher line; absent means `issue`. */
  summary: plainText(TOPIC_LIMITS.summary).optional(),
  /** The intro copy (shown on Home and sign-in). The wording slots are NOT here: they are prompt material and reach a tool through its own route (t/2740#9). */
  intro: IntroFieldsSchema.optional(),
  modules: z.strictObject({ policyActions: z.boolean(), empiricalFactCheck: z.boolean() }),
  /** Stored names per camp for the records of ADR-0005 section 7, so a page can read records written under them. Present only for a pack that has the entry. */
  compat: z.strictObject({ campFields: z.record(z.string(), z.record(z.string(), z.string().regex(COMPAT_NAME))) }).optional(),
  camps: z.array(PublicCampSchema).min(TOPIC_LIMITS.camps.min).max(TOPIC_LIMITS.camps.max),
});

export type PublicTopic = z.infer<typeof PublicTopicSchema>;
export type PublicCamp = PublicTopic['camps'][number];

export const PAGE_CONTEXT_NO_PACK_LAYOUT = 'page_context_no_pack_layout';

/** A page camp variant: the public fields; `persona` throws. */
export interface PageCampVariant extends CampVariant {
  readonly persona: never;
}

/** A page camp: the public fields plus cssVar and nodePrefix; `taxonomyFile`, `persona` and `fileStem` throw. */
export interface PageCampInfo extends CampInfo {
  readonly variants: PageCampVariant[];
  readonly taxonomyFile: never;
  readonly persona: never;
  readonly fileStem: never;
}

/** A page's context: a TopicContext whose pack-layout members throw (see the file header). */
export interface PageTopicContext extends TopicContext {
  readonly hasPackLayout: false;
  readonly manifest: never;
  readonly packRoot: never;
  readonly taxonomyDir: never;
  readonly camps: readonly PageCampInfo[];
  campByKey(key: string): PageCampInfo | undefined;
  campByPrefix(prefix: string): PageCampInfo | undefined;
  campOfNodeId(nodeId: string): PageCampInfo | 'situations' | undefined;
  resolve(packPath: string): never;
  taxonomyFile(campKey: string, dir?: string): never;
  situationsFile(dir?: string): never;
  situationsFallbackFile(dir?: string): never;
  policyActionsFile(dir?: string): never;
  personaFiles(): never;
}

const PAGE_USE =
  'id, name, issue, domainPhrase, subtopics, modules, camps (key, prefix, label, shortLabel, role, description, wants, color, glyph, cssVar, nodePrefix, variants with id, label and description), ' +
  'campKeys, campByKey, campByPrefix, campOfNodeId, isNodeId, nodeIdPattern, campKeyList';

function noPackLayout(member: string): ActionableError {
  return new ActionableError({
    goal: 'Read a pack path from a topic context',
    problem: `"${member}" was read on a page's topic context, which is built from the server's public topic form and has no pack layout`,
    location: 'lib/topic/pageContext.ts',
    nextSteps: [
      `Check ctx.hasPackLayout before reading "${member}"; only the server, the desktop app and the default topic's whole-manifest context have it.`,
      `A page may use: ${PAGE_USE}.`,
    ],
    code: PAGE_CONTEXT_NO_PACK_LAYOUT,
  });
}

/** Define `names` on `target` as non-enumerable members that throw: a getter for a value, a function for a method. */
function defineThrowing(target: object, getters: readonly string[], methods: readonly string[], prefix = ''): void {
  for (const n of getters) Object.defineProperty(target, n, { enumerable: false, configurable: false, get: () => { throw noPackLayout(prefix + n); } });
  for (const n of methods) Object.defineProperty(target, n, { enumerable: false, configurable: false, value: () => { throw noPackLayout(`${prefix}${n}()`); } });
}

function pageVariant(v: PublicTopic['camps'][number]['variants'][number]): PageCampVariant {
  const out = { id: v.id, label: v.label, description: v.description };
  defineThrowing(out, ['persona'], [], 'camp variant ');
  return Object.freeze(out) as PageCampVariant;
}

function pageCamp(c: PublicCamp): PageCampInfo {
  const out = {
    key: c.key, prefix: c.prefix, label: c.label, shortLabel: c.shortLabel ?? capitalise(c.prefix),
    role: c.role, description: c.description, color: c.color, glyph: c.glyph,
    ...(c.wants !== undefined ? { wants: c.wants } : {}),
    variants: Object.freeze(c.variants.map(pageVariant)),
    cssVar: `--color-${c.prefix}`, nodePrefix: `${c.prefix}-`,
    ...(c.slot !== undefined ? { slot: c.slot } : {}),
  };
  defineThrowing(out, ['taxonomyFile', 'persona', 'fileStem'], [], 'camp ');
  return Object.freeze(out) as unknown as PageCampInfo;
}

/**
 * The page's TOLERANT read of the public form (Tech Lead p/35#620): unknown keys at any level are ignored (one message each, through `warn`), every per-field
 * check still applies. A client one release older than the server still loads a newer answer; `PublicTopicSchema` stays the strict check.
 */
export function parsePublicTopic(raw: unknown, warn?: (message: string) => void): PublicTopic {
  const parsed = parseIgnoringUnknownKeys(PublicTopicSchema, raw);
  if (!parsed.ok) throw parsed.error;
  if (parsed.ignored.length) warn?.(`the topic form carries keys this build does not know and ignored them (${parsed.ignored.slice(0, 8).join(', ')})`);
  return parsed.data;
}

/**
 * Build a page's context from a topic id and the public form. The form is read with `parsePublicTopic` (unknown keys ignored, with `warn`; any bad value throws the
 * schema's error) and the id is checked with `assertTopicId`. `content.wording` is supplied by a tool's own route; the public form never carries wording. Pure.
 */
export function createPageTopicContext(topicId: string, publicTopic: unknown, content: Pick<TopicContent, 'wording'> & { warn?: (message: string) => void } = {}): PageTopicContext {
  const id = assertTopicId(topicId) as TopicId;
  const form = deepFreeze(parsePublicTopic(publicTopic, content.warn));
  const camps = Object.freeze(form.camps.map((c) => pageCamp(c)));
  const byKey = new Map(camps.map((c) => [c.key, c]));
  const byPrefix = new Map(camps.map((c) => [c.prefix, c]));
  const nodeIdPattern = new RegExp(`^(${camps.map((c) => c.prefix).join('|')})-(${BDI_CATEGORIES.join('|')})-[0-9]{3}$`);
  const situationId = /^sit-[0-9]{3}$/;
  const nodeParts = new RegExp(`^([a-z]+)-(${BDI_CATEGORIES.join('|')})-[0-9]{3}$`);

  const ctx = {
    id,
    hasPackLayout: false as const,
    situationsPrefix: 'sit',
    name: form.name,
    issue: form.issue,
    domainPhrase: form.domainPhrase,
    subtopics: form.subtopics,
    compatNames: (recordId: CompatRecordId) => (form.compat && Object.hasOwn(form.compat.campFields, recordId) ? (form.compat.campFields[recordId] as Readonly<Record<string, string>>) : undefined),
    summary: form.summary ?? form.issue,
    // The wording slots are not in the public form; a tool's own route supplies them (t/2750), and until then every slot is absent.
    wordingSlots: deepFreeze(structuredClone(content.wording ?? {})) as Readonly<Partial<WordingSlots>>,
    wording: <K extends WordingSlotId>(id: K): WordingSlots[K] | undefined => (content.wording ? structuredClone(content.wording[id]) : undefined),
    intro: deepFreeze(structuredClone(form.intro ?? {})) as Readonly<Partial<IntroFields>>,
    camps,
    campKeys: Object.freeze(camps.map((c) => c.key)),
    nodeIdPattern,
    modules: Object.freeze({ policyActions: form.modules.policyActions, empiricalFactCheck: form.modules.empiricalFactCheck }),
    campByKey: (key: string) => byKey.get(key),
    campByPrefix: (prefix: string) => byPrefix.get(prefix),
    campOfNodeId(nodeId: string): PageCampInfo | 'situations' | undefined {
      if (situationId.test(nodeId)) return 'situations';
      const m = nodeParts.exec(nodeId);
      return m ? byPrefix.get(m[1]) : undefined;
    },
    isNodeId: (nodeId: string) => nodeIdPattern.test(nodeId) || situationId.test(nodeId),
    campKeyList: (separator = '|') => camps.map((c) => c.key).join(separator),
  };
  defineThrowing(ctx, ['manifest', 'packRoot', 'taxonomyDir'], ['resolve', 'taxonomyFile', 'situationsFile', 'situationsFallbackFile', 'policyActionsFile', 'personaFiles']);
  return Object.freeze(ctx) as unknown as PageTopicContext;
}

function compatOf(ctx: TopicContext): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const id of COMPAT_RECORD_IDS) { const names = ctx.compatNames(id); if (names) out[id] = { ...names }; }
  return out;
}

/** The public form of a context's topic: what `GET /api/topic` answers. Works on either kind of context, so the server and a test share it. */
export function toPublicTopic(ctx: TopicContext): PublicTopic {
  return PublicTopicSchema.parse({
    name: ctx.name,
    issue: ctx.issue,
    domainPhrase: ctx.domainPhrase,
    subtopics: [...ctx.subtopics],
    ...(Object.keys(compatOf(ctx)).length > 0 ? { compat: { campFields: compatOf(ctx) } } : {}),
    // Declared only: a summary equal to `issue` is the fallback, not a declaration.
    ...(ctx.summary !== ctx.issue ? { summary: ctx.summary } : {}),
    ...(Object.keys(ctx.intro).length > 0 ? { intro: structuredClone(ctx.intro) } : {}),
    modules: { policyActions: ctx.modules.policyActions, empiricalFactCheck: ctx.modules.empiricalFactCheck },
    camps: ctx.camps.map((c) => ({
      key: c.key, prefix: c.prefix, label: c.label, shortLabel: c.shortLabel, role: c.role, description: c.description, color: c.color,
      glyph: typeof c.glyph === 'string' ? c.glyph : { paths: [...c.glyph.paths] },
      ...(c.slot !== undefined ? { slot: c.slot } : {}),
      ...(c.wants !== undefined ? { wants: c.wants } : {}),
      variants: c.variants.map((v) => ({ id: v.id, label: v.label, description: v.description })),
    })),
  });
}

