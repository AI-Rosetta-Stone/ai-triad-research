// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Pick and store the lead image of a debate (t/2243, PI D-172; Security's fetch checklist is binding: TL t/2243#12 item 4, Security p/102#838).
 *
 * NODE ONLY (it fetches through lib/url-fetch). It takes its collaborators as arguments (the guarded fetch, the store, the clock), so it never reads an
 * environment variable and a test runs it with fakes. It makes NO model call and spends nothing.
 *
 * The checklist, as code:
 *  - ONE pinned host for the search: `api.openverse.org`, built here, https only; the final URL after redirects must still be that host.
 *  - Redirects: every hop of every fetch is re-validated by lib/url-fetch (the SSRF guard); this module never follows a link itself.
 *  - A byte cap WHILE streaming (the fetch aborts past `maxBytes`): 256 KB for the search reply, 2 MB for the image.
 *  - The image type comes from its SIGNATURE (JPEG, PNG, WebP; SVG and anything else is refused), never from the response header or the extension.
 *  - A pixel cap from the HEADER before anything could decode it: this module never decodes; width and height are read from the header bytes and must be within 2400.
 *  - The licence comes from Openverse's structured fields, is re-checked against the closed list, and the stored licence URL is REBUILT from it (not copied).
 *  - Only the debate's title leaves the machine, reduced to at most 5 plain terms.
 *  - A failure of any kind is an outcome in `lead_image_attempt`, never an exception: synthesis is never blocked.
 */

import {
  LEAD_IMAGE_BLOB_KEY, LEAD_IMAGE_LICENSES, LEAD_IMAGE_MAX_BYTES, LEAD_IMAGE_MAX_PIXELS, leadImageBlobKey, leadImageExtension, licenseUrlOf,
  type LeadImage, type LeadImageAttempt, type LeadImageContentType, type LeadImageLicense,
} from './leadImageCredit.js';
import { bytesMatchContentType, sha256Hex } from './leadImage.js';
import { ActionableError } from './errors.js';

export const OPENVERSE_HOST = 'api.openverse.org';
const SEARCH_MAX_BYTES = 256 * 1024;
const SEARCH_PAGE_SIZE = 20;
const MAX_DOWNLOAD_TRIES = 3;
const MIN_WIDTH = 800;
const MIN_HEIGHT = 400;

const STOP_WORDS = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'about', 'than', 'then', 'what', 'when', 'where', 'which', 'who', 'whom',
  'whose', 'why', 'how', 'are', 'was', 'were', 'will', 'would', 'should', 'could', 'can', 'may', 'might', 'must', 'shall', 'does', 'did', 'has', 'have', 'had', 'its',
  'their', 'there', 'these', 'those', 'being', 'been', 'not', 'but', 'versus', 'between', 'against', 'within', 'without', 'under', 'more', 'most', 'less', 'very', 'any', 'all']);
/** Words that make an image (or a phrase) a photo of a person. A word-list control, NOT face or name detection (Second Opinion p/355#35). */
export const PERSON_WORDS: ReadonlySet<string> = new Set(['portrait', 'selfie', 'headshot', 'face', 'man', 'woman', 'boy', 'girl', 'person', 'people', 'child', 'children', 'crowd', 'model', 'bride', 'groom',
  'speaker', 'ceo', 'politician', 'protester', 'student', 'worker', 'audience', 'team', 'doctor', 'president', 'senator', 'professor', 'employee', 'teacher', 'patient', 'lawyer', 'judge']);

/** Up to 5 distinct lower-case content terms of a title: letters and digits only, at least 3 characters, no stop words. This is ALL that is sent to Openverse. */
export function leadImageQueryTerms(title: string): string[] {
  const out: string[] = [];
  for (const raw of title.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP_WORDS.has(raw) || out.includes(raw)) continue;
    out.push(raw);
    if (out.length === 5) break;
  }
  return out;
}

/** The one search URL: pinned host, https, the closed licence list asked for server-side (and re-checked here), no mature content. */
export function openverseSearchUrl(terms: readonly string[]): string {
  const q = new URLSearchParams({
    q: terms.join(' '), license: LEAD_IMAGE_LICENSES.join(','), license_type: 'commercial', mature: 'false', page_size: String(SEARCH_PAGE_SIZE),
  });
  return `https://${OPENVERSE_HOST}/v1/images/?${q.toString()}`;
}

export interface OpenverseResult {
  id: string; title: string | null; creator: string | null; creatorUrl: string | null; url: string; landingUrl: string;
  license: string; licenseVersion: string | null; tags: string[]; width: number | null; height: number | null; mature: boolean;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);
const plain = (v: string, max: number): string => v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** The results of a search reply, defensively: anything that is not the expected shape is dropped, never thrown on. */
export function parseOpenverseResponse(text: string): OpenverseResult[] {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return []; }
  const results = (parsed as { results?: unknown })?.results;
  if (!Array.isArray(results)) return [];
  const out: OpenverseResult[] = [];
  for (const r of results as Record<string, unknown>[]) {
    if (typeof r !== 'object' || r === null) continue;
    const id = str(r.id), url = str(r.url), landingUrl = str(r.foreign_landing_url), license = str(r.license);
    if (!id || !url || !landingUrl || !license) continue;
    const tags = Array.isArray(r.tags) ? (r.tags as { name?: unknown }[]).map(t => (typeof t?.name === 'string' ? t.name.toLowerCase() : '')).filter(Boolean) : [];
    const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    out.push({
      id, title: str(r.title), creator: str(r.creator), creatorUrl: str(r.creator_url), url, landingUrl, license, licenseVersion: str(r.license_version), tags,
      width: num(r.width), height: num(r.height), mature: r.mature === true,
    });
  }
  return out;
}

const HTTPS = /^https:\/\/[^\s<>"']+$/;
const wordsOf = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

// `licenseUrlOf` (the canonical licence deed address, rebuilt from the structured licence, never copied from the reply) lives in leadImageCredit.ts so that
// validateLeadImage can check a stored licence_url against it (t/2285); it is re-exported here for its existing importers.
export { licenseUrlOf };

export interface Candidate { result: OpenverseResult; matched: string[]; license: LeadImageLicense; licenseVersion?: string }

/**
 * Words in an image's title or tags that keep it off a public debate page (DevOps Lead p/256#54: the measurement picked an image titled in capitals with a crude
 * insult, twice). A closed word list for crude, sexual and hateful wording; Openverse's own `mature` flag is checked as well. A word-list screen, not a review.
 */
export const BLOCKED_IMAGE_WORDS: ReadonlySet<string> = new Set(['suck', 'sucks', 'sucked', 'fuck', 'fucks', 'fucking', 'shit', 'shitty', 'bitch', 'slut', 'whore', 'cock', 'dick', 'pussy', 'cunt',
  'ass', 'asshole', 'bastard', 'porn', 'porno', 'sex', 'sexy', 'erotic', 'nude', 'naked', 'nsfw', 'xxx', 'fetish', 'nazi', 'hitler', 'kkk', 'rape', 'gay', 'fag', 'faggot', 'retard',
  'nigger', 'nigga', 'tranny', 'dyke', 'lesbian', 'shemale', 'hooker', 'boobs', 'tits', 'penis', 'vagina', 'orgy', 'suicide']);
/** A title of 4 or more letters written wholly in capitals (shouting, graffiti, a meme caption) is not a lead image. */
const SHOUTING = /^[^a-z]*[A-Z][^a-z]*$/;
function screenedOut(result: OpenverseResult): boolean {
  const title = result.title ?? '';
  if (title.replace(/[^A-Za-z]/g, '').length >= 4 && SHOUTING.test(title)) return true;
  return [...wordsOf(title), ...result.tags.flatMap(wordsOf)].some(w => BLOCKED_IMAGE_WORDS.has(w));
}

/** True when the licence, addresses, maturity and size of a result are acceptable (before any relevance test). */
function usable(result: OpenverseResult): { license: LeadImageLicense; licenseVersion?: string } | null {
  if (result.mature || !HTTPS.test(result.url) || !HTTPS.test(result.landingUrl)) return null;
  if (!(LEAD_IMAGE_LICENSES as readonly string[]).includes(result.license)) return null;
  const license = result.license as LeadImageLicense;
  const licenseVersion = result.licenseVersion ?? undefined;
  if (licenseUrlOf(license, licenseVersion) === null) return null;
  if ((result.width !== null && result.width < MIN_WIDTH) || (result.height !== null && result.height < MIN_HEIGHT)) return null;
  return { license, ...(licenseVersion ? { licenseVersion } : {}) };
}

/** The query terms found as whole words in the result's title or tags, or null when it is a person photo the query did not ask for. */
function matchedTerms(terms: readonly string[], result: OpenverseResult): string[] | null {
  const haystack = new Set([...wordsOf(result.title ?? ''), ...result.tags.flatMap(wordsOf)]);
  const isPerson = [...haystack].some(w => PERSON_WORDS.has(w));
  if (isPerson && !terms.some(t => PERSON_WORDS.has(t))) return null;
  return terms.filter(t => haystack.has(t));
}

/**
 * The candidates worth downloading, best first: on the closed licence with a version, https addresses, not mature, at least 800x400 when Openverse says how big,
 * at least two query terms (one for a one-term query) in its title or tags, and not a photo of a person unless the query names people. Most matched terms first,
 * then Openverse's own order. Two more rules (t/2364): the content screen (crude words, all-capitals titles) drops a result outright, and at least one matched
 * term must be in the image's TITLE, not only its tags (a tag match alone ranked 'A Bitcoin You Can Flip' for "digital protection"). `rejects` counts both drops.
 */
export interface RankRejects { screened: number; irrelevant: number }
export function rankCandidates(terms: readonly string[], results: readonly OpenverseResult[], rejects?: RankRejects): Candidate[] {
  if (terms.length === 0) return [];
  const need = terms.length === 1 ? 1 : 2;
  const out: (Candidate & { order: number })[] = [];
  results.forEach((result, order) => {
    if (screenedOut(result)) { if (rejects) rejects.screened++; return; }
    const ok = usable(result);
    const matched = ok ? matchedTerms(terms, result) : null;
    if (!ok) return;
    const inTitle = matched !== null && wordsOf(result.title ?? '').some(w => matched.includes(w));
    if (matched && matched.length >= need && inTitle) out.push({ result, matched, ...ok, order });
    else if (rejects) rejects.irrelevant++;
  });
  return out.sort((a, b) => b.matched.length - a.matched.length || a.order - b.order).map(({ order: _o, ...c }) => c);
}

type Size = { width: number; height: number };
const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const tag4 = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

function pngSize(b: Uint8Array): Size | null {
  if (b.length < 24 || tag4(b, 12) !== 'IHDR') return null;
  const u32 = (i: number) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
  return { width: u32(16), height: u32(20) };
}

function webpSize(b: Uint8Array): Size | null {
  if (b.length < 30) return null;
  const chunk = tag4(b, 12);
  if (chunk === 'VP8 ') return b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff } : null;
  if (chunk === 'VP8X') return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  if (chunk !== 'VP8L' || b[20] !== 0x2f) return null;
  const bits = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

/** Start-of-frame markers carry the size: C0 to CF except the table markers C4, C8 and CC. */
const isStartOfFrame = (m: number): boolean => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
/** Markers with no length field (start of image, restarts, TEM). */
const isStandalone = (m: number): boolean => m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7);

function jpegSize(b: Uint8Array): Size | null {
  let i = 2;
  while (i + 9 < b.length && b[i] === 0xff) {
    const marker = b[i + 1];
    if (isStartOfFrame(marker)) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
    i += marker === 0xff ? 1 : isStandalone(marker) ? 2 : 2 + u16be(b, i + 2);
  }
  return null;
}

/** The width and height written in the image's HEADER bytes (no decoding), or null when the header is not readable. */
export function imageSizeFromHeader(b: Uint8Array, type: LeadImageContentType): Size | null {
  return type === 'image/png' ? pngSize(b) : type === 'image/webp' ? webpSize(b) : jpegSize(b);
}

/** The content type named by the signature of the bytes, or null (SVG, GIF, HTML and everything else). */
export function contentTypeFromSignature(bytes: Uint8Array): LeadImageContentType | null {
  for (const t of ['image/jpeg', 'image/png', 'image/webp'] as const) if (bytesMatchContentType(bytes, t)) return t;
  return null;
}

/** The type and header size of image bytes that fit the caps (signature JPEG/PNG/WebP, 1..2 MB, header size 1..2400), or the reason they do not. Nothing is decoded. */
export function checkImageBytes(bytes: Uint8Array): { ok: true; contentType: LeadImageContentType; size: Size } | { ok: false; code: 'lead_image_size' | 'lead_image_type'; problem: string } {
  const contentType = contentTypeFromSignature(bytes);
  if (!contentType) return { ok: false, code: 'lead_image_type', problem: 'the bytes are not a JPEG, PNG or WebP image' };
  if (bytes.length === 0 || bytes.length > LEAD_IMAGE_MAX_BYTES) return { ok: false, code: 'lead_image_size', problem: `the image is ${bytes.length} bytes, outside 1..${LEAD_IMAGE_MAX_BYTES}` };
  const size = imageSizeFromHeader(bytes, contentType);
  if (!size || size.width < 1 || size.height < 1) return { ok: false, code: 'lead_image_size', problem: 'the image header does not give a size' };
  if (size.width > LEAD_IMAGE_MAX_PIXELS || size.height > LEAD_IMAGE_MAX_PIXELS) return { ok: false, code: 'lead_image_size', problem: `the image is ${size.width}x${size.height}, over ${LEAD_IMAGE_MAX_PIXELS} pixels` };
  return { ok: true, contentType, size };
}

/**
 * The one write-side check every store applies before it writes a lead image (t/2296 item 3; the desktop writer and the hosted store both call it, so the
 * caps live here and nowhere else): the key is `debate-<id>.lead.(jpg|png|webp)`, the bytes pass `checkImageBytes`, and the signature's type is the one the key's
 * extension names. Returns the content type and header size. Throws an ActionableError (`lead_image_key` | `lead_image_type` | `lead_image_size`); a writer
 * that must not throw (the pick) lets pickAndStoreLeadImage turn it into an attempt outcome.
 */
export function assertStorableLeadImage(blobKey: string, bytes: Uint8Array): { contentType: LeadImageContentType; width: number; height: number } {
  const fail = (code: 'lead_image_key' | 'lead_image_size' | 'lead_image_type', problem: string): never => {
    throw new ActionableError({
      goal: 'Store the lead image of a debate', problem, location: 'lib/debate/leadImagePick.ts assertStorableLeadImage',
      nextSteps: ['Store only a JPEG, PNG or WebP of at most 2 MB and 2400 pixels, under the key debate-<id>.lead.<jpg|png|webp>.'], code,
    });
  };
  const m = typeof blobKey === 'string' ? LEAD_IMAGE_BLOB_KEY.exec(blobKey) : null;
  if (!m) return fail('lead_image_key', `the key "${String(blobKey).slice(0, 80)}" is not debate-<id>.lead.(jpg|png|webp)`);
  const checked = checkImageBytes(bytes);
  if (!checked.ok) return fail(checked.code, checked.problem);
  if (leadImageExtension(checked.contentType) !== m[1]) return fail('lead_image_type', `the bytes are ${checked.contentType} but the key says .${m[1]}`);
  return { contentType: checked.contentType, width: checked.size.width, height: checked.size.height };
}

/** The guarded fetch (lib/url-fetch's `fetchUrlForPromptBinary`, or a test fake). `maxBytes` is enforced by it while streaming. */
/**
 * What the pick asks of its fetch, EVERY time (TL review of #7492, blocking 4; Security on lib/url-fetch #7509): https on the first URL and on every redirect hop, port 443 only,
 * and a small redirect budget (none for the Openverse search). The adapter must pass all of it to `fetchUrlForPromptBinary`; the options are not defaults there.
 */
export interface LeadImageFetchOptions { maxBytes: number; timeoutMs: number; httpsOnly: true; allowedPorts: readonly [443]; maxRedirects: number }
export const IMAGE_MAX_REDIRECTS = 3;
export const SEARCH_MAX_REDIRECTS = 0;

export type LeadImageFetch = (url: string, opts: LeadImageFetchOptions) => Promise<{ ok: true; bytes: Uint8Array; finalUrl: string } | { ok: false; reason: string; status?: number }>;

export interface LeadImageStoreWrite {
  /** Stores the copy under `blobKey` next to the debate (desktop file, hosted blob). Throws on its own refusals. */
  write(blobKey: string, bytes: Uint8Array, meta: { contentType: LeadImageContentType; width: number; height: number }): Promise<void>;
}

export interface PickDeps {
  fetch: LeadImageFetch;
  store: LeadImageStoreWrite;
  now?: () => Date;
  /** Called once per problem that ends an attempt (a WARN, never a throw). */
  warn?: (problem: string) => void;
  /** Called after each search with how many results the content screen and the relevance rule dropped (counts only, for a measurement). */
  onRejected?: (rejects: RankRejects) => void;
}

export interface PickResult { lead_image?: LeadImage; attempt: LeadImageAttempt }

/**
 * Why a fetch failed, for the warn and the log (t/2412): the reason, the HTTP status when the fetch gave one, and the HOST asked.
 * The host only, never the path or query (they carry the candidate's URL and the search terms).
 */
export function describeFetchFailure(got: { reason: string; status?: number }, url: string): string {
  let host = 'unknown host';
  try { host = new URL(url).hostname; } catch { /* a malformed URL is named as unknown; the reason still says why */ }
  const status = typeof got.status === 'number' && Number.isInteger(got.status) ? ` HTTP ${got.status},` : '';
  return `${got.reason},${status} ${host}`;
}

type Downloaded ={ ok: true; bytes: Uint8Array; contentType: LeadImageContentType; size: { width: number; height: number } } | { ok: false; problem: string };

/** Downloads one candidate through the guarded fetch and checks it: signature type, byte cap, header size within the caps. Nothing is decoded. */
async function download(deps: PickDeps, c: Candidate): Promise<Downloaded> {
  const got = await deps.fetch(c.result.url, { maxBytes: LEAD_IMAGE_MAX_BYTES, timeoutMs: 10000, httpsOnly: true, allowedPorts: [443], maxRedirects: IMAGE_MAX_REDIRECTS });
  if (!got.ok) return { ok: false, problem: `the image download failed (${describeFetchFailure(got, c.result.url)})` };
  const checked = checkImageBytes(got.bytes);
  if (!checked.ok) return { ok: false, problem: checked.problem };
  const { contentType, size } = checked;
  if (size.width < MIN_WIDTH || size.height < MIN_HEIGHT) return { ok: false, problem: `the image is ${size.width}x${size.height}, under ${MIN_WIDTH}x${MIN_HEIGHT}` };
  return { ok: true, bytes: got.bytes, contentType, size };
}

/** The stored record of a downloaded candidate: plain-text fields within their caps, the licence URL rebuilt from the structured licence. */
function recordOf(c: Candidate, d: Extract<Downloaded, { ok: true }>, input: { debateId: string; title: string }, query: string, storedAt: string): LeadImage | null {
  const licenseUrl = licenseUrlOf(c.license, c.licenseVersion);
  if (!licenseUrl) return null;
  const r = c.result;
  const creator = r.creator ? plain(r.creator, 200) : '';
  const title = r.title ? plain(r.title, 300) : '';
  const alt = plain(r.title ?? input.title, 200) || plain(input.title, 200) || 'Lead image';
  return {
    source: 'openverse', openverse_id: plain(r.id, 100),
    ...(title ? { title } : {}), ...(creator ? { creator } : {}), ...(creator && r.creatorUrl && HTTPS.test(r.creatorUrl) ? { creator_url: r.creatorUrl } : {}),
    license: c.license, ...(c.licenseVersion ? { license_version: c.licenseVersion } : {}), license_url: licenseUrl, landing_url: r.landingUrl,
    query, matched_terms: c.matched, alt, content_type: d.contentType, bytes: d.bytes.length, width: d.size.width, height: d.size.height,
    sha256: sha256Hex(d.bytes), blob_key: leadImageBlobKey(input.debateId, d.contentType), stored_at: storedAt,
  };
}

/** The ranked candidates of one search, or the attempt outcome that ends the pick. The search must END on the pinned host after redirects. */
async function search(deps: PickDeps, terms: string[]): Promise<{ candidates: Candidate[] } | { problem: string } | { none: true }> {
  const searched = await deps.fetch(openverseSearchUrl(terms), { maxBytes: SEARCH_MAX_BYTES, timeoutMs: 5000, httpsOnly: true, allowedPorts: [443], maxRedirects: SEARCH_MAX_REDIRECTS });
  if (!searched.ok) return { problem: `the search failed (${describeFetchFailure(searched, 'https://api.openverse.org/')})` };
  const host = new URL(searched.finalUrl).hostname;
  if (host !== OPENVERSE_HOST) return { problem: `the search ended on ${host}, not ${OPENVERSE_HOST}` };
  const rejects: RankRejects = { screened: 0, irrelevant: 0 };
  const candidates = rankCandidates(terms, parseOpenverseResponse(new TextDecoder().decode(searched.bytes)), rejects);
  deps.onRejected?.(rejects);
  return candidates.length === 0 ? { none: true } : { candidates };
}

export type LeadImageQueryStep = 'all-terms' | 'two-terms' | 'node-labels' | 'phrase';
export interface LeadImageQuery { step: LeadImageQueryStep; terms: string[] }
const MAX_NODE_LABEL_STEPS = 2;
/** Hard cap on Openverse searches for one debate (TL t/2364): the cascade is cut here, later steps (node labels first) are dropped. */
export const MAX_SEARCHES_PER_PICK = 5;

/** Rarest first, stipulated: the longer a word, the more specific (stop words are already gone); ties keep title order. */
function bySpecificity(terms: readonly string[]): string[] {
  return terms.map((t, i) => ({ t, i })).sort((x, y) => y.t.length - x.t.length || x.i - y.i).map(x => x.t);
}

/**
 * The queries to try, in order (t/2364): all the title terms (the original query); the 2 most specific; then the
 * top taxonomy-node labels, each as its 2 most specific words. A query that repeats an earlier one is dropped. No model call; ranking is unchanged.
 * There is NO single-term step: measured on the 30 published titles (t/2364) it picked 25 of 26 images and about 7 of 10 were unrelated ('Legally Blonde The Musical'
 * for a liability debate); no picture beats a wrong one. Abstract titles are for the phrase query (D-188).
 */
export function leadImageQueryCascade(title: string, nodeLabels: readonly string[] = [], phrases: readonly string[] = []): LeadImageQuery[] {
  // D-188: with phrases the title is not searched again (the caller already had no match from it): each phrase is one query, all its words, no single-term fallback.
  if (phrases.length > 0) return phrases.flatMap(ph => { const ts = leadImageQueryTerms(ph); return ts.length >= 2 ? [{ step: 'phrase' as const, terms: ts }] : []; }).slice(0, MAX_SEARCHES_PER_PICK);
  const terms = leadImageQueryTerms(title);
  const out: LeadImageQuery[] = [];
  const seen = new Set<string>();
  const add = (step: LeadImageQueryStep, ts: string[]): void => {
    const key = [...ts].sort().join(' ');
    if (ts.length === 0 || seen.has(key)) return;
    seen.add(key);
    out.push({ step, terms: ts });
  };
  if (terms.length === 0) return out;
  const ranked = bySpecificity(terms);
  add('all-terms', terms);
  add('two-terms', ranked.slice(0, 2));
  for (const label of nodeLabels.slice(0, MAX_NODE_LABEL_STEPS)) add('node-labels', bySpecificity(leadImageQueryTerms(label)).slice(0, 2));
  return out.slice(0, MAX_SEARCHES_PER_PICK);
}

/** The result adds `step`: which query won (a code, never stored in the debate; the caller logs it). */
export interface PickOutcome extends PickResult { step?: LeadImageQueryStep; /** Openverse searches this pick made (a failed one counts). */ searches: number }

/**
 * Pick, download and store the lead image of the debate `debateId` titled `title`. Idempotence is the caller's: do not call this for a debate that already has a
 * `lead_image` or a `lead_image_attempt`. Never throws: every failure is an attempt outcome and one `warn`.
 * `phrases` (optional, D-188): model-written photographable phrases; when given, ONLY they are searched (each phrase one query of 2+ words).
 * `nodeLabels` (optional): labels of the debate's top taxonomy nodes, the last resort when no title query finds a candidate.
 */
export async function pickAndStoreLeadImage(deps: PickDeps, input: { debateId: string; title: string; nodeLabels?: readonly string[]; phrases?: readonly string[]; maxSearches?: number }): Promise<PickOutcome> {
  const now = deps.now ?? (() => new Date());
  const at = () => now().toISOString();
  const cascade = leadImageQueryCascade(input.title, input.nodeLabels, input.phrases).slice(0, Math.max(0, input.maxSearches ?? MAX_SEARCHES_PER_PICK));
  let query = (cascade[0]?.terms ?? []).join(' ');
  let searches = 0;
  const fail = (problem: string): PickOutcome => { deps.warn?.(`Lead image: ${problem}`); return { attempt: { at: at(), outcome: 'fetch-failed', query }, searches }; };
  if (cascade.length === 0) return { attempt: { at: at(), outcome: 'no-match' }, searches };
  try {
    let won: { candidates: Candidate[]; step: LeadImageQueryStep } | null = null;
    for (const q of cascade) {
      query = q.terms.join(' ');
      searches++;
      const found = await search(deps, q.terms);
      if ('problem' in found) return fail(found.problem);
      if ('candidates' in found) { won = { candidates: found.candidates, step: q.step }; break; }
    }
    if (!won) return { attempt: { at: at(), outcome: 'no-match', query: cascade[0].terms.join(' ') }, searches };
    const found = won;
    let lastProblem = 'no candidate could be downloaded';
    for (const c of found.candidates.slice(0, MAX_DOWNLOAD_TRIES)) {
      const d = await download(deps, c);
      if (!d.ok) { lastProblem = d.problem; continue; }
      const lead_image = recordOf(c, d, input, query, at());
      if (!lead_image) { lastProblem = 'the licence could not be rebuilt'; continue; }
      await deps.store.write(lead_image.blob_key, d.bytes, { contentType: d.contentType, width: d.size.width, height: d.size.height });
      return { lead_image, attempt: { at: at(), outcome: 'stored', query }, step: found.step, searches };
    }
    return fail(lastProblem);
  } catch (err) {
    return fail(`the step failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The fields of a stored debate the trigger reads. The caller loads the debate by id from storage and passes THAT: nothing a client sent. */
export interface PickableDebate {
  id: string;
  title?: string;
  topic?: { title?: string; final?: string };
  transcript?: readonly { metadata?: { synthesis?: unknown } | null }[];
  lead_image?: unknown;
  lead_image_attempt?: unknown;
}

/**
 * The trigger rule for `pickAndStoreLeadImage` (TL t/2243#14): a debate gets ONE pick, only once it has a synthesis, and only when it has neither a `lead_image` nor a
 * `lead_image_attempt`. The title is the STORED debate's own (the drafted title, else the topic's, else the debate title); a caller passes a debate id and nothing else.
 * One exception (t/2365, TL p/32#820): an attempt whose outcome is `fetch-failed` and is at least FETCH_FAILED_RETRY_AFTER_MS old is due again (a quota or network
 * failure says nothing about the debate); `no-match`, `stored` and `disabled` never are, and neither is a debate that already has a `lead_image`.
 * Returns the input for the pick, or null when none is due.
 */
export const FETCH_FAILED_RETRY_AFTER_MS = 24 * 60 * 60 * 1000;

function attemptIsStaleFetchFailure(attempt: unknown, now: Date): boolean {
  const a = attempt as { outcome?: unknown; at?: unknown } | null;
  if (!a || a.outcome !== 'fetch-failed' || typeof a.at !== 'string') return false;
  const at = Date.parse(a.at);
  return Number.isFinite(at) && now.getTime() - at >= FETCH_FAILED_RETRY_AFTER_MS;
}

export function leadImagePickInput(debate: PickableDebate, now: Date = new Date()): { debateId: string; title: string } | null {
  if (debate.lead_image !== undefined) return null;
  if (debate.lead_image_attempt !== undefined && !attemptIsStaleFetchFailure(debate.lead_image_attempt, now)) return null;
  const hasSynthesis = (debate.transcript ?? []).some(e => typeof e?.metadata?.synthesis === 'object' && e.metadata.synthesis !== null);
  if (!hasSynthesis) return null;
  const title = [debate.topic?.title, debate.title, debate.topic?.final].find((t): t is string => typeof t === 'string' && t.trim() !== '');
  return title ? { debateId: debate.id, title: title.trim().slice(0, 300) } : null;
}
