// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3194 step 5: a camp's voice as the fields a person edits. The names are the ones Set-CampPersona requires; anything else in the
// voice is carried through untouched.

export type Voice = Record<string, unknown>;

export interface VoiceField { path: [string] | [string, string]; label: string; list?: boolean }

export const VOICE_FIELDS: VoiceField[] = [
  { path: ['personality'], label: 'Personality' },
  { path: ['voice', 'disposition'], label: 'Disposition' },
  { path: ['voice', 'style'], label: 'Style' },
  { path: ['voice', 'reasoning'], label: 'Reasoning' },
  { path: ['voice', 'evidence'], label: 'Evidence' },
  { path: ['voice', 'signature'], label: 'Signature' },
  { path: ['voice', 'prose_style'], label: 'Prose style' },
  { path: ['voice', 'voice_hygiene'], label: 'Habits to avoid' },
  { path: ['voice', 'prose_style_short'], label: 'Prose style, short form' },
  { path: ['voice', 'voice_hygiene_short'], label: 'Habits to avoid, short form' },
  { path: ['anti_patterns'], label: 'Never does (one per line)', list: true },
  { path: ['value_hierarchy'], label: 'Values, most important first (one per line)', list: true },
  { path: ['epistemic_stance'], label: 'How it weighs what it knows (one per line)', list: true },
  { path: ['boundaries', 'hardcoded'], label: 'Fixed limits (one per line)', list: true },
  { path: ['boundaries', 'softcoded'], label: 'Adjustable limits (one per line)', list: true },
];

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});

export function fieldText(voice: Voice, field: VoiceField): string {
  const [head, tail] = field.path;
  const value = tail ? record(voice[head])[tail] : voice[head];
  if (Array.isArray(value)) return value.map(String).join('\n');
  return typeof value === 'string' ? value : '';
}

export function withField(voice: Voice, field: VoiceField, text: string): Voice {
  const [head, tail] = field.path;
  const value = field.list ? text.split('\n') : text;
  return tail ? { ...voice, [head]: { ...record(voice[head]), [tail]: value } } : { ...voice, [head]: value };
}

/** What is saved: the lists without the empty lines typing leaves behind. */
export function toSave(voice: Voice): Voice {
  return VOICE_FIELDS.filter(f => f.list).reduce((next, field) => {
    const lines = fieldText(next, field).split('\n').map(line => line.trim()).filter(Boolean);
    const [head, tail] = field.path;
    return tail ? { ...next, [head]: { ...record(next[head]), [tail]: lines } } : { ...next, [head]: lines };
  }, voice);
}

export function emptyFields(voice: Voice): string[] {
  return VOICE_FIELDS.filter(field => !fieldText(voice, field).trim()).map(field => field.label);
}

/** The first sentence of the personality, above the editor. */
export function summaryOf(voice: Voice): string {
  const text = fieldText(voice, VOICE_FIELDS[0]).trim();
  return /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text;
}
