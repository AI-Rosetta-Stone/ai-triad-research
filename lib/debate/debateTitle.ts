// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * A readable title and a 2 to 4 sentence description for a document or URL debate (t/1855, t/1856). Drafted ONCE, at creation, from the
 * source's own title and the first section of its text, and stored on `session.topic` (title, description, title_provenance, title_model).
 *
 * Pure of I/O: the model call is injected. One attempt, no retry. A thrown call, an unparsable reply or an invalid reply gives the
 * FALLBACK, never a blank: the source's own title, else the URL without its scheme, else the file name, with a WARN. The source text is
 * untrusted (a fetched page can carry instructions and its text is shown to readers): the prompt fences it as data and the validator
 * rejects web addresses, markup and line breaks in the title (TL, t/1855#4).
 */

import type { DebateSourceType } from './types/session.js';
import type { TitleProvenance } from './types/titleProvenance.js';
import { documentTitlePrompt, topicTitlePrompt, titleRewritePrompt } from './prompts/debateTitle.js';
import { parseJsonRobust } from './helpers.js';
import { ActionableError } from './errors.js';

export const TITLE_MAX_CHARS = 60;
/** A title trimmed to a word boundary that leaves fewer characters than this is not used (t/2154). */
export const TITLE_MIN_TRIMMED_CHARS = 12;
/** An op-ed's shortest accepted title: low enough for a whole short one such as 'The ASI Ban' (t/3039). */
export const OPED_TITLE_MIN_CHARS = 8;
export const DESCRIPTION_MAX_CHARS = 600;
export const DESCRIPTION_MIN_SENTENCES = 2;
export const DESCRIPTION_MAX_SENTENCES = 4;
/** The first section of the source that goes to the model. */
export const FIRST_SECTION_MAX_CHARS = 4000;

/** Runtime list for the persisted-schema enum (lib/oped/schemas.ts); the type lives in the leaf (t/2556, t/2591). */
export const TITLE_PROVENANCES = ['ai-drafted', 'human-edited', 'fallback'] as const satisfies readonly TitleProvenance[];
export type { TitleProvenance };

// Fails to compile if a TitleProvenance member is missing from TITLE_PROVENANCES.
type MissingProvenance = Exclude<TitleProvenance, (typeof TITLE_PROVENANCES)[number]>;
const _provenanceListIsComplete: [MissingProvenance] extends [never] ? true : never = true;
void _provenanceListIsComplete;

export interface DraftedTitle {
  title: string;
  /** Absent on a fallback. */
  description?: string;
  provenance: 'ai-drafted' | 'fallback';
  /** The model that drafted it; absent on a fallback. */
  model?: string;
}

export interface DebateTitleInput {
  debateId: string;
  sourceType: DebateSourceType;
  /** For a document: the file path; for a URL: the URL. */
  sourceRef: string;
  sourceContent: string;
  /** The model named for the call (recorded as the provenance model unless the call reports the serving model). */
  model: string;
  /** What the topic already carries: when a title is there (any provenance) nothing is drafted. */
  existing?: { title?: string };
  /** One model call: prompt in, text (or text plus the serving model) out. */
  generate: (prompt: string) => Promise<string | { text: string; model?: string }>;
  /** Logs a WARN. */
  warn: (operation: string, error: unknown, recovery: string) => void;
}

/** The URL as a person reads it: no scheme, no trailing slash, no tracking query or fragment. */
export function urlLabel(url: string): string {
  const noScheme = url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '');
  const noTail = noScheme.replace(/[?#].*$/, '').replace(/\/+$/, '');
  return noTail || url.trim();
}

/** The source's own title: its first Markdown heading or `Title:` line in the first 2,000 characters; else null. */
export function sourceTitleOf(sourceContent: string): string | null {
  const head = sourceContent.slice(0, 2000);
  const heading = /^\s{0,3}#{1,2}\s+(.+?)\s*#*\s*$/m.exec(head);
  const titleLine = /^\s*title:\s*(.+?)\s*$/im.exec(head);
  const raw = (heading?.[1] ?? titleLine?.[1] ?? '').replace(/\s+/g, ' ').trim();
  return raw.length >= 3 ? raw : null;
}

/** A file name without its folder and extension: the last-resort title of a document. */
function fileLabel(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[-_]+/g, ' ').trim() || path;
}

/** A clause must keep at least this many characters for a clause-boundary cut to be used (t/2218). */
export const TITLE_MIN_CLAUSE_CHARS = 25;

/** Words a title must not end on: a title that ends on one is cut mid-phrase ('... speed vs', '... risk for'). */
const TRAILING_CONNECTIVE = /\s+(?:vs\.?|versus|or|and|for|of|in|on|to|with|at|by|from|the|a|an)$/i;

/** True when the title ends on a connective (a dangling word), so it reads as cut off. */
export function endsOnConnective(title: string): boolean {
  return TRAILING_CONNECTIVE.test(title.trim());
}

/** Trailing connectives, then trailing full stops, commas, colons, semicolons and dashes, stripped until neither is left. */
function stripTitleEnd(text: string): string {
  let t = text.trim();
  for (;;) {
    const next = t.replace(/[\s.,:;\-\u2013\u2014]+$/, '').replace(TRAILING_CONNECTIVE, '');
    if (next === t) return t;
    t = next;
  }
}

/**
 * A title of at most TITLE_MAX_CHARS: unchanged when it fits, else cut so that it reads as a complete phrase (t/2154, t/2218):
 * 1. at the last clause boundary (':' , ',' or a spaced dash) within the cap, if that leaves at least TITLE_MIN_CLAUSE_CHARS;
 * 2. else at the last word boundary at or before the cap;
 * and in both cases trailing connectives (vs, or, and, for, of, in, ...) and punctuation are stripped. With no boundary before the cap
 * (one long word) the result is '' so the caller falls back, unless `hard`, which cuts at the cap.
 */
export function cutTitle(title: string, hard = false, maxChars = TITLE_MAX_CHARS): string {
  if (title.length <= maxChars) return title;
  const head = title.slice(0, maxChars);
  const clauseEnds = [...head.matchAll(/:|,|\s[-\u2013\u2014]\s/g)].map(m => m.index ?? 0);
  for (let i = clauseEnds.length - 1; i >= 0; i--) {
    const clause = stripTitleEnd(head.slice(0, clauseEnds[i]));
    if (clause.length >= TITLE_MIN_CLAUSE_CHARS) return clause;
  }
  const atBoundary = /\s/.test(title.charAt(maxChars));
  const lastSpace = head.search(/\s\S*$/);
  const cut = atBoundary ? head : lastSpace > 0 ? head.slice(0, lastSpace) : hard ? head : '';
  return hard && lastSpace <= 0 && !atBoundary ? cut.replace(/[\s.,:;\-\u2013\u2014]+$/, '') : stripTitleEnd(cut);
}

/** The title when nothing was drafted: the source's own title, else the URL, else the file name. Never blank. */
export function fallbackTitle(input: Pick<DebateTitleInput, 'sourceType' | 'sourceRef' | 'sourceContent'>): string {
  const own = sourceTitleOf(input.sourceContent);
  if (own) return cutTitle(own, true);
  const ref = input.sourceRef.trim();
  const label = input.sourceType === 'url' ? urlLabel(ref) : fileLabel(ref);
  return label ? cutTitle(label, true) : 'Untitled source';
}

const URL_PATTERN = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(?:com|org|net|io|gov|edu|ai|co)\b\//i;
const MARKUP_PATTERN = /<[^>]*>|[`*]|\[[^\]]*\]\(|^\s{0,3}(?:#{1,6}\s|>\s|[-+]\s)/m;

/** Sentence count: a stop followed by space and a capital or digit, not after an initial or a common abbreviation. */
export function countSentences(text: string): number {
  const t = text.trim();
  if (!t) return 0;
  let count = 1;
  const re = /([.!?]["')\]]*)\s+(?=[A-Z0-9"'(])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) {
    const before = t.slice(0, m.index + 1);
    if (/(?:\b[A-Z]\.){1,}$/.test(before) || /\b(?:Mr|Mrs|Ms|Dr|Prof|vs|St|No|Inc|Ltd|etc)\.$/.test(before)) continue;
    count++;
  }
  return count;
}

/** The validated, cut title of a topic reply (`{"title"}` only), or the reason it is not accepted (t/2189). Same checks and cut as validateDraft. */
export function validateTopicTitle(raw: unknown, maxChars = TITLE_MAX_CHARS): { ok: true; title: string; full: string } | { ok: false; problem: string } {
  const r = (raw ?? {}) as { title?: unknown };
  if (typeof r.title !== 'string') return { ok: false, problem: 'the reply has no string "title"' };
  const full = r.title.trim().replace(/\.$/, '').trim();
  if (full.length < 1) return { ok: false, problem: 'the title is empty' };
  if (/[\r\n]/.test(r.title.trim())) return { ok: false, problem: 'the title has a line break' };
  if (URL_PATTERN.test(full)) return { ok: false, problem: 'the reply contains a web address' };
  if (MARKUP_PATTERN.test(full)) return { ok: false, problem: 'the reply contains markup' };
  const title = cutTitle(full, false, maxChars);
  if (full.length > maxChars && title.length < TITLE_MIN_TRIMMED_CHARS) {
    return { ok: false, problem: `the title is ${full.length} characters and a word-boundary cut at ${maxChars} leaves ${title.length} (need ${TITLE_MIN_TRIMMED_CHARS})` };
  }
  return { ok: true, title, full };
}

/** The validated title and description, or the reason the reply is not accepted. */
export function validateDraft(raw: unknown): { ok: true; title: string; description: string; full: string } | { ok: false; problem: string } {
  const r = (raw ?? {}) as { title?: unknown; description?: unknown };
  if (typeof r.title !== 'string' || typeof r.description !== 'string') return { ok: false, problem: 'the reply has no string "title" and "description"' };
  const full = r.title.trim().replace(/\.$/, '').trim();
  const description = r.description.trim().replace(/\s*\n\s*/g, ' ');
  if (full.length < 1) return { ok: false, problem: 'the title is empty' };
  if (/[\r\n]/.test(r.title.trim())) return { ok: false, problem: 'the title has a line break' };
  if (URL_PATTERN.test(full) || URL_PATTERN.test(description)) return { ok: false, problem: 'the reply contains a web address' };
  if (MARKUP_PATTERN.test(full) || MARKUP_PATTERN.test(description)) return { ok: false, problem: 'the reply contains markup' };
  // An over-long title is trimmed at a word boundary, not rejected (t/2154); a trim that leaves too little falls back.
  const title = cutTitle(full);
  if (full.length > TITLE_MAX_CHARS && title.length < TITLE_MIN_TRIMMED_CHARS) {
    return { ok: false, problem: `the title is ${full.length} characters and a word-boundary cut at ${TITLE_MAX_CHARS} leaves ${title.length} (need ${TITLE_MIN_TRIMMED_CHARS})` };
  }
  if (description.length > DESCRIPTION_MAX_CHARS) return { ok: false, problem: `the description is ${description.length} characters (at most ${DESCRIPTION_MAX_CHARS})` };
  const sentences = countSentences(description);
  if (sentences < DESCRIPTION_MIN_SENTENCES || sentences > DESCRIPTION_MAX_SENTENCES) return { ok: false, problem: `the description has ${sentences} sentences (${DESCRIPTION_MIN_SENTENCES} to ${DESCRIPTION_MAX_SENTENCES})` };
  return { ok: true, title, description, full };
}

const SAYS_AI = /\bA\.?I\b|\bartificial intelligence\b/i;

/**
 * t/3039: an op-ed about 'Artificial Superintelligence' was titled as one about 'Artificial Intelligence', a much broader thing. True when the title says
 * AI and the headline does not. It catches this one form of the error; the prompt carries the general rule.
 */
export function broadensToAi(title: string, headline: string): boolean {
  return SAYS_AI.test(title) && !SAYS_AI.test(headline);
}

/**
 * The op-ed path (t/3039): a title is stored only as the model wrote it, whole. It is never cut, because a word-boundary cut cannot tell a whole phrase
 * from half of one ('The Dangerous Ban on Artificial'). A draft over the cap or ending on a connective gets the one rewrite call; anything unusable
 * gives null, so nothing is stored and the list shows the headline. Never throws.
 */
async function draftOpedTitle(input: ShortTitleInput, text: string, maxChars: number): Promise<DraftedTitle | null> {
  const headline = input.text.trim().split(/\r?\n/)[0];
  const none = (problem: unknown): null => {
    input.warn(TITLE_WARN_LABEL.oped, problem, 'Storing no short title, so the row shows the headline');
    return null;
  };
  const read = async (prompt: string): Promise<{ title: string; model?: string } | { problem: string }> => {
    const out = await input.generate(prompt);
    const { text: reply, model } = typeof out === 'string' ? { text: out, model: undefined } : out;
    const head = `(head: ${reply.slice(0, 120).replace(/\s+/g, ' ')})`;
    let parsed: unknown;
    try { parsed = parseJsonRobust(reply); } catch { /* telemetry — silent by design: the returned problem is WARNed by the caller */ return { problem: `the reply is not JSON ${head}` }; }
    const v = validateTopicTitle(parsed, Number.MAX_SAFE_INTEGER);   // the same content checks, with no cut
    if (!v.ok) return { problem: `${v.problem} ${head}` };
    if (v.full.length < OPED_TITLE_MIN_CHARS) return { problem: `the title is ${v.full.length} characters, under ${OPED_TITLE_MIN_CHARS} ${head}` };
    if (broadensToAi(v.full, headline)) return { problem: `the title says AI and the headline does not ${head}` };
    return { title: v.full, model };
  };
  const unfit = (title: string): string | null =>
    title.length > maxChars ? `${title.length} characters, over ${maxChars}` : endsOnConnective(title) ? 'ends on a connective' : null;
  try {
    let r = await read(topicTitlePrompt(text, 'oped', maxChars));
    if ('problem' in r) return none(r.problem);
    let model = r.model;
    if (unfit(r.title)) {
      r = await read(titleRewritePrompt(r.title, 'oped', maxChars));
      if ('problem' in r) return none(`the rewrite is not usable: ${r.problem}`);
      const still = unfit(r.title);
      if (still) return none(`the rewrite is not usable: it is ${still}`);
      model = r.model ?? model;
    }
    return { title: r.title, provenance: 'ai-drafted', model: model ?? input.model };
  } catch (err) {
    return none(err);
  }
}

/**
 * A draft over TITLE_MAX_CHARS gets ONE more call that asks for a shorter, complete rewrite (t/2218). Only when that is not usable (not JSON, still over
 * the cap, too short, ends on a connective, markup, a web address, a thrown call) does the cut stand, with a WARN naming why. Never throws.
 */
async function shortenTitle(input: TitleCall, longTitle: string, cut: string, maxChars = TITLE_MAX_CHARS, kind: ShortTitleKind = 'debate'): Promise<{ title: string; model?: string }> {
  let problem: string;
  try {
    const out = await input.generate(titleRewritePrompt(longTitle, kind, maxChars));
    const text = typeof out === 'string' ? out : out.text;
    const servedBy = typeof out === 'string' ? undefined : out.model;
    const r = validateTopicTitle(parseJsonRobust(text), maxChars);
    if (!r.ok) problem = `the rewrite is not usable: ${r.problem}`;
    else if (r.full.length > maxChars) problem = `the rewrite is ${r.full.length} characters, over ${maxChars}`;
    else if (r.full.length < TITLE_MIN_TRIMMED_CHARS) problem = `the rewrite is ${r.full.length} characters, under ${TITLE_MIN_TRIMMED_CHARS}`;
    else if (endsOnConnective(r.full)) problem = 'the rewrite ends on a connective';
    else return { title: r.full, model: servedBy ?? input.model };
  } catch (err) {
    problem = `the rewrite call failed: ${err instanceof Error ? err.message : String(err)}`;
  }
  input.warn(TITLE_WARN_LABEL[kind], problem, `Using the draft cut to "${cut}" instead of a rewrite`);
  return { title: cut };
}

/**
 * A draft that needs the rewrite call (t/2218, t/2219): over TITLE_MAX_CHARS, or short enough but ending on a connective ('... speed vs').
 * The cut it falls back to is the draft with its dangling words stripped (when that still leaves a usable title), else the draft as it is.
 */
async function settleTitle(input: TitleCall, v: { full: string; title: string }, draftModel: string | undefined, maxChars = TITLE_MAX_CHARS, kind: ShortTitleKind = 'debate'): Promise<{ title: string; model: string }> {
  const dangling = v.full.length <= maxChars && endsOnConnective(v.full);
  if (v.full.length <= maxChars && !dangling) return { title: v.title, model: draftModel ?? input.model };
  const stripped = dangling ? stripTitleEnd(v.full) : v.title;
  const cut = stripped.length >= TITLE_MIN_TRIMMED_CHARS ? stripped : v.title;
  const r = await shortenTitle(input, v.full, cut, maxChars, kind);
  return { title: r.title, model: r.model ?? draftModel ?? input.model };
}

/** What the model call needs: the one injected call, the named model and the WARN. */
type TitleCall = Pick<DebateTitleInput, 'model' | 'generate' | 'warn'>;

/** What a short title is for: it only changes the noun in the prompt and the label of the WARN (t/2493, PI UX t/2492). */
export type ShortTitleKind = 'debate' | 'chat' | 'oped';

const TITLE_WARN_LABEL: Record<ShortTitleKind, string> = { debate: 'Debate title', chat: 'Chat title', oped: 'Op-ed title' };
/** What each kind calls its source text in the WARN ("Using the topic cut to ..."). */
const TITLE_SOURCE_WORD: Record<ShortTitleKind, string> = { debate: 'topic', chat: 'message', oped: 'article' };

/** The smallest cap that still lets the clause and trimming rules work (TITLE_MIN_CLAUSE_CHARS and TITLE_MIN_TRIMMED_CHARS fit inside it). */
export const SHORT_TITLE_MIN_CAP = 30;
export const SHORT_TITLE_MAX_CAP = 120;

export interface ShortTitleInput extends TitleCall {
  kind: ShortTitleKind;
  /** The text to title: the typed topic, the first message of a chat, or the start of an op-ed. */
  text: string;
  /** The title cap in characters (default {@link TITLE_MAX_CHARS}). */
  maxChars?: number;
  /** When a title is there already (any provenance) nothing is drafted. */
  existing?: { title?: string };
}

/**
 * The shared short-title generator (t/2493; the debate topic path of t/2189, PI D-159, is its first user). `text`, after whitespace is collapsed, of `maxChars`
 * characters or fewer is already a good title: no call, null. A longer one is drafted from the text alone (fenced as data), cut at a clause or word boundary and,
 * when still over the cap or ending on a connective, shortened by ONE more call; on any failure the fallback is the text cut at the cap (never blank) with a WARN.
 * Drop-not-cut: a title that cannot be cut cleanly is never used as a fragment. No description. For `debate` and `chat`, `kind` only changes the noun in
 * the prompt and the WARN label. An `oped` follows {@link draftOpedTitle}: never cut, and null when no whole title came back (t/3039).
 */
export async function draftShortTitle(input: ShortTitleInput): Promise<DraftedTitle | null> {
  const maxChars = input.maxChars ?? TITLE_MAX_CHARS;
  if (!Number.isInteger(maxChars) || maxChars < SHORT_TITLE_MIN_CAP || maxChars > SHORT_TITLE_MAX_CAP) {
    throw new ActionableError({
      goal: 'Draft a short title', problem: `maxChars must be a whole number from ${SHORT_TITLE_MIN_CAP} to ${SHORT_TITLE_MAX_CAP}, got ${String(maxChars)}`,
      location: 'lib/debate/debateTitle.ts draftShortTitle', nextSteps: [`Pass maxChars between ${SHORT_TITLE_MIN_CAP} and ${SHORT_TITLE_MAX_CAP}, or leave it out for ${TITLE_MAX_CHARS}`],
    });
  }
  if (input.existing?.title) return null;
  const text = input.text.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return null;
  if (input.kind === 'oped') return draftOpedTitle(input, text, maxChars);
  const fall = (problem: unknown): DraftedTitle => {
    const title = cutTitle(text, true, maxChars);
    input.warn(TITLE_WARN_LABEL[input.kind], problem, `Using the ${TITLE_SOURCE_WORD[input.kind]} cut to "${title}" instead of a drafted title`);
    return { title, provenance: 'fallback' };
  };
  try {
    const out = await input.generate(topicTitlePrompt(text, input.kind, maxChars));
    const { text: reply, model } = typeof out === 'string' ? { text: out, model: undefined } : out;
    let parsed: unknown;
    try { parsed = parseJsonRobust(reply); } catch { return fall(`the reply is not JSON (head: ${reply.slice(0, 120).replace(/\s+/g, ' ')})`); }
    const v = validateTopicTitle(parsed, maxChars);
    if (!v.ok) return fall(`${v.problem} (head: ${reply.slice(0, 120).replace(/\s+/g, ' ')})`);
    const { title, model: servedBy } = await settleTitle(input, v, model, maxChars, input.kind);
    return { title, provenance: 'ai-drafted', model: servedBy };
  } catch (err) {
    return fall(err);
  }
}

/** The topic path (t/2189): the typed topic (topic.final) drafted by the shared generator, as a debate. */
function draftTopicTitle(input: DebateTitleInput): Promise<DraftedTitle | null> {
  return draftShortTitle({ kind: 'debate', text: input.sourceContent, model: input.model, existing: input.existing, generate: input.generate, warn: input.warn });
}

/**
 * Draft the title and description. Returns null when nothing is to be drafted (no call is made): a topic of 60 characters or fewer, situations or other debate,
 * an empty source, or a debate whose topic already has a title (a reload, a user's edit). Otherwise always returns a title.
 */
export async function draftDebateTitle(input: DebateTitleInput): Promise<DraftedTitle | null> {
  if (input.sourceType === 'topic') return draftTopicTitle(input);
  if (input.sourceType !== 'document' && input.sourceType !== 'url') return null;
  if (input.existing?.title) return null;
  if (input.sourceContent.trim() === '') return null;
  const fall = (problem: unknown): DraftedTitle => {
    const title = fallbackTitle(input);
    input.warn('Debate title', problem, `Using "${title}" (the source's own title or its address) instead of a drafted title`);
    return { title, provenance: 'fallback' };
  };
  // The dialog stores a failed fetch as '[Failed to fetch URL content: ...]': that is not the source, so no call is made on it.
  if (input.sourceContent.trimStart().startsWith('[Failed to fetch URL content')) return fall('the source could not be fetched, so there is nothing to describe');
  try {
    const prompt = documentTitlePrompt(sourceTitleOf(input.sourceContent), input.sourceContent.slice(0, FIRST_SECTION_MAX_CHARS));
    const out = await input.generate(prompt);
    const { text, model } = typeof out === 'string' ? { text: out, model: undefined } : out;
    let parsed: unknown;
    try { parsed = parseJsonRobust(text); } catch { return fall(`the reply is not JSON (head: ${text.slice(0, 120).replace(/\s+/g, ' ')})`); }
    const v = validateDraft(parsed);
    if (!v.ok) return fall(`${v.problem} (head: ${text.slice(0, 120).replace(/\s+/g, ' ')})`);
    const { title, model: servedBy } = await settleTitle(input, v, model);
    return { title, description: v.description, provenance: 'ai-drafted', model: servedBy };
  } catch (err) {
    return fall(err);
  }
}
