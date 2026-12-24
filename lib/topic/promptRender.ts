// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The platform's prompt-template renderer, TypeScript twin of PowerShell's `Expand-RSPromptTemplate` (t/2787, t/2744). Grammar v1 is t/2744#4 and #6; the vectors
 * that pin it are `__fixtures__/prompt-render-cases.json`, run by this function and by the PowerShell renderer, which must agree on every case.
 *
 * A token is `{{NAME}}`, `{{NAME:ARG}}` or `{{NAME:ARG:ARG}}`; NAME is [A-Za-z][A-Za-z0-9_-]* (case-sensitive), ARG is [A-Za-z0-9_.-]+. Reserved names:
 * TOPIC_NAME TOPIC_DOMAIN CAMP_COUNT CAMP_KEYS CAMP_PREFIXES CAMP_LABELS CAMP_LIST SLOT EACH_CAMP (and CAMP:<field> inside an EACH_CAMP block), CAMP_AT:<n>:<field>
 * (field: key, label, prefix) and the whole-line block SLOT_ELSE:begin:<slot>[:<key>] ... SLOT_ELSE:end, kept only when the slot has no value (t/3142). Any other
 * `{{...}}` is left as text for the caller's replacements and fragments.
 *
 * Passes, one each, never recursive: (a) escapes (a backslash before a double brace renders the double brace); (b) the caller's replacements, literal; (b2) SLOT_ELSE, then CAMP_AT; (c) EACH_CAMP
 * blocks (`EACH_CAMP:begin:<sep>:after-first` skips the first camp, t/3215); (d) the other platform tokens. A value that is inserted is never rescanned for tokens. A reserved token with an unknown slot, style, separator or argument (CAMP_COUNT: words, all, words-with-situations;
 * TOPIC_DOMAIN: hyphenated; t/3105), or one that reads a slot not marked `promptInput: true`, is
 * a platform bug: ActionableError code `template_unknown_token`; a required slot the pack lacks: `template_required_slot_missing`. An absent slot follows the
 * registry's `ifAbsent`: 'omit' (a token alone on its line removes the line and its terminator; an inline token is empty, one warning per distinct token) or
 * 'neutral' (the camp list built from the manifest). Line endings and every byte not replaced are kept.
 *
 * BROWSER-SAFE and PURE: no file access, no module state.
 */

import { ActionableError } from '../debate/errors.js';

export const TEMPLATE_UNKNOWN_TOKEN = 'template_unknown_token';
export const TEMPLATE_REQUIRED_SLOT_MISSING = 'template_required_slot_missing';
export const TEMPLATE_RESERVED_CHARACTER = 'template_reserved_character';

export interface RenderCamp { key: string; label: string; prefix: string; description: string }
export interface RenderContext {
  name: string;
  domainPhrase: string;
  /** In manifest order; a prefix has no hyphen (it renders with one). */
  camps: readonly RenderCamp[];
  /** The pack's slot values by slot id (the tolerant-read result). */
  wording?: Readonly<Record<string, unknown>>;
}
export interface RenderRegistryEntry {
  kind: 'text' | 'list' | 'byKey' | 'records';
  ifAbsent: 'omit' | 'derived';
  /**
   * For 'derived': how the text is built from the manifest (t/2744#11): a CAMP_LIST style, a camp-slot style (CAMP_SLOT_STYLES), 'camp-description' (the keyed camp's description) or 'domain-phrase' (the
   * topic's domain phrase, t/3105), one for the slot or one per key.
   */
  neutralStyle?: string | Readonly<Record<string, string>>;
  required?: boolean;
  /** The slot's text goes into a model prompt. A template may read only such a slot; an entry without the field is refused (t/2744#9). */
  promptInput?: boolean;
}
export interface RenderOptions {
  context: RenderContext;
  registry?: Readonly<Record<string, RenderRegistryEntry>>;
  /** Caller values for exact `{{KEY}}` tokens, inserted literally; a caller key with a reserved name wins. */
  replacements?: Readonly<Record<string, string>>;
  promptName?: string;
  /**
   * Return the text with every literal `{{` (from an escape, a caller value or a wording value) still held as the private marker, so a later pass such as the fragment
   * expansion cannot treat it as a token. The caller finishes with `restoreEscapes`. Default false: the text is final.
   */
  deferEscapes?: boolean;
}
export interface RenderResult { text: string; warnings: string[] }

const SEPS: Readonly<Record<string, string>> = { comma: ', ', or: ' or ', and: ' and ', slash: ' / ', pipe: '|', 'spaced-pipe': ' | ', newline: '\n', 'comma-newline': ',\n' };
const OXFORD: Readonly<Record<string, string>> = { 'oxford-and': 'and', 'oxford-or': 'or' };
const LIST_STYLES: Readonly<Record<string, (c: RenderCamp) => string>> = {
  'bullet-label-prefix': (c) => `- **${c.label}** (${c.prefix}-): ${c.description}`,
  'bullet-key-prefix': (c) => `- **${c.key}** (prefix \`${c.prefix}-\`): ${c.description}`,
  'bullet-label-key': (c) => `- **${c.label}** (${c.key}): ${c.description}`,
};
const RESERVED = new Set(['TOPIC_NAME', 'TOPIC_DOMAIN', 'CAMP_COUNT', 'CAMP_KEYS', 'CAMP_PREFIXES', 'CAMP_LABELS', 'CAMP_LIST', 'SLOT']);
/** The second argument of EACH_CAMP:begin (t/3215): the block for every camp but the first. */
const AFTER_FIRST = 'after-first';
/** Stands for a literal '{{' while the passes run, so an inserted value is never rescanned. A private-use character the templates do not contain. */
const ESC = '';
const TOKEN = '\\{\\{([A-Za-z][A-Za-z0-9_-]*)((?::[A-Za-z0-9_.-]+)*)\\}\\}';

function fail(code: string, problem: string, promptName: string): never {
  throw new ActionableError({
    goal: 'Render a prompt template for a topic',
    problem,
    location: `lib/topic/promptRender.ts${promptName ? `: ${promptName}` : ''}`,
    nextSteps: ['Fix the token in the prompt file: this is platform text, not pack content', 'Or add the slot to the platform registry'],
    code,
  });
}

function joinItems(items: readonly string[], sep: string, promptName: string, token: string): string {
  const oxford = OXFORD[sep];
  if (oxford !== undefined) {
    if (items.length <= 1) return items.join('');
    if (items.length === 2) return `${items[0]} ${oxford} ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, ${oxford} ${items[items.length - 1]}`;
  }
  const joiner = SEPS[sep];
  if (joiner === undefined) fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown separator '${sep}' in ${token}.`, promptName);
  return items.join(joiner);
}

const isDict = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

interface Env {
  context: RenderContext;
  registry: Readonly<Record<string, RenderRegistryEntry>>;
  promptName: string;
  wording: RenderContext['wording'];
  camps: readonly RenderCamp[];
}

/** The neutralStyle that derives a camp's text from its manifest description. */
const CAMP_DESCRIPTION = 'camp-description';

const campLines = (env: Env, style: string): string => env.camps.map(LIST_STYLES[style]).join('\n');

/** The neutralStyle that derives a text from the topic's domain phrase (t/3105). */
const DOMAIN_PHRASE = 'domain-phrase';

const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
const countWord = (n: number): string => COUNT_WORDS[n] ?? String(n);

/** `{{CAMP_COUNT:<form>}}` (t/3105). The situations file is the one extra in 'words-with-situations'. */
const COUNT_FORMS: Readonly<Record<string, (n: number) => string>> = {
  words: countWord,
  all: (n) => (n === 2 ? 'both' : `all ${countWord(n)}`),
  'words-with-situations': (n) => countWord(n + 1),
};

/** The derived styles that use a camp's own slot text (t/3142): the slot, and how the camps' texts are put together. */
const CAMP_SLOT_STYLES: Readonly<Record<string, { slot: string; inline: boolean }>> = {
  'lines-key-voice': { slot: 'campVoice', inline: false },
  'lines-key-guidance': { slot: 'campClassificationGuidance', inline: false },
  'inline-key-voice': { slot: 'campVoice', inline: true },
};

/** Each camp's text (its slot value, else its manifest description), or undefined when a camp has neither. Inline: one line, no full stop at an entry's end. */
function campSlotBlock(context: RenderContext, { slot, inline }: { slot: string; inline: boolean }): string | undefined {
  const texts = context.camps.map((c) => [c.key, campKeyText(context.wording?.[slot], c.key)?.trim() || c.description.trim()]);
  if (texts.some(([, text]) => !text)) return undefined;
  if (!inline) return texts.map(([key, text]) => `  ${key} — ${text}`).join('\n');
  return texts.map(([key, text]) => `${key}: ${text.replace(/\s*[\r\n]+\s*/g, ' ').replace(/\.+$/, '')}`).join('; ');
}

/** A token that takes at most one argument from a fixed set: the plain value without one, else that form; anything else is refused. */
function oneForm(env: Env, args: string[], plain: string, forms: Readonly<Record<string, () => string>>, token: string): string {
  if (args.length === 0) return plain;
  if (args.length > 1 || !Object.hasOwn(forms, args[0])) fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown argument in ${token}.`, env.promptName);
  return forms[args[0]]();
}

/** A byKey/text/list slot's value as the pack supplied it, or null when it did not (or the shape is wrong). */
function suppliedSlotValue(env: Env, id: string, kind: RenderRegistryEntry['kind'], key: string | undefined): string | null {
  if (!env.wording || !Object.hasOwn(env.wording, id)) return null;
  const v = env.wording[id];
  if (kind === 'text') return typeof v === 'string' ? v : null;
  if (kind === 'list') return Array.isArray(v) ? v.map(String).join('\n') : null;
  return campKeyText(v, key);
}

/** A byKey slot's text for one key; a missing or non-text value is not supplied (the two renderers would print a list differently). */
function campKeyText(v: unknown, key: string | undefined): string | null {
  if (!key || !isDict(v) || !Object.hasOwn(v, key)) return null;
  const text = v[key];
  return typeof text === 'string' ? text : null;
}

/** The text one derived style builds, or undefined when the style is unknown or the manifest cannot fill it. */
function builtText(context: RenderContext, style: string, key: string | undefined): string | undefined {
  const nonBlank = (text: string | undefined): string | undefined => (text?.trim() ? text : undefined);
  if (style === CAMP_DESCRIPTION) return nonBlank(context.camps.find((c) => c.key === key)?.description);
  if (style === DOMAIN_PHRASE) return nonBlank(context.domainPhrase);
  if (Object.hasOwn(CAMP_SLOT_STYLES, style)) return campSlotBlock(context, CAMP_SLOT_STYLES[style]);
  return Object.hasOwn(LIST_STYLES, style) ? context.camps.map(LIST_STYLES[style]).join('\n') : undefined;
}

/** The text of a 'derived' slot the pack does not supply, built from the manifest. Never nothing: a slot with no way to build it is refused (t/2744#11). */
function derivedSlotValue(context: RenderContext, def: RenderRegistryEntry, id: string, key: string | undefined, promptName: string): string {
  const styles = def.neutralStyle;
  const style = typeof styles === 'string' ? styles : key && styles && Object.hasOwn(styles, key) ? styles[key] : undefined;
  const text = style ? builtText(context, style, key) : undefined;
  return text ?? fail(TEMPLATE_REQUIRED_SLOT_MISSING, `The topic's wording has no value for slot '${id}', and none can be derived from the manifest.`, promptName);
}

/** A template reads only a slot marked promptInput: page copy and validation data never reach a model (t/2744#9). Fail closed. */
function assertPromptSlot(def: RenderRegistryEntry, token: string, promptName: string): void {
  if (def.promptInput !== true) fail(TEMPLATE_UNKNOWN_TOKEN, `${token} reads a slot that is not a prompt input.`, promptName);
}

/** The value of a SLOT token, or null when the slot is omitted. */
function resolveSlot(env: Env, args: string[], token: string): string | null {
  const id = args[0];
  const key = args.length >= 2 ? args[1] : undefined;
  const def = id && Object.hasOwn(env.registry, id) ? env.registry[id] : undefined;
  if (!id || !def) fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown slot in ${token}.`, env.promptName);
  assertPromptSlot(def, token, env.promptName);
  if (def.kind === 'records') fail(TEMPLATE_UNKNOWN_TOKEN, `${token} reads a records slot, which a template cannot render.`, env.promptName);
  const have = suppliedSlotValue(env, id, def.kind, key);
  if (have !== null) return have;
  if (def.required) fail(TEMPLATE_REQUIRED_SLOT_MISSING, `The topic's wording has no value for required slot '${id}'.`, env.promptName);
  return def.ifAbsent === 'derived' ? derivedSlotValue(env.context, def, id, key, env.promptName) : null;
}

/** The value of one reserved platform token, or null for an omitted slot. */
function resolveToken(env: Env, name: string, args: string[], token: string): string | null {
  const sep = args[0] || 'comma';
  const wrap = (v: string): string => (args[1] === 'quoted' ? `"${v}"` : v);
  const joined = (f: (c: RenderCamp) => string): string => joinItems(env.camps.map((c) => wrap(f(c))), sep, env.promptName, token);
  switch (name) {
    case 'TOPIC_NAME': return env.context.name;
    case 'TOPIC_DOMAIN': return oneForm(env, args, env.context.domainPhrase, { hyphenated: () => env.context.domainPhrase.replaceAll(' ', '-') }, token);
    case 'CAMP_COUNT': {
      const n = env.camps.length;
      return oneForm(env, args, String(n), Object.fromEntries(Object.entries(COUNT_FORMS).map(([form, f]) => [form, () => f(n)])), token);
    }
    case 'CAMP_KEYS': return joined((c) => c.key);
    case 'CAMP_LABELS': return joined((c) => c.label);
    case 'CAMP_PREFIXES': return joined((c) => `${c.prefix}-`);
    case 'CAMP_LIST': {
      const style = args[0];
      if (!style || !Object.hasOwn(LIST_STYLES, style)) fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown camp list style in ${token}.`, env.promptName);
      return campLines(env, style);
    }
    case 'SLOT': return resolveSlot(env, args, token);
    default: return '';
  }
}

/** The {{CAMP_AT:<n>:<field>}} fields (t/3142): one named camp, counted from 1 in manifest order. */
const CAMP_AT_FIELDS: Readonly<Record<string, (c: RenderCamp) => string>> = { key: (c) => c.key, label: (c) => c.label, prefix: (c) => c.prefix };

function campAt(env: Env, args: string[], token: string): string {
  const [n, field] = args;
  const camp = args.length === 2 && /^[1-9]$/.test(n) ? env.camps[Number(n) - 1] : undefined;
  if (!camp || !Object.hasOwn(CAMP_AT_FIELDS, field)) return fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown camp number or field in ${token}.`, env.promptName);
  return CAMP_AT_FIELDS[field](camp);
}

/** True when the pack supplies the slot a SLOT_ELSE block stands in for; the slot is checked as a SLOT token's is. */
function slotSupplied(env: Env, id: string, key: string | undefined, token: string): boolean {
  const def = Object.hasOwn(env.registry, id) ? env.registry[id] : undefined;
  if (!def || def.kind === 'records') return fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown slot in ${token}.`, env.promptName);
  assertPromptSlot(def, token, env.promptName);
  return suppliedSlotValue(env, id, def.kind, key) !== null;
}

/**
 * The two tokens that run before EACH_CAMP (t/3142). `SLOT_ELSE`, whole lines only: the body stays when the slot has no value and goes otherwise, the marker lines
 * always go. Then `CAMP_AT`, so it works inside an EACH_CAMP block too. A marker that is left over (no end, no begin, inline, nested) is refused.
 */
function expandEarlyTokens(text: string, env: Env): string {
  const chosen = text.replace(
    /^[ \t]*\{\{SLOT_ELSE:begin:([A-Za-z0-9_.-]+)(?::([A-Za-z0-9_.-]+))?\}\}[ \t]*\r?\n([\s\S]*?)^[ \t]*\{\{SLOT_ELSE:end\}\}[ \t]*(?:\r?\n|(?![\s\S]))/gm,
    (m, id: string, key: string | undefined, body: string) => (slotSupplied(env, id, key, m.trim().split(/\r?\n/)[0]) ? '' : body),
  );
  const stray = /\{\{SLOT_ELSE[^}]*\}\}/.exec(chosen);
  if (stray) fail(TEMPLATE_UNKNOWN_TOKEN, `${stray[0]} is not part of a whole-line SLOT_ELSE block.`, env.promptName);
  return chosen.replace(/\{\{CAMP_AT((?::[A-Za-z0-9_.-]+)*)\}\}/g, (m, raw: string) => campAt(env, raw.split(':').filter(Boolean), m).replaceAll('{{', ESC));
}

/** Turns the marker `deferEscapes` leaves behind back into the literal double brace. Call it once, after every later pass. */
export function restoreEscapes(text: string): string {
  return text.replaceAll(ESC, '{{');
}

/** The marker stands for a literal double brace while the passes run, so an input that already holds it would be rewritten to `{{`: every input is refused instead (t/2826, both runtimes). */
function assertNoReservedCharacter(template: string, opts: RenderOptions): void {
  const bad = (v: unknown): boolean => (typeof v === 'string' && v.includes(ESC)) || (Array.isArray(v) && v.some(bad)) || (isDict(v) && Object.values(v).some(bad));
  const { context, replacements = {} } = opts;
  const where = bad(template) ? 'the template' : Object.values(replacements).some(bad) ? 'a caller replacement' : bad([context.name, context.domainPhrase, ...context.camps.flatMap((c) => [c.key, c.label, c.prefix, c.description])]) ? 'the topic context' : bad(context.wording) ? 'a wording value' : undefined;
  if (where) fail(TEMPLATE_RESERVED_CHARACTER, `${where} contains U+E000, which the renderer uses internally for a literal double brace.`, opts.promptName ?? '');
}

/** Renders `template` for one topic. Throws an ActionableError (the `code` is `template_unknown_token` or `template_required_slot_missing`). */
export function renderPromptTemplate(template: string, opts: RenderOptions): RenderResult {
  const { context, registry = {}, replacements = {}, promptName = '' } = opts;
  const camps = context.camps;
  const wording = context.wording;
  assertNoReservedCharacter(template, opts);
  const warnings: string[] = [];
  const registryEntry = (id: string): RenderRegistryEntry | undefined => (Object.hasOwn(registry, id) ? registry[id] : undefined);

  // (a) escapes, (b) caller replacements: literal
  let out = template.replaceAll('\\{{', ESC);
  for (const [key, value] of Object.entries(replacements)) out = out.replaceAll(`{{${key}}}`, String(value).replaceAll('{{', ESC));

  const campField = (c: RenderCamp, index: number, field: string, rest: string | undefined, token: string): string => {
    switch (field) {
      case 'key': return c.key;
      case 'label': return c.label;
      case 'prefix': return c.prefix;
      case 'description': return c.description;
      case 'index': return String(index);
      case 'slot': {
        const entry = rest === undefined ? undefined : registryEntry(rest);
        if (!rest || !entry || entry.kind !== 'byKey') fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown camp slot in ${token}.`, promptName);
        assertPromptSlot(entry, token, promptName);
        return campKeyText(wording?.[rest], c.key) ?? (entry.ifAbsent === 'derived' ? derivedSlotValue(context, entry, rest, c.key, promptName) : '');
      }
      default: return fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown camp field '${field}' in ${token}.`, promptName);
    }
  };
  const expandCampFields = (body: string, c: RenderCamp, index: number): string =>
    body.replace(/\{\{CAMP:([A-Za-z0-9_.-]+)(?::([A-Za-z0-9_.-]+))?\}\}/g, (m, field: string, rest: string | undefined) => campField(c, index, field, rest, m));
  const eachCamp = (body: string, rawArgs: string, term: string | null): string => {
    const [sepName, which, ...extra] = rawArgs.split(':').filter(Boolean);
    if (extra.length > 0 || (which !== undefined && which !== AFTER_FIRST)) return fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown argument in {{EACH_CAMP:begin${rawArgs}}}.`, promptName);
    // 'after-first' drops the first camp; CAMP:index still counts from the manifest
    const first = which === AFTER_FIRST ? 1 : 0;
    // slice before expanding, as PowerShell does: a dropped camp's fields are never read
    const items = camps.slice(first).map((c, i) => expandCampFields(body, c, i + first).replaceAll('{{', ESC));
    if (term !== null) {
      // whole-line block: the body carries its own terminator; join on the separator, then restore one terminator
      const trimmed = items.map((s) => s.replace(/[\r\n]+$/, ''));
      let sep: string;
      if (sepName === 'newline') sep = term;
      else if (sepName !== undefined && Object.hasOwn(SEPS, sepName)) sep = SEPS[sepName].replaceAll('\n', term);
      else return fail(TEMPLATE_UNKNOWN_TOKEN, `Unknown separator '${sepName ?? ''}' in EACH_CAMP.`, promptName);
      return trimmed.join(sep) + term;
    }
    return joinItems(items, sepName || 'newline', promptName, 'EACH_CAMP');
  };

  // (b2) SLOT_ELSE blocks and CAMP_AT
  const env: Env = { context, registry, promptName, wording, camps };
  out = expandEarlyTokens(out, env);

  // (c) EACH_CAMP blocks: whole-line form first, then inline
  out = out.replace(
    /^[ \t]*\{\{EACH_CAMP:begin((?::[A-Za-z0-9_.-]+)*)\}\}[ \t]*(\r?\n)([\s\S]*?)^[ \t]*\{\{EACH_CAMP:end\}\}[ \t]*(?:\r?\n|(?![\s\S]))/gm,
    (_m, args: string, term: string, body: string) => eachCamp(body, args, term),
  );
  out = out.replace(/\{\{EACH_CAMP:begin((?::[A-Za-z0-9_.-]+)*)\}\}([\s\S]*?)\{\{EACH_CAMP:end\}\}/g, (_m, args: string, body: string) => eachCamp(body, args, null));

  // (d) the other platform tokens
  const resolve = (name: string, args: string[], token: string): string | null => resolveToken(env, name, args, token);
  const argsOf = (raw: string): string[] => raw.split(':').filter(Boolean);
  const warned = new Set<string>();

  // whole-line absent slots first: a line that is only an absent slot token disappears with its terminator
  out = out.replace(new RegExp(`^[ \\t]*${TOKEN}[ \\t]*(?:\\r?\\n|(?![\\s\\S]))`, 'gm'), (m: string, name: string, rawArgs: string) => {
    if (name !== 'SLOT') return m;
    const value = resolve(name, argsOf(rawArgs), m.trim());
    if (value === null) return '';
    const terminator = /(\r?\n)$/.exec(m)?.[1] ?? '';
    return value.replaceAll('{{', ESC) + terminator;
  });
  out = out.replace(new RegExp(TOKEN, 'g'), (m: string, name: string, rawArgs: string) => {
    if (!RESERVED.has(name)) return m;
    const value = resolve(name, argsOf(rawArgs), m);
    if (value === null) {
      if (!warned.has(m)) { warned.add(m); warnings.push(`renderPromptTemplate${promptName ? ` (${promptName})` : ''}: ${m} has no value for this topic; rendered empty.`); }
      return '';
    }
    return value.replaceAll('{{', ESC);
  });
  return { text: opts.deferEscapes ? out : restoreEscapes(out), warnings };
}
