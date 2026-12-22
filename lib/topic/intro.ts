// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The topic's intro copy (t/2741, I1; design t/2740#3 section 5, ruling t/2740#9): the file `topic.intro` names. `{ "introFormat": 1, ... }`; every field
 * is optional. The fields mirror what `lib/electron-shared/introCopy.ts` holds today (the sign-in page, the intro tour and Home), so a pack can override
 * any of them. Product names ('AI Rosetta Stone') are not topic content and are not here (D-128). A field the pack lacks falls to the neutral page Design
 * writes in t/2765, built from the topic's name, summary and camps.
 *
 * Same two modes as the wording file: `readIntro` is tolerant (an unknown key is ignored, a malformed field is absent, a warning each, never throws);
 * `checkIntro` and `IntroFileSchema` are strict. Unlike the wording file, the intro IS shown on a page, so `summary` and `intro` ride in the public
 * topic form (t/2740#9 change 2) and every string is plain text (consumers escape it).
 *
 * BROWSER-SAFE and PURE.
 */

import { z } from 'zod';
import { parseIgnoringUnknownKeys } from './ignoreUnknown.js';
import { plainText } from './schema.js';

export const INTRO_FORMAT = 1;

const CAMP_KEY_RE = /^[a-z][a-z0-9_]{1,29}$/;
export const INTRO_LIMITS = { title: 120, body: 800, question: 200, voice: 200, step: 400, steps: 6, starter: 200, starters: 8, askLine: 160, audiences: 10 } as const;
const L = INTRO_LIMITS;

/** The fields are Design's (docs/ux/topic-copy-sort.md section 2, t/2740 thread): what `lib/electron-shared/introCopy.ts` and the getting-started screens hold today. */
const FIELDS = {
  heroTitle: plainText(L.title),
  heroBody: plainText(L.body),
  sampleQuestion: plainText(L.question),
  /** One line per camp, keyed by camp key; the loader checks the keys are exactly the topic's camps. */
  voices: z.record(z.string().regex(CAMP_KEY_RE), plainText(L.voice)),
  /** The how-it-works steps, in order. `title` is the bold lead word. */
  steps: z.array(z.strictObject({ title: plainText(40), text: plainText(L.step) })).min(1).max(L.steps),
  /** The audience cards: who it is for, one sentence, and the button text. */
  audiences: z.array(z.strictObject({ label: plainText(60), sentence: plainText(300), cta: plainText(60) })).min(1).max(L.audiences),
  /** Question starters; each getting-started screen shows the first three. A starter is sent to the model as a first message. */
  starters: z.array(plainText(L.starter)).min(1).max(L.starters),
  /** The one line under the chat title. */
  askLine: plainText(L.askLine),
} as const;

export type IntroFieldId = keyof typeof FIELDS;
export const INTRO_FIELD_IDS = Object.keys(FIELDS) as readonly IntroFieldId[];
export type IntroFields = { [K in IntroFieldId]: z.infer<(typeof FIELDS)[K]> };

/** The intro file, STRICT (the check mode and the generated JSON Schema). */
export const IntroFileSchema = z.strictObject({
  introFormat: z.literal(INTRO_FORMAT),
  ...(Object.fromEntries(INTRO_FIELD_IDS.map((k) => [k, FIELDS[k].optional()])) as { [K in IntroFieldId]: z.ZodOptional<(typeof FIELDS)[K]> }),
});

/** The intro fields without the file's format marker, as the public topic form carries them (strict). */
export const IntroFieldsSchema = z.strictObject(Object.fromEntries(INTRO_FIELD_IDS.map((k) => [k, FIELDS[k].optional()])) as { [K in IntroFieldId]: z.ZodOptional<(typeof FIELDS)[K]> });

export interface IntroRead {
  readonly fields: Readonly<Partial<IntroFields>>;
  readonly warnings: readonly string[];
}

function voiceProblem(voices: Record<string, string>, campKeys: readonly string[]): string | undefined {
  const have = Object.keys(voices).sort().join('|');
  const want = [...campKeys].sort().join('|');
  return have === want ? undefined : `its keys (${have}) are not exactly the topic's camp keys (${want})`;
}

function readIntroField(key: string, value: unknown, campKeys: readonly string[], warnings: string[]): { id: IntroFieldId; value: unknown } | undefined {
  const id = INTRO_FIELD_IDS.find((f) => f === key);
  if (!id) { warnings.push(`unknown intro field "${key.slice(0, 40)}" ignored`); return undefined; }
  const parsed = parseIgnoringUnknownKeys(FIELDS[id], value);
  if (!parsed.ok) { warnings.push(`intro field "${id}" is malformed (${parsed.error.issues[0]?.message ?? 'invalid'}); treated as absent`); return undefined; }
  if (parsed.ignored.length) warnings.push(`intro field "${id}": unknown key(s) ignored (${parsed.ignored.slice(0, 5).join(', ')})`);
  const problem = id === 'voices' ? voiceProblem(parsed.data as Record<string, string>, campKeys) : undefined;
  if (problem) { warnings.push(`intro field "voices" ${problem}; treated as absent`); return undefined; }
  return { id, value: parsed.data };
}

/** Tolerant read of a PARSED intro file. Never throws. */
export function readIntro(raw: unknown, campKeys: readonly string[]): IntroRead {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { fields: {}, warnings: ['the intro file is not a JSON object; every field is absent'] };
  const file = raw as Record<string, unknown>;
  const f = file.introFormat;
  if (!Number.isInteger(f) || (f as number) < 1 || (f as number) > INTRO_FORMAT) {
    return { fields: {}, warnings: [`the intro file's introFormat (${String(f)}) is not one this build reads (1 to ${INTRO_FORMAT}); every field is absent`] };
  }
  const warnings: string[] = [];
  const fields: Partial<Record<IntroFieldId, unknown>> = {};
  for (const [key, value] of Object.entries(file)) {
    if (key === 'introFormat') continue;
    const read = readIntroField(key, value, campKeys, warnings);
    if (read) fields[read.id] = read.value;
  }
  return { fields: Object.freeze(fields) as Partial<IntroFields>, warnings };
}

export interface IntroCheckIssue { path: string; message: string }

/** STRICT check of a parsed intro file against the manifest's camp keys. */
export function checkIntro(raw: unknown, campKeys: readonly string[]): IntroCheckIssue[] {
  const parsed = IntroFileSchema.safeParse(raw);
  if (!parsed.success) return parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  const voices = parsed.data.voices;
  const problem = voices ? voiceProblem(voices, campKeys) : undefined;
  return problem ? [{ path: 'voices', message: problem }] : [];
}
