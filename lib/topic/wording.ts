// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The wording contract (t/2741, I1; design t/2740#3, #5, #8, ruling t/2740#9). A pack may name, in `topic.framing.examples`, a WORDING FILE:
 * `{ "wordingFormat": 1, "slots": { <slotId>: <value> } }`. The slot list is closed and owned by the platform (the registry below);
 * a slot is text, a list, records (objects with fixed string fields) or byKey (an object keyed by a closed key set).
 *
 * READING IS TOLERANT, CHECKING IS STRICT (t/2740#9 change 1). `readWording` (the loader, both contexts) ignores an unknown slot or key, treats a slot
 * that fails its shape or its manifest cross-check as ABSENT, and reports one warning each; it never throws and never makes a topic unready. A pack
 * written for a newer platform must still load in an older desktop build. `checkWording` (the data repository's check, New Topic's write) refuses all of it.
 *
 * Cross-file checks are NOT in any generated JSON Schema: a camp-keyed slot must name exactly the manifest's camp keys, and a node id in any text
 * must carry one of the manifest's prefixes. The TypeScript loader and `checkWording` do them with the manifest in hand; PowerShell's renderer
 * does its own (t/2744). `usedBy` is documentation and stays out of the emitted registry.
 *
 * BROWSER-SAFE and PURE. The wording is prompt material for the Debate, Chat and analysis tools; the public topic form does not carry it (t/2740#9 change 2).
 */

import { z } from 'zod';
import { parseIgnoringUnknownKeys } from './ignoreUnknown.js';
import { PLAIN_TEXT } from './schema.js';

export const WORDING_FORMAT = 1;

/** The platform's audience ids (the moderator's news-report audiences) and the prompt ids a worked example may be keyed by. */
export const AUDIENCE_IDS = ['policymakers', 'academic_community', 'technical_researchers', 'industry_leaders', 'general_public'] as const;
/** The PowerShell prompts that describe the camps in their own words (`campBlock`, t/2744#6, t/3142). Adding one is one entry, with its derived style below. */
export const CAMP_BLOCK_PROMPT_IDS = [
  'graph-query', 'ingestion-priority', 'taxonomy-proposal', 'triad-dialogue-synthesis', 'metadata-extraction', 'pov-aphorism', 'situation-candidates',
] as const;
/** One key per passage that names camps to illustrate a rule: the prompt, or `<prompt>-<part>` when it has several (t/2755#31). */
export const WORKED_EXAMPLE_PROMPT_IDS = [
  'attribute-extraction', 'edge-discovery', 'fallacy-analysis', 'policy-actions', 'pov-aphorism', 'triad-dialogue-synthesis',
  'metadata-extraction-concerns',
  'metadata-extraction-tagging',
  'metadata-extraction-topic-tags',
  'metadata-extraction-output',
  'situation-candidates-contradiction',
  'situation-candidates-debate-label',
  'situation-candidates-confidence-high',
  'situation-candidates-confidence-mid',
  'situation-candidates-definitional',
  'situation-candidates-interpretive',
  'situation-candidates-structural',
  'fol-clause-classify',
  // The AI JSON shapes; the neutral shape is the body of a SLOT_ELSE block in the prompt file (t/3142#3).
  'hierarchy-proposal-schema',
  'topic-frequency-label-schema',
  'policy-actions-target',
  'policy-actions-examples',
  'policy-actions-reuse',
  // The document-summary prompts (t/3215).
  'pov-summary-system-edge-cases',
  'pov-summary-system-precedence-examples',
  'pov-summary-system-empty-cell-example',
  'pov-summary-system-bridging-examples',
  'pov-summary-system-label-examples',
  'pov-summary-system-label-style-examples',
  'pov-summary-system-fidelity-examples',
  'pov-summary-system-register-examples',
  'pov-summary-system-proposition-examples',
  'pov-summary-system-attribution-example',
  'pov-summary-system-mechanism-vocabulary',
  'pov-summary-system-mechanism-examples',
  'pov-summary-system-key-point-examples',
  'pov-summary-system-claim-examples',
  'pov-summary-system-claim-json',
  'pov-summary-system-temporal-examples',
  'pov-summary-system-node-ids',
  'pov-summary-system-cross-camp-example',
  'pov-summary-system-vocabulary-terms',
  'pov-summary-system-near-miss-examples',
  'pov-summary-system-stance-example',
  'pov-summary-system-depth-length',
  'pov-summary-system-depth-lens',
  'pov-summary-system-camp-bridging',
  'pov-summary-system-reading',
  // Camp-naming examples in the taxonomy-proposal and logical-form prompts (t/2755).
  'taxonomy-proposal-canonical-forms-example',
  'taxonomy-proposal-camp-term-example',
  'logical-form-formalization-wrapper-examples',
  'logical-form-formalization-stance-examples',
  'logical-form-formalization-subject-example',
  'pov-summary-chunk-system-edge-cases',
  'pov-summary-chunk-system-precedence-examples',
  'pov-summary-chunk-system-empty-cell-example',
  'pov-summary-chunk-system-claim-examples',
  'pov-summary-chunk-system-label-examples',
  'pov-summary-chunk-system-label-style-examples',
  'pov-summary-chunk-system-fidelity-examples',
  'pov-summary-chunk-system-proposition-examples',
  'pov-summary-chunk-system-mechanism-discriminator',
  'pov-summary-chunk-system-node-ids',
  'pov-summary-chunk-system-reading',
  'pov-summary-chunk-system-mechanism-vocabulary',
  'pov-summary-schema-claim-label-example',
  'pov-summary-schema-concept-label-example',
  'pov-summary-schema-situation-label-example',
  'pov-summary-schema-vocabulary-terms',
  'op-ed-source-brief-actor-type',
] as const;
/** The prompts whose AI text names the domain with a scope ('AI policy and safety'); another topic gets its domain phrase alone (t/3142#3; goes in phase 3 B). */
export const DOMAIN_SCOPE_PROMPT_IDS = ['graph-query', 'ingestion-priority', 'edge-rationale-backfill', 'op-ed-generation-system'] as const;

/**
 * Prompt text may span lines and carry markup (it goes into a model prompt, never onto a page), so the plain-text rule is relaxed to: no control
 * characters other than newline and tab. Limits are set from the AI topic's longest value with headroom (t/2740#9 change 3).
 */
export const PROMPT_TEXT = /^[^\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]+$/;
const prompt = (max: number) => z.string().min(1).max(max).regex(PROMPT_TEXT, 'text without control characters (newline and tab are allowed)');
const CAMP_KEY_RE = /^[a-z][a-z0-9_]{1,29}$/;
const TERM_ID_RE = /^[a-z][a-z0-9_-]{1,59}$/;
const BDI = ['desires', 'beliefs', 'intentions'] as const;

/** Every bound of the wording file in one place; the schemas, the emitted registry and the AI-values test read it. */
export const WORDING_LIMITS = {
  reframingMetaphors: { items: 24, source: 80, prompt: 800, reveals: 800, challenges: 600 },
  domainVocabulary: { items: 120, term: 100, definition: 400, avoid: 300 },
  cruxExamples: { items: 8, topic: 500, analysis: 6000 },
  audienceDeltas: { text: 4000 },
  topicStructureExamples: { text: 12000 },
  domainShortName: { text: 60 },
  claimAttributionExamples: { items: 30, text: 800 },
  reflectionDescriptionExample: { text: 4000 },
  campVoice: { text: 2000 },
  campClassificationGuidance: { text: 6000 },
  workedExamples: { text: 12000 },
  explainerExamples: { entries: 200, text: 600 },
  campBlock: { text: 6000 },
  domainScope: { text: 200 },
  campWorldview: { text: 300 },
  steelmanVocabulary: { entries: 40, text: 40 },
  perspectiveProfiles: { text: 600, summaryWords: 40, argueLineWords: 30, sectionWords: 70, bodyWords: 420, notDo: 4, canShift: 3 },
} as const;
const L = WORDING_LIMITS;

const records = <S extends z.ZodRawShape>(max: number, shape: S) => z.array(z.strictObject(shape)).min(1).max(max);
const byKeys = <const K extends readonly string[]>(keys: K, value: z.ZodString, partial: boolean): z.ZodType<Partial<Record<K[number], string>>> => {
  const shape = Object.fromEntries(keys.map((k) => [k, partial ? value.optional() : value]));
  return z.strictObject(shape) as unknown as z.ZodType<Partial<Record<K[number], string>>>;
};
const VARIANT_ID_RE = /^[a-z][a-z0-9_-]{1,29}$/;
const profileText = z.string().trim().min(1).max(L.perspectiveProfiles.text).regex(PLAIN_TEXT, 'plain text only');
const words = (s: string): number => s.split(/\s+/).filter((w) => w !== '').length;
const wordsOf = (a: readonly string[]): number => a.reduce((n, s) => n + words(s), 0);

type ProfileFields = Record<'summary' | 'howTheyArgueLine' | 'whoTheyAre' | 'whatTheyCareAbout' | 'howTheyArgue' | 'howTheyMightPutIt' | 'popoverSummary' | 'honesty', string> & { whatTheyWillNotDo: string[]; whereTheyCanShift: string[] };

/** The word caps of one profile (Design t/1384#1, CL t/1384#2): the same limits `profileProblems` in electron-shared/perspectiveProfiles applies. */
function profileWordProblems(p: ProfileFields): string[] {
  const c = L.perspectiveProfiles;
  const sections: [string, number][] = [
    ['whoTheyAre', words(p.whoTheyAre)], ['whatTheyCareAbout', words(p.whatTheyCareAbout)],
    ['howTheyArgue and howTheyMightPutIt', words(p.howTheyArgue) + words(p.howTheyMightPutIt)],
    ['whatTheyWillNotDo', wordsOf(p.whatTheyWillNotDo)], ['whereTheyCanShift', wordsOf(p.whereTheyCanShift)],
  ];
  const out = sections.filter(([, n]) => n > c.sectionWords).map(([name, n]) => `${name} is over ${c.sectionWords} words (${n})`);
  if (words(p.summary) > c.summaryWords) out.push(`summary is over ${c.summaryWords} words (${words(p.summary)})`);
  if (words(p.howTheyArgueLine) > c.argueLineWords) out.push(`howTheyArgueLine is over ${c.argueLineWords} words (${words(p.howTheyArgueLine)})`);
  const body = sections.reduce((n, [, k]) => n + k, 0) + words(p.honesty);
  if (body > c.bodyWords) out.push(`the profile is over ${c.bodyWords} words (${body})`);
  return out;
}

const profileShape = {
  summary: profileText, howTheyArgueLine: profileText, whoTheyAre: profileText, whatTheyCareAbout: profileText, howTheyArgue: profileText,
  howTheyMightPutIt: profileText, popoverSummary: profileText, honesty: profileText,
  whatTheyWillNotDo: z.array(profileText).length(L.perspectiveProfiles.notDo), whereTheyCanShift: z.array(profileText).length(L.perspectiveProfiles.canShift),
};
const withWordCaps = <T extends z.ZodType<ProfileFields>>(schema: T) => schema.superRefine((p, ctx) => { for (const message of profileWordProblems(p)) ctx.addIssue({ code: 'custom', message }); });
const variantProfile = withWordCaps(z.strictObject(profileShape));
const campProfile = withWordCaps(z.strictObject({ ...profileShape, variants: z.record(z.string().regex(VARIANT_ID_RE), variantProfile).optional() }));

const byCamp = (max: number) => z.record(z.string().regex(CAMP_KEY_RE), prompt(max));

/** The slot schemas (STRICT: the check mode). The registry's value types are inferred from these. */
const SLOT_SCHEMAS = {
  reframingMetaphors: records(L.reframingMetaphors.items, {
    source: prompt(L.reframingMetaphors.source), prompt: prompt(L.reframingMetaphors.prompt),
    reveals: prompt(L.reframingMetaphors.reveals), challenges: prompt(L.reframingMetaphors.challenges),
  }),
  domainVocabulary: records(L.domainVocabulary.items, {
    term: prompt(L.domainVocabulary.term), definition: prompt(L.domainVocabulary.definition), avoid: prompt(L.domainVocabulary.avoid).optional(),
  }),
  cruxExamples: records(L.cruxExamples.items, { topic: prompt(L.cruxExamples.topic), analysis: prompt(L.cruxExamples.analysis) }),
  audienceDeltas: byKeys(AUDIENCE_IDS, prompt(L.audienceDeltas.text), true),
  topicStructureExamples: prompt(L.topicStructureExamples.text),
  domainShortName: prompt(L.domainShortName.text),
  claimAttributionExamples: records(L.claimAttributionExamples.items, {
    campKey: z.string().regex(CAMP_KEY_RE), bdiCategory: z.enum(BDI), text: prompt(L.claimAttributionExamples.text),
  }),
  reflectionDescriptionExample: prompt(L.reflectionDescriptionExample.text),
  campVoice: byCamp(L.campVoice.text),
  campClassificationGuidance: byCamp(L.campClassificationGuidance.text),
  workedExamples: byKeys(WORKED_EXAMPLE_PROMPT_IDS, prompt(L.workedExamples.text), true),
  /** The AI pack's camp wording for each prompt that describes the camps (three prompts describe the same camp three ways). Absent: the renderer builds the camp list from the manifest. New Topic never writes it. */
  campBlock: byKeys(CAMP_BLOCK_PROMPT_IDS, prompt(L.campBlock.text), true),
  domainScope: byKeys(DOMAIN_SCOPE_PROMPT_IDS, prompt(L.domainScope.text), true),
  /** One short worldview phrase per camp (t/2912): the platform's usage files fill it into the camp-carrying system messages through {{camps.worldviews}} (t/2756). Every camp or none; New Topic may write it. */
  campWorldview: byCamp(L.campWorldview.text),
  /** Validation data, not prompt text and not page copy: the words a steelman of a camp is expected to use. Entries are substrings the consumer matches. */
  steelmanVocabulary: z.record(z.string().regex(CAMP_KEY_RE), z.array(z.string().trim().min(1).max(L.steelmanVocabulary.text).regex(PLAIN_TEXT, 'plain text only')).min(1).max(L.steelmanVocabulary.entries)),
  /** One example sentence per explainer term id (fallacy, epistemic type, rhetorical strategy, emotional register). SHOWN ON SCREEN, so plain text. */
  explainerExamples: z.record(z.string().regex(TERM_ID_RE), z.string().trim().min(1).max(L.explainerExamples.text).regex(PLAIN_TEXT, 'plain text only')).refine((r) => Object.keys(r).length <= L.explainerExamples.entries, 'too many entries'),
  /** The plain-language profile of each camp (t/2758 b, PA ruling t/2758#12): every camp or none. SHOWN ON SCREEN, so plain text. A camp may carry profiles for its declared variants. */
  perspectiveProfiles: z.record(z.string().regex(CAMP_KEY_RE), campProfile),
} as const;

export type WordingSlotId = keyof typeof SLOT_SCHEMAS;
export type WordingSlots = { [K in WordingSlotId]: z.infer<(typeof SLOT_SCHEMAS)[K]> };
export const WORDING_SLOT_IDS = Object.keys(SLOT_SCHEMAS) as readonly WordingSlotId[];

export type WordingKind = 'text' | 'records' | 'byKey';
export type WordingValue = 'text' | 'list' | 'profile';
/** What a consumer does for a slot the pack lacks: render no block ('omit'), or derive a neutral value from the manifest ('derived'). */
export type WordingIfAbsent = 'omit' | 'derived';
export interface WordingSlotMeta {
  readonly id: WordingSlotId;
  readonly kind: WordingKind;
  /** byKey: 'camps' (the manifest's camp keys, every one required) or the closed key list. */
  readonly keys?: 'camps' | 'open' | readonly string[];
  /** byKey: any subset of the key set is valid (a closed list, or the topic's camp keys). */
  readonly partial?: boolean;
  /** records: the field names; a trailing '?' marks an optional field. */
  readonly fields?: readonly string[];
  /** byKey: what each key holds (default 'text'). */
  readonly value?: WordingValue;
  /** True when the slot's text goes into a model prompt, so an edit to it changes behaviour. The behaviour revision hashes only these (t/2742#4). */
  readonly promptInput: boolean;
  readonly ifAbsent: WordingIfAbsent;
  /** 'derived': how the renderers build the text from the manifest (promptRender's neutralStyle). A derived slot without one is refused when a template reads it. */
  readonly neutralStyle?: string | Readonly<Record<string, string>>;
  /** True when a page shows the slot to a reader (t/2869): the page-copy route serves by this mark, not by `promptInput: false`, which also covers validation data (steelmanVocabulary). */
  readonly pageCopy?: true;
  /** True when New Topic and every authoring path never offer or write the slot (t/2869; PA condition of t/2787#11): `campBlock` is the AI pack's own wording only. */
  readonly neverAuthored?: true;
  /** Documentation: which prompts read it (not emitted in wording.slots.json). */
  readonly usedBy: readonly string[];
}

/**
 * How each campBlock prompt's block is built for a topic whose pack has none (t/2744#6): a CAMP_LIST style, or (t/3142) one that uses the topic's own
 * `campVoice` or `campClassificationGuidance`, the camp's manifest description where that is absent. So authored text reaches these prompts through the block.
 */
const CAMP_BLOCK_STYLES: Readonly<Record<(typeof CAMP_BLOCK_PROMPT_IDS)[number], string>> = {
  'graph-query': 'bullet-label-prefix',
  'ingestion-priority': 'bullet-label-prefix',
  'taxonomy-proposal': 'bullet-key-prefix',
  'triad-dialogue-synthesis': 'bullet-label-key',
  'metadata-extraction': 'lines-key-guidance',
  'pov-aphorism': 'lines-key-voice',
  'situation-candidates': 'inline-key-voice',
};

/** The registry: adding a slot is one entry here and one schema above. */
export const WORDING_SLOTS: readonly WordingSlotMeta[] = [
  { id: 'reframingMetaphors', kind: 'records', fields: ['source', 'prompt', 'reveals', 'challenges'], promptInput: true, ifAbsent: 'omit', usedBy: ['lib/debate crossRespondSelectionPrompt'] },
  { id: 'domainVocabulary', kind: 'records', fields: ['term', 'definition', 'avoid?'], promptInput: true, ifAbsent: 'omit', usedBy: ['lib/debate extractClaimsPrompt', 'lib/debate classifyClaimsPrompt'] },
  { id: 'cruxExamples', kind: 'records', fields: ['topic', 'analysis'], promptInput: true, ifAbsent: 'omit', usedBy: ['lib/debate topicScopeExtractionPrompt'] },
  // 'omit' is what a renderer does; the debate reader supplies its own neutral built-in text when the pack has none (t/3107, #8477).
  { id: 'audienceDeltas', kind: 'byKey', keys: AUDIENCE_IDS, partial: true, promptInput: true, ifAbsent: 'omit', usedBy: ['lib/debate moderator news report'] },
  { id: 'topicStructureExamples', kind: 'text', promptInput: true, ifAbsent: 'omit', usedBy: ['lib/debate extractTopicStructurePrompt'] },
  { id: 'claimAttributionExamples', kind: 'records', fields: ['campKey', 'bdiCategory', 'text'], promptInput: true, ifAbsent: 'derived', usedBy: ['lib/debate extractClaimsPrompt', 'lib/debate classifyClaimsPrompt'] },
  { id: 'reflectionDescriptionExample', kind: 'text', promptInput: true, ifAbsent: 'omit', usedBy: ['lib/debate reflection node-revision prompt'] },
  { id: 'domainShortName', kind: 'text', promptInput: true, ifAbsent: 'derived', neutralStyle: 'domain-phrase', usedBy: ['PowerShell prompt files (t/2755)'] },
  { id: 'domainScope', kind: 'byKey', keys: DOMAIN_SCOPE_PROMPT_IDS, partial: true, promptInput: true, neverAuthored: true, ifAbsent: 'derived', neutralStyle: 'domain-phrase', usedBy: ['PowerShell ' + DOMAIN_SCOPE_PROMPT_IDS.join(', ')] },
  { id: 'campVoice', kind: 'byKey', keys: 'camps', promptInput: true, ifAbsent: 'omit', usedBy: ['PowerShell pov-aphorism (and its derived campBlock)', 'PowerShell situation-candidates (and its derived campBlock)', 'PowerShell policy-actions'] },
  { id: 'campClassificationGuidance', kind: 'byKey', keys: 'camps', promptInput: true, ifAbsent: 'derived', neutralStyle: 'camp-description', usedBy: ['PowerShell metadata-extraction (and its derived campBlock)', 'PowerShell pov-summary-system', 'PowerShell pov-summary-chunk-system'] },
  { id: 'campWorldview', kind: 'byKey', keys: 'camps', promptInput: true, ifAbsent: 'derived', neutralStyle: 'camp-description', usedBy: ['lib/ai-client and PowerShell UsageRegistry: ai-usages.json enrichment.situation-bdi-decomposition ({{camps.worldviews}})'] },
  { id: 'steelmanVocabulary', kind: 'byKey', keys: 'camps', partial: true, value: 'list', promptInput: false, ifAbsent: 'omit', usedBy: ['lib/debate harvest vocabulary warning'] },
  { id: 'explainerExamples', kind: 'byKey', keys: 'open', partial: true, promptInput: false, pageCopy: true, ifAbsent: 'omit', usedBy: ['renderer fallacy, epistemic-type, rhetorical-strategy and emotional-register tooltips'] },
  { id: 'perspectiveProfiles', kind: 'byKey', keys: 'camps', value: 'profile', promptInput: false, pageCopy: true, ifAbsent: 'omit', usedBy: ['renderer perspective profile dialog, Home strip and perspective card'] },
  { id: 'campBlock', kind: 'byKey', keys: CAMP_BLOCK_PROMPT_IDS, partial: true, promptInput: true, neverAuthored: true, ifAbsent: 'derived', neutralStyle: CAMP_BLOCK_STYLES, usedBy: ['PowerShell ' + CAMP_BLOCK_PROMPT_IDS.join(', ')] },
  { id: 'workedExamples', kind: 'byKey', keys: WORKED_EXAMPLE_PROMPT_IDS, partial: true, promptInput: true, ifAbsent: 'omit', usedBy: ['PowerShell ' + WORKED_EXAMPLE_PROMPT_IDS.join(', ')] },
];

/** The registry as emitted for PowerShell (wording.slots.json): everything except `usedBy`. */
export function wordingSlotsJson(): Record<string, unknown> {
  return {
    wordingFormat: WORDING_FORMAT,
    slots: WORDING_SLOTS.map(({ usedBy: _usedBy, ...m }) => m),
  };
}

/** The strict wording file schema is exported below; JSON Schema generation lives in jsonSchema.ts. */
const slotsObject = z.strictObject(Object.fromEntries(WORDING_SLOT_IDS.map((id) => [id, SLOT_SCHEMAS[id].optional()])) as { [K in WordingSlotId]: z.ZodOptional<(typeof SLOT_SCHEMAS)[K]> });

/** The wording file, STRICT (the check mode and the generated JSON Schema). */
export const WordingFileSchema = z.strictObject({ wordingFormat: z.literal(WORDING_FORMAT), slots: slotsObject });
export type WordingFile = z.infer<typeof WordingFileSchema>;

/** What the cross-checks need from the manifest. */
export interface WordingManifestFacts {
  campKeys: readonly string[];
  prefixes: readonly string[];
  /** The variant ids each camp declares; when given, a profile's variants must be among them. */
  variants?: Readonly<Record<string, readonly string[]>>;
}

const NODE_ID = /\b([a-z]{2,6})-(?:desires|beliefs|intentions)-[0-9]{3}\b/g;

function stringLeaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) stringLeaves(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) stringLeaves(x, out);
  return out;
}

function campKeyProblems(meta: WordingSlotMeta | undefined, value: unknown, facts: WordingManifestFacts): string[] {
  if (meta?.keys !== 'camps' || !value || typeof value !== 'object') return [];
  const have = Object.keys(value).sort();
  const want = [...facts.campKeys].sort();
  if (meta.partial) {
    const extra = have.filter((k) => !want.includes(k));
    return extra.length ? [`its keys (${extra.join(', ')}) are not camp keys of the topic (${want.join(', ')})`] : [];
  }
  return have.join('|') === want.join('|') ? [] : [`its keys (${have.join(', ')}) are not exactly the topic's camp keys (${want.join(', ')})`];
}

function claimExampleProblems(id: WordingSlotId, value: unknown, facts: WordingManifestFacts): string[] {
  if (id !== 'claimAttributionExamples' || !Array.isArray(value)) return [];
  return (value as { campKey?: string }[]).filter((r) => !facts.campKeys.includes(String(r.campKey))).map((r) => `campKey "${String(r.campKey).slice(0, 30)}" is not a camp of the topic`);
}

function nodeIdProblems(value: unknown, facts: WordingManifestFacts): string[] {
  const bad = new Set<string>();
  for (const s of stringLeaves(value)) for (const m of s.matchAll(NODE_ID)) if (!facts.prefixes.includes(m[1])) bad.add(m[1]);
  return bad.size ? [`it names node ids with prefixes the topic does not declare (${[...bad].join(', ')})`] : [];
}

function profileVariantProblems(id: WordingSlotId, value: unknown, facts: WordingManifestFacts): string[] {
  if (id !== 'perspectiveProfiles' || !facts.variants || !value || typeof value !== 'object') return [];
  const out: string[] = [];
  for (const [camp, p] of Object.entries(value as Record<string, { variants?: object }>)) {
    const declared = facts.variants[camp] ?? [];
    for (const v of Object.keys(p.variants ?? {})) if (!declared.includes(v)) out.push(`camp "${camp}" has a profile for variant "${v}", which the manifest does not declare`);
  }
  return out;
}

/** The manifest cross-checks of ONE slot value: a problem string each, or an empty list. */
export function wordingSlotProblems(id: WordingSlotId, value: unknown, facts: WordingManifestFacts): string[] {
  const meta = WORDING_SLOTS.find((m) => m.id === id);
  return [...campKeyProblems(meta, value, facts), ...claimExampleProblems(id, value, facts), ...profileVariantProblems(id, value, facts), ...nodeIdProblems(value, facts)];
}

export interface WordingRead {
  /** The slots that passed (shape and cross-checks). A slot not here is absent. */
  readonly slots: Readonly<Partial<WordingSlots>>;
  /** One message per ignored or rejected item; the loader logs them at WARN. */
  readonly warnings: readonly string[];
}

/** One slot of the tolerant read: its value, or undefined when it is unknown, malformed or fails the cross-checks (the reason goes to `warnings`). */
function readSlot(key: string, value: unknown, facts: WordingManifestFacts, warnings: string[]): { id: WordingSlotId; value: unknown } | undefined {
  const id = WORDING_SLOT_IDS.find((s) => s === key);
  if (!id) { warnings.push(`unknown wording slot "${key.slice(0, 40)}" ignored`); return undefined; }
  const parsed = parseIgnoringUnknownKeys(SLOT_SCHEMAS[id], value);
  if (!parsed.ok) { warnings.push(`wording slot "${id}" is malformed (${parsed.error.issues[0]?.message ?? 'invalid'}); treated as absent`); return undefined; }
  if (parsed.ignored.length) warnings.push(`wording slot "${id}": unknown key(s) ignored (${parsed.ignored.slice(0, 5).join(', ')})`);
  const problems = wordingSlotProblems(id, parsed.data, facts);
  if (problems.length) { warnings.push(`wording slot "${id}" ${problems[0]}; treated as absent`); return undefined; }
  return { id, value: parsed.data };
}

/** The file-level problem of a tolerant read (not an object, a format this build does not read, no slots), or undefined. */
function wordingFileProblem(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'the wording file is not a JSON object; every slot is absent';
  const file = raw as { wordingFormat?: unknown; slots?: unknown };
  const f = file.wordingFormat;
  if (!Number.isInteger(f) || (f as number) < 1 || (f as number) > WORDING_FORMAT) return `the wording file's wordingFormat (${String(f)}) is not one this build reads (1 to ${WORDING_FORMAT}); every slot is absent`;
  if (!file.slots || typeof file.slots !== 'object' || Array.isArray(file.slots)) return 'the wording file has no "slots" object; every slot is absent';
  return undefined;
}

/** Tolerant read of a PARSED wording file (see the file header). Never throws. */
export function readWording(raw: unknown, facts: WordingManifestFacts): WordingRead {
  const problem = wordingFileProblem(raw);
  if (problem) return { slots: {}, warnings: [problem] };
  const warnings: string[] = [];
  const slots: Partial<Record<WordingSlotId, unknown>> = {};
  for (const [key, value] of Object.entries((raw as { slots: object }).slots)) {
    const read = readSlot(key, value, facts, warnings);
    if (read) slots[read.id] = read.value;
  }
  return { slots: Object.freeze(slots) as Partial<WordingSlots>, warnings };
}

export interface WordingCheckIssue { path: string; message: string }

/** STRICT check of a parsed wording file against the manifest's facts: the data repository's check and New Topic's write call this. */
export function checkWording(raw: unknown, facts: WordingManifestFacts): WordingCheckIssue[] {
  const parsed = WordingFileSchema.safeParse(raw);
  if (!parsed.success) return parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  const out: WordingCheckIssue[] = [];
  for (const id of WORDING_SLOT_IDS) {
    const value = parsed.data.slots[id];
    if (value !== undefined) for (const message of wordingSlotProblems(id, value, facts)) out.push({ path: `slots.${id}`, message });
  }
  return out;
}
