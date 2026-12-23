// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2819 (t/2742 I2): resolve the active topic's personas from bytes supplied by its host. Browser-safe and cache-free:
// Node, the server and Electron supply readers; the renderer receives the resolved serialisable set through A5 transports.

import type { TopicContext, PersonaFile } from '../topic/browser.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import { ActionableError } from './errors.js';
import { SoulDocumentSchema, buildSoulProvenance, type SoulDocument, type SoulProvenance } from './soulDocSchema.js';
import type { PovInfo } from './types.js';

export type PersonaReader = (file: PersonaFile) => string;

export interface ResolvedPersonaSet {
  defaults: Record<string, PovInfo>;
  variants: Record<string, Record<string, PovInfo>>;
  provenance: Record<string, SoulProvenance>;
  /** Canonical JSON of the exact resolved inputs, sorted by pack path; the revision composite consumes this in A4.3. */
  normalizedFiles: { packPath: string; canonicalJson: string }[];
  source: 'pack' | 'builtin-ai-fallback';
}

export interface PersonaResolveOptions {
  /** Legacy code bytes. Consulted only for the built-in AI topic and only after an absent/unreadable pack read. */
  fallbackRead?: PersonaReader;
  warn?: (line: string) => void;
}

interface RawPersona { file: PersonaFile; raw: string }

/** Stable ordinal comparison for hashed paths/keys; never locale-dependent (Quality, t/2819). */
const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => compareText(a, b)).map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

/** The persona as the revision hashes it: without `color`, which the code files carry and the pack files do not (PA t/2821#2); no prompt reads it. */
function hashed(parsed: unknown): string {
  const { color: _color, ...rest } = parsed as Record<string, unknown>;
  return JSON.stringify(canonical(rest));
}

function failure(file: PersonaFile, problem: string, nextSteps: string[], code: string): ActionableError {
  return new ActionableError({
    goal: `Load the persona for camp ${file.campKey}${file.variantId ? ` / variant ${file.variantId}` : ''}`,
    problem: `${problem} (${file.packPath})`,
    location: 'personaResolver.resolvePersonaDocuments',
    nextSteps,
    code,
  });
}

function readAll(files: readonly PersonaFile[], read: PersonaReader, topicId: string, allowReadFallback: boolean): RawPersona[] {
  return files.map(file => {
    try { return { file, raw: read(file) }; }
    catch (err) {
      const reason = (err as { code?: string })?.code === 'ENOENT' ? 'absent' : 'unreadable';
      throw failure(file, `the persona file is ${reason} for topic ${topicId}: ${String((err as Error)?.message ?? err)}`, [
        'Restore the manifest-named persona file or fix its read access.',
        ...(allowReadFallback ? ['The built-in AI topic may use its legacy code persona set; another topic never does.'] : []),
      ], `persona_file_${reason}`);
    }
  });
}

function parseOne({ file, raw }: RawPersona, ctx: TopicContext): { soul: PovInfo; canonicalJson: string; provenance: SoulProvenance } {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch (err) {
    throw failure(file, `the persona file is not valid JSON: ${String((err as Error)?.message ?? err)}`, ['Fix the JSON; a malformed persona never selects the AI fallback.'], 'persona_file_invalid');
  }
  const result = SoulDocumentSchema.safeParse(parsed);
  if (!result.success) {
    throw failure(file, `the persona schema failed: ${result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`, ['Fix the persona against SoulDocumentSchema.'], 'persona_file_invalid');
  }
  const doc: SoulDocument = result.data;
  if (doc.pov !== file.campKey) {
    throw failure(file, `the persona pov "${doc.pov}" does not match manifest camp "${file.campKey}"`, [`Set pov to "${file.campKey}".`], 'persona_camp_mismatch');
  }
  const camp = ctx.campByKey(file.campKey);
  if (!camp) throw failure(file, `manifest camp "${file.campKey}" is absent`, ['Use a camp declared by the active manifest.'], 'persona_camp_mismatch');
  if (file.variantId === null) {
    if (doc.tag !== undefined) throw failure(file, `the default persona unexpectedly carries tag "${doc.tag}"`, ['Remove tag from the default persona.'], 'persona_variant_mismatch');
    return { soul: { ...doc, label: camp.label, pov: camp.key, color: `var(${camp.cssVar})` }, canonicalJson: hashed(parsed), provenance: buildSoulProvenance(file.packPath, raw) };
  }
  const variant = camp.variants.find(v => v.id === file.variantId);
  if (!variant) throw failure(file, `manifest variant "${file.variantId}" is absent from camp "${file.campKey}"`, ['Use a variant declared by the active manifest.'], 'persona_variant_mismatch');
  if (doc.tag !== file.variantId) {
    throw failure(file, `the persona tag "${doc.tag ?? ''}" does not match manifest variant "${file.variantId}"`, [`Set tag to "${file.variantId}".`], 'persona_variant_mismatch');
  }
  return { soul: { ...doc, label: variant.label, pov: camp.key, tag: variant.id, color: `var(${camp.cssVar})` }, canonicalJson: hashed(parsed), provenance: buildSoulProvenance(file.packPath, raw) };
}

/** Resolve every manifest-named default and variant atomically. Pack parse/identity failures never fall back. */
export function resolvePersonaDocuments(ctx: TopicContext, read: PersonaReader, options: PersonaResolveOptions = {}): ResolvedPersonaSet {
  if (!ctx.hasPackLayout) {
    throw new ActionableError({
      goal: 'Resolve the topic personas',
      problem: `topic ${ctx.id} has only a page context, which carries no pack layout`,
      location: 'personaResolver.resolvePersonaDocuments',
      nextSteps: ['Resolve personas on a host with the whole TopicContext; a browser receives the resolved set through the A5 transport.'],
      code: 'persona_pack_layout_required',
    });
  }
  const files = ctx.personaFiles();
  let raws: RawPersona[];
  let source: ResolvedPersonaSet['source'] = 'pack';
  try {
    raws = readAll(files, read, ctx.id, ctx.id === BUILTIN_AI_CONTEXT.id);
  } catch (err) {
    const code = (err as { code?: string })?.code;
    const canFallback = ctx.id === BUILTIN_AI_CONTEXT.id && options.fallbackRead && (code === 'persona_file_absent' || code === 'persona_file_unreadable');
    if (!canFallback) throw err;
    const reason = code === 'persona_file_absent' ? 'absent' : 'unreadable';
    (options.warn ?? console.warn)(`PACK_CONTENT_FALLBACK kind=persona topic=${ctx.id} reason=${reason}`);
    source = 'builtin-ai-fallback';
    raws = readAll(files, options.fallbackRead!, ctx.id, false);
  }

  const defaults: Record<string, PovInfo> = {};
  const variants: Record<string, Record<string, PovInfo>> = {};
  const provenance: Record<string, SoulProvenance> = {};
  const normalizedFiles: ResolvedPersonaSet['normalizedFiles'] = [];
  for (const raw of raws) {
    const parsed = parseOne(raw, ctx);
    const { file } = raw;
    provenance[file.packPath] = parsed.provenance;
    normalizedFiles.push({ packPath: file.packPath, canonicalJson: parsed.canonicalJson });
    if (file.variantId === null) defaults[file.campKey] = parsed.soul;
    else (variants[file.campKey] ??= {})[file.variantId] = parsed.soul;
  }
  normalizedFiles.sort((a, b) => compareText(a.packPath, b.packPath));
  return { defaults, variants, provenance, normalizedFiles, source };
}
