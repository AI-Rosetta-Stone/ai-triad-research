// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The topic manifest (`topic.json`) schema: the one contract through which the platform reads a topic pack (platform
 * separation, t/1931; design agreed on t/1943#2, #7, #8, #11; HLD docs/design/HLD-platform-topic-separation.md).
 *
 * Zod is the source of truth and the types are inferred (ADR-0002). A JSON Schema is generated from it
 * (taxonomy/schemas/topic.schema.json, see jsonSchema.ts) for PowerShell and the data repository's CI. JSON Schema cannot say
 * the cross-field rules or run the refinements, so those travel as the shared vectors in __fixtures__/topic-manifest-cases.json,
 * each with a stable error code (TOPIC_ERROR_CODES) that every runtime asserts.
 *
 * Rules a schema cannot enforce but the pack must keep: `topic.id`, a camp's `key` and a camp's `prefix` are FROZEN once the
 * pack has debates or nodes. They are the stored speaker ids and the node-id prefix. A change needs a data migration, and the
 * data repository's CI (t/1965) compares a manifest with the previous one.
 *
 * Every object is a looseObject: unknown keys pass through, so an older build round-trips a newer build's fields instead of
 * deleting them (the e/183 lesson). A partner team's manifest is UNTRUSTED: every string a screen shows is plain text, colours
 * and glyph paths have a strict charset, and every path is a relative pack path with a fixed segment pattern.
 */

import { z } from 'zod';

/** The MAJOR format this build reads. Additive changes inside a major do not bump it. */
export const TOPIC_PACK_FORMAT = 1;

/** Stable codes every runtime asserts instead of English text. `schema_invalid` covers every structural failure (the path says where). */
export const TOPIC_ERROR_CODES = [
  'manifest_not_object', 'pack_format_missing', 'pack_format_invalid', 'pack_format_newer', 'schema_invalid',
  'camp_key_duplicate', 'camp_prefix_duplicate', 'camp_label_duplicate', 'camp_file_duplicate',
  'camp_key_reserved', 'camp_prefix_reserved', 'path_duplicate', 'variant_id_duplicate', 'path_reserved_name', 'taxonomy_file_reserved',
  'camp_slot_duplicate', 'camp_slot_partial',
] as const;
export type TopicErrorCode = (typeof TOPIC_ERROR_CODES)[number];

/** A lowercase slug; frozen once written (TL t/1940#3). */
export const TOPIC_ID = /^[a-z][a-z0-9-]{1,38}[a-z0-9]$/;
/** An object key, a speaker id and a file-name stem: no separator, no dot. */
export const CAMP_KEY = /^[a-z][a-z0-9_]{1,29}$/;
/** The first part of {prefix}-{category}-{NNN}. */
export const CAMP_PREFIX = /^[a-z]{2,6}$/;
/** Id prefixes the platform owns. */
export const RESERVED_PREFIXES: readonly string[] = ['sit', 'pol', 'ent', 'org', 'cc', 'term'];
/**
 * Tab ids of the app's tools and non-camp views (renderer `ToolId` and `TabId`; 'rosetta-stone' has a hyphen, so it can never be a camp key). A camp
 * whose key equals one would shadow the tool in placeOf, campTabs and activateTool, which read the topic's camp keys and treat any key they find as a
 * camp (t/2206, TL review of #7289). Adding a tool or a tab means adding its id here. The four the hosted energy policy pilot adds (t/2592, D-212:
 * Edge Browser, Policy Dashboard, Vocabulary, Intellectual Lineage) are underscored because CAMP_KEY forbids a hyphen, and a reserved key that cannot
 * be a camp key reserves nothing (reservedCampKeys.test.ts refuses it).
 */
export const TOOL_TAB_IDS: readonly string[] = ['debate', 'chat', 'opeds', 'inquiry', 'taxonomy', 'conflicts', 'cruxes', 'summaries', 'validation', 'organizations', 'edge_browser', 'policy_dashboard', 'vocabulary', 'lineage'];
/** Camp keys the platform owns ('situations' is the situations layer's own key in the renderer, 'user' a speaker id) and every tool tab id. */
export const RESERVED_CAMP_KEYS: readonly string[] = ['situations', 'user', ...TOOL_TAB_IDS];
export const CAMP_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const COLOR = CAMP_COLOR_PATTERN;
export const GLYPH_PATH_PATTERN = /^[MmLlHhVvCcSsQqTtAaZz0-9eE.,+ -]{1,400}$/;
const SVG_PATH_D = GLYPH_PATH_PATTERN;
/** A directory inside the pack (the taxonomy directory): 1 to 6 segments, no dot, no separator but '/', no segment starting with '-' (t/2144). */
export const PACK_DIR = /^([A-Za-z0-9_][A-Za-z0-9_-]{0,59}[/]){0,5}[A-Za-z0-9_][A-Za-z0-9_-]{0,59}$/;
/** A file inside the pack: a PACK_DIR-style path whose last segment may carry up to three extensions. */
export const PACK_PATH = /^([A-Za-z0-9_][A-Za-z0-9_-]{0,59}[/]){0,5}[A-Za-z0-9_][A-Za-z0-9_-]{0,59}([.][a-z0-9]{1,16}){0,3}$/;
/** A file NAME inside the active taxonomy directory: one segment. */
export const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,59}([.][a-z0-9]{1,16}){0,3}$/;
/** A Windows device name as a segment stem (the part before the first '.', any case): opening `con.json` or `COM1` reaches the device, not a file (t/2144). */
const DEVICE_STEM = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
/** True when any segment of a pack path (or file name) has a Windows device name as its stem. */
export function hasReservedDeviceName(packPath: string): boolean {
  return packPath.split('/').some((segment) => DEVICE_STEM.test(segment.split('.')[0]));
}

/**
 * The names the platform's own files take in a pack's taxonomy directory (t/2222, PA t/2202#11). The convention is: these sit beside the camp files under FIXED names and
 * the manifest has no field for them; a manifest that names a camp, situations or policy file one of them would make a loader read one file as two things, so the
 * validator refuses it (code taxonomy_file_reserved). 'policy_actions.json' is NOT here: the manifest names that file (modules.policyActions.file). Taken from the code
 * that opens or skips these names (lib/debate, lib/linkTargets, taxonomy-editor main, scripts/AITriad, scripts/embed_taxonomy.py SKIP_FILES); a test compares this list
 * with the Python embedder's. Compared without case, since the file systems that host packs fold case.
 */
export const RESERVED_TAXONOMY_FILES: readonly { readonly name: string; readonly what: string }[] = Object.freeze([
  { name: 'edges.json', what: 'the edge registry and edge instances between nodes (AIF edge types); written by edge discovery' },
  { name: '_archived_edges.json', what: 'edges retired from edges.json; written by the edge tools' },
  { name: 'edge_discovery_log.json', what: 'the log of one edge-discovery run' },
  { name: 'embeddings.json', what: 'the node embeddings envelope; written by the embedder' },
  { name: 'interpretation_embeddings.json', what: 'embeddings of situation interpretations; written by the embedder' },
  { name: 'entity_embeddings.json', what: 'embeddings of the glossary entities' },
  { name: 'synthetic', what: 'the DIRECTORY of synthetic corpus and embedding files (corpus_<prefix>.json, embeddings_<prefix>.npy)' },
  { name: 'lineage_categories.json', what: 'the intellectual-lineage category mapping' },
  { name: 'entities.json', what: 'the glossary entity registry' },
  { name: 'entity_mentions.json', what: 'where each glossary entity is mentioned' },
  { name: 'entity_extraction_log.json', what: 'the log of one entity-extraction run' },
  { name: 'organizations.json', what: 'the organization registry' },
  { name: 'organization_edges.json', what: 'edges between organizations and nodes' },
  { name: 'organization_stance_claims.json', what: 'stage-1 organization stance claims' },
  { name: 'source_evidence_index.json', what: 'the index of source evidence per node' },
  { name: 'source_index.json', what: 'the node-to-source index (Build-NodeSourceIndex)' },
  { name: 'sources-index.json', what: 'the sources index a per-topic reader reads; written by the source-index store (t/2592#3, PA)' },
  { name: 'similarity-cache.json', what: 'the cache of pairwise node similarities' },
  { name: 'pov-tag-proposals.json', what: 'proposed camp tags awaiting review (the pov-tags check)' },
  { name: 'aggregated-cruxes.json', what: 'the cruxes aggregated across debates' },
  { name: 'cc-to-sit-mapping.json', what: 'the old cc-NNN to sit-NNN id mapping written by the migration (an artefact of the AI topic; this entry goes when the cross-cutting fallback is retired, PA t/2222)' },
]);
const RESERVED_TAXONOMY_NAMES: ReadonlySet<string> = new Set(RESERVED_TAXONOMY_FILES.map((f) => f.name.toLowerCase()));
/** True when a taxonomy-directory file name is one of the platform's fixed names (any case). */
export function isReservedTaxonomyFile(name: string): boolean {
  return RESERVED_TAXONOMY_NAMES.has(name.toLowerCase());
}

/** No markup and no control characters: the glossary plain-text rule. A regex (not a refine) so the generated JSON Schema carries it as a pattern. */
export const PLAIN_TEXT = /^[^<>\u0000-\u001f\u007f-\u009f\u2028\u2029]+$/;
/** The bounds of the manifest's public fields, defined once: the manifest schema and the page's public form (pageContext.ts) both read them. */
export const TOPIC_LIMITS = {
  name: 80, issue: 300, summary: 140, domainPhrase: 60, subtopic: 80, subtopics: 50,
  campLabel: 40, campShortLabel: 8, campDescription: 600, campWants: 140, camps: { min: 2, max: 5 }, variants: 10, variantLabel: 40, variantDescription: 600, glyphPaths: 6,
} as const;
/** The camp roles; the manifest's camp and the page's public camp both use this one list. */
export const CAMP_ROLES = ['for', 'against', 'skeptic', 'other'] as const;
export const plainText = (max: number) => z.string().trim().min(1).max(max).regex(PLAIN_TEXT, 'plain text only (no markup, no control characters)');
const packPath = z.string().regex(PACK_PATH, 'a relative file path inside the pack');
const packDir = z.string().regex(PACK_DIR, 'a relative directory inside the pack');
const fileName = z.string().regex(FILE_NAME, 'a file name');

/** The camp palette slots (Design t/2745; teal is reserved for Situations). Colour on screen is a slot, never the hex. A camp without one takes the slot of its position in this order. */
export const CAMP_SLOTS = ['orange', 'blue', 'purple', 'rose', 'olive'] as const;
export type CampSlot = (typeof CAMP_SLOTS)[number];

/** The stored records that name a camp by something other than its key, and so may carry a compatibility entry (ADR-0005 section 7). A closed list the platform owns. */
export const COMPAT_RECORD_IDS = ['summary.unmapped_concept', 'node.steelman_vulnerability', 'organization.pov_alignment_derived'] as const;
export type CompatRecordId = (typeof COMPAT_RECORD_IDS)[number];
/** A stored field name in a compatibility entry: a letter, then letters, digits, space, underscore or hyphen, 1 to 80 characters. */
export const COMPAT_NAME = /^[A-Za-z][A-Za-z0-9 _-]{0,79}$/;

/** Platform-owned glyph names (Design owns the list), or the inner paths of a 24x24 stroke-rendered icon. */
export const BUILTIN_GLYPHS = ['flame', 'shield', 'question', 'circle', 'square', 'triangle', 'diamond', 'star'] as const;
const glyph = z.union([
  z.enum(BUILTIN_GLYPHS),
  z.looseObject({ paths: z.array(z.string().regex(SVG_PATH_D)).min(1).max(TOPIC_LIMITS.glyphPaths) }),
]);

const campVariant = z.looseObject({
  id: z.string().regex(CAMP_KEY),
  label: plainText(TOPIC_LIMITS.variantLabel),
  description: plainText(TOPIC_LIMITS.variantDescription),
  persona: packPath,
});

const camp = z.looseObject({
  key: z.string().regex(CAMP_KEY),
  prefix: z.string().regex(CAMP_PREFIX),
  label: plainText(TOPIC_LIMITS.campLabel),
  /** Default: the prefix, capitalised ('Acc'). */
  shortLabel: plainText(TOPIC_LIMITS.campShortLabel).optional(),
  role: z.enum(CAMP_ROLES),
  description: plainText(TOPIC_LIMITS.campDescription),
  /** t/3965: one line on what this viewpoint wants, shown to a reader beside its name. Screen text only: it goes into no
   *  prompt (feeding it to a model is a prompt change, Comp-Linguist reviews). Absent: show the name only, never `description`. */
  wants: plainText(TOPIC_LIMITS.campWants).optional(),
  color: z.string().regex(COLOR),
  glyph,
  /** The palette slot the screens draw this camp in (t/2740#7). Either every camp declares one or none does; absent means the camp's position. */
  slot: z.enum(CAMP_SLOTS).optional(),
  /** A file name inside the active taxonomy directory. */
  taxonomyFile: fileName,
  /** The default persona (soul document, the .soul.json runtime file). */
  persona: packPath,
  /** Optional named variants of the persona. Which one a seat uses is a SEAT property, not a camp property. */
  variants: z.array(campVariant).max(TOPIC_LIMITS.variants).default([]),
});

const policyActionsModule = z.discriminatedUnion('enabled', [
  z.looseObject({ enabled: z.literal(false) }),
  z.looseObject({ enabled: z.literal(true), prefix: z.literal('pol'), file: fileName }),
]);

/** One issue a cross-field check found, with its stable code. */
interface CrossIssue { code: TopicErrorCode; path: (string | number)[]; message: string }

function duplicates<T>(items: readonly T[], keyOf: (t: T) => string): number[] {
  const seen = new Set<string>();
  const dup: number[] = [];
  items.forEach((it, i) => { const k = keyOf(it); if (seen.has(k)) dup.push(i); else seen.add(k); });
  return dup;
}

/** Palette slots (t/2740#7, PowerShell's twin in TopicManifestRules.ps1): a camp that declares none while another does, then two camps sharing one. */
function slotIssues(camps: TopicManifestInput['camps']): CrossIssue[] {
  const out: CrossIssue[] = [];
  const declared = camps.filter((c) => c.slot !== undefined).length;
  if (declared > 0 && declared < camps.length) out.push({ code: 'camp_slot_partial', path: ['camps', camps.findIndex((c) => c.slot === undefined), 'slot'], message: 'some camps declare a palette slot and others do not' });
  const seen = new Set<string>();
  camps.forEach((c, i) => { if (c.slot !== undefined && seen.has(c.slot)) out.push({ code: 'camp_slot_duplicate', path: ['camps', i, 'slot'], message: 'two camps share a palette slot' }); else if (c.slot !== undefined) seen.add(c.slot); });
  return out;
}

/** compat.campFields (ADR-0005 section 7; PowerShell's twin, same order and paths, every issue `schema_invalid`): an unknown record id, a key that is not a camp, a camp with no name, two camps with one name. */
function compatIssues(m: TopicManifestInput): CrossIssue[] {
  const fields = m.compat?.campFields;
  if (!fields) return [];
  const out: CrossIssue[] = [];
  const campKeys = m.camps.map((c) => c.key);
  const ids = Object.keys(fields).sort();
  const issue = (path: string[], message: string): void => { out.push({ code: 'schema_invalid', path: ['compat', 'campFields', ...path], message }); };
  for (const id of ids) if (!(COMPAT_RECORD_IDS as readonly string[]).includes(id)) issue([id], `'${id}' is not a record the platform stores per camp`);
  for (const id of ids) for (const k of Object.keys(fields[id]).sort()) if (!campKeys.includes(k)) issue([id, k], `'${k}' is not a camp key of this topic`);
  for (const id of ids) { const missing = campKeys.filter((k) => !Object.hasOwn(fields[id], k)); if (missing.length) issue([id], `no name for camp(s): ${missing.join(', ')}`); }
  for (const id of ids) {
    const seen = new Set<string>();
    for (const k of campKeys) { const name = fields[id][k]; if (name === undefined) continue; if (seen.has(name.toLowerCase())) issue([id, k], 'two camps share a name'); else seen.add(name.toLowerCase()); }
  }
  return out;
}

/** The cross-field rules, in the order their codes are reported. Pure. */
export function crossFieldIssues(m: TopicManifestInput): CrossIssue[] {
  const out: CrossIssue[] = [];
  const camps = m.camps;
  camps.forEach((c, i) => {
    if (RESERVED_CAMP_KEYS.includes(c.key)) out.push({ code: 'camp_key_reserved', path: ['camps', i, 'key'], message: `camp key "${c.key}" is reserved by the platform` });
    if (RESERVED_PREFIXES.includes(c.prefix)) out.push({ code: 'camp_prefix_reserved', path: ['camps', i, 'prefix'], message: `camp prefix "${c.prefix}" is reserved by the platform` });
  });
  for (const i of duplicates(camps, (c) => c.key)) out.push({ code: 'camp_key_duplicate', path: ['camps', i, 'key'], message: 'two camps share a key' });
  for (const i of duplicates(camps, (c) => c.prefix)) out.push({ code: 'camp_prefix_duplicate', path: ['camps', i, 'prefix'], message: 'two camps share a prefix' });
  for (const i of duplicates(camps, (c) => c.label.toLowerCase())) out.push({ code: 'camp_label_duplicate', path: ['camps', i, 'label'], message: 'two camps share a label' });
  out.push(...slotIssues(camps));
  out.push(...compatIssues(m));
  // File names live in one taxonomy directory, so camp files, the situations files and the policy-action file must all differ.
  const files: { name: string; path: (string | number)[] }[] = camps.map((c, i) => ({ name: c.taxonomyFile, path: ['camps', i, 'taxonomyFile'] }));
  files.push({ name: m.situations.file, path: ['situations', 'file'] });
  if (m.situations.fallbackFile !== undefined) files.push({ name: m.situations.fallbackFile, path: ['situations', 'fallbackFile'] });
  if (m.modules.policyActions.enabled) files.push({ name: m.modules.policyActions.file, path: ['modules', 'policyActions', 'file'] });
  for (const i of duplicates(files, (f) => f.name.toLowerCase())) out.push({ code: 'camp_file_duplicate', path: files[i].path, message: `file name "${files[i].name}" is used twice in the taxonomy directory` });
  // The platform's own fixed file names are not available to a camp, the situations files or the policy file (t/2222).
  for (const f of files) if (isReservedTaxonomyFile(f.name)) out.push({ code: 'taxonomy_file_reserved', path: f.path, message: `file name "${f.name}" is a fixed platform file in the taxonomy directory (edges.json, embeddings.json, entities.json, ...)` });
  // Pack paths (personas, variant personas, the wording file, the intro file) must all differ.
  const paths: { p: string; path: (string | number)[] }[] = [];
  camps.forEach((c, i) => {
    paths.push({ p: c.persona, path: ['camps', i, 'persona'] });
    c.variants.forEach((v, j) => paths.push({ p: v.persona, path: ['camps', i, 'variants', j, 'persona'] }));
  });
  if (m.topic.framing.examples !== undefined) paths.push({ p: m.topic.framing.examples, path: ['topic', 'framing', 'examples'] });
  if (m.topic.intro !== undefined) paths.push({ p: m.topic.intro, path: ['topic', 'intro'] });
  for (const i of duplicates(paths, (x) => x.p.toLowerCase())) out.push({ code: 'path_duplicate', path: paths[i].path, message: `pack path "${paths[i].p}" is used twice` });
  // Windows device names (t/2144): a file system path whose segment stem is con, prn, aux, nul, com1-9 or lpt1-9 does not name a file.
  const named: { p: string; path: (string | number)[] }[] = [...files.map((f) => ({ p: f.name, path: f.path })), ...paths];
  if (m.topic.taxonomyDir !== undefined) named.push({ p: m.topic.taxonomyDir, path: ['topic', 'taxonomyDir'] });
  for (const x of named) if (hasReservedDeviceName(x.p)) out.push({ code: 'path_reserved_name', path: x.path, message: `"${x.p}" has a Windows device name (con, prn, aux, nul, com1-9, lpt1-9) as a path segment` });
  camps.forEach((c, i) => {
    for (const j of duplicates(c.variants, (v) => v.id)) out.push({ code: 'variant_id_duplicate', path: ['camps', i, 'variants', j, 'id'], message: 'two variants of a camp share an id' });
  });
  return out;
}

const BaseTopicManifestSchema = z.looseObject({
  packFormat: z.number().int().min(1),
  topic: z.looseObject({
    id: z.string().regex(TOPIC_ID).brand<'TopicId'>(),
    name: plainText(TOPIC_LIMITS.name),
    issue: plainText(TOPIC_LIMITS.issue),
    framing: z.looseObject({ domainPhrase: plainText(TOPIC_LIMITS.domainPhrase), examples: packPath.optional() }),
    subtopics: z.array(plainText(TOPIC_LIMITS.subtopic)).max(TOPIC_LIMITS.subtopics).default([]),
    /** One line for the topic switcher (t/1945#12). Absent: consumers use `issue`. */
    summary: plainText(TOPIC_LIMITS.summary).optional(),
    /** A pack path to the intro copy file (lib/topic/intro.ts): the Home and sign-in copy. */
    intro: packPath.optional(),
    /** The default taxonomy directory inside the pack. Apps may pass another (the active one) to the context. */
    taxonomyDir: packDir.default('taxonomy'),
  }),
  /** Bumped when the camp SET changes (ADR-0005 s6). */
  campsVersion: z.number().int().min(1),
  camps: z.array(camp).min(TOPIC_LIMITS.camps.min).max(TOPIC_LIMITS.camps.max),
  situations: z.looseObject({
    prefix: z.literal('sit'),
    file: fileName,
    /** The file the loader falls back to when `file` is absent (the AI pack: cross-cutting.json). */
    fallbackFile: fileName.optional(),
  }),
  modules: z.looseObject({
    /** Absent means disabled (ADR-0005 s3). */
    policyActions: policyActionsModule.default({ enabled: false }),
    /** Absent means ENABLED; a topic that cannot use fact-checking says { enabled: false } (Platform Architect, t/1943#6 R2). */
    empiricalFactCheck: z.looseObject({ enabled: z.boolean() }).default({ enabled: true }),
    /** Where a node with no source carries the unsourced mark (t/3148). Absent means off: no mark. */
    unsourcedMark: z.looseObject({ visibility: z.enum(['off', 'desktop', 'everywhere']) }).optional(),
  }).default({ policyActions: { enabled: false }, empiricalFactCheck: { enabled: true } }),
  /** Names a pack stores per camp for the records of ADR-0005 section 7 (data written before that amendment). Only the AI pack has one. */
  compat: z.looseObject({ campFields: z.record(z.string(), z.record(z.string(), z.string().regex(COMPAT_NAME))).optional() }).optional(),
  /** Required free text (an SPDX id where one applies) until D-135. */
  license: plainText(200),
});

export const TopicManifestSchema = BaseTopicManifestSchema.superRefine((m, ctx) => {
  for (const i of crossFieldIssues(m as TopicManifestInput)) ctx.addIssue({ code: 'custom', path: i.path, message: i.message, params: { topicCode: i.code } });
});

export type TopicManifest = z.infer<typeof TopicManifestSchema>;
/** The parsed shape the cross-field checks read (defaults already applied). */
export type TopicManifestInput = z.infer<typeof BaseTopicManifestSchema>;
export type Camp = TopicManifest['camps'][number];
export type CampVariant = Camp['variants'][number];
export type TopicId = TopicManifest['topic']['id'];

/** The structural schema without the cross-field refinements: what the generated JSON Schema describes. */
export const TopicManifestStructureSchema = BaseTopicManifestSchema;
