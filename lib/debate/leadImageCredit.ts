// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The stored lead image of a debate and its credit line (t/2243, PI D-172; shape approved by the TL, p/32#710, t/2243#3 to #8).
 *
 * PURE and browser-safe: no imports, no I/O, no node modules, so the three views, the routes and the bridge import it. The Node half (the bytes read with its
 * sha256 and signature checks) is `leadImage.ts`.
 *
 * Rules the types carry: a URL field is always https and always plain text (a view renders it as text or as a link, never as an image source: the image bytes
 * come from OUR origin through `blob_key`, so nothing is hotlinked); the licence is on a closed list (commercial use, no NC, no ND); `lead_image` absent means
 * "render nothing"; `lead_image_attempt` is for review and is not read by views.
 */

/** Licences the picker accepts: commercial use and no ND (we crop). The closed list is also what `validateLeadImage` accepts. */
export const LEAD_IMAGE_LICENSES = ['cc0', 'pdm', 'by', 'by-sa'] as const;
export type LeadImageLicense = typeof LEAD_IMAGE_LICENSES[number];

export const LEAD_IMAGE_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type LeadImageContentType = typeof LEAD_IMAGE_CONTENT_TYPES[number];

/** Caps on what is stored (TL, p/32#710): the original within 2 MB and 2400 px on either side; the view crops. */
export const LEAD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const LEAD_IMAGE_MAX_PIXELS = 2400;

/** A blob key is `debate-<debate id>.lead.<ext>`: never a path from user input. */
export const LEAD_IMAGE_BLOB_KEY = /^debate-[A-Za-z0-9_-]+\.lead\.(jpg|png|webp)$/;
export const LEAD_IMAGE_DEBATE_ID = /^[A-Za-z0-9_-]+$/;

export interface LeadImage {
  source: 'openverse';
  openverse_id: string;
  /** The image's own title, plain text. */
  title?: string;
  /** Plain text; absent = unknown (the credit says so). */
  creator?: string;
  /** https only. */
  creator_url?: string;
  license: LeadImageLicense;
  /** '2.0', '4.0'; absent for cc0 and pdm. */
  license_version?: string;
  /** https, from Openverse. */
  license_url: string;
  /** https: the page the image lives on. */
  landing_url: string;
  /** The query that found it (for review). */
  query: string;
  /** The query terms found in its title or tags: the relevance evidence. */
  matched_terms: string[];
  /** 1 to 200 characters, plain text: the image title, else the debate title. */
  alt: string;
  content_type: LeadImageContentType;
  /** Length of the stored copy. */
  bytes: number;
  width: number;
  height: number;
  /** Lower-case hex SHA-256 of the stored copy. */
  sha256: string;
  /** Desktop: the file name beside the debate. Hosted: the blob name. NEVER a remote URL. */
  blob_key: string;
  /** ISO 8601 UTC. */
  stored_at: string;
}

/** Why a debate has no `lead_image`, so "no image" is explainable and the debate is not searched twice. */
export interface LeadImageAttempt {
  at: string;
  outcome: 'stored' | 'no-match' | 'fetch-failed' | 'disabled';
  query?: string;
}

/** The file extension of a content type, as it appears in a blob key. */
export function leadImageExtension(contentType: LeadImageContentType): 'jpg' | 'png' | 'webp' {
  return contentType === 'image/jpeg' ? 'jpg' : contentType === 'image/png' ? 'png' : 'webp';
}

/** The blob key of a debate's lead image. */
export function leadImageBlobKey(debateId: string, contentType: LeadImageContentType): string {
  return `debate-${debateId}.lead.${leadImageExtension(contentType)}`;
}

const HTTPS = /^https:\/\/[^\s<>"']+$/;
const SHA256 = /^[0-9a-f]{64}$/;
const isHttps = (v: unknown): v is string => typeof v === 'string' && v.length <= 2048 && HTTPS.test(v);
const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** The canonical licence deed address, rebuilt from the structured licence (never copied from the reply). Null when the licence needs a version it has not got. */
export function licenseUrlOf(license: LeadImageLicense, version: string | undefined): string | null {
  if (license === 'cc0') return 'https://creativecommons.org/publicdomain/zero/1.0/';
  if (license === 'pdm') return 'https://creativecommons.org/publicdomain/mark/1.0/';
  return version && /^\d\.\d$/.test(version) ? `https://creativecommons.org/licenses/${license}/${version}/` : null;
}

type Rec = Record<string, unknown>;
const absentOr = (pred: (v: unknown) => boolean) => (v: unknown): boolean => v === undefined || pred(v);
const oneOf = (list: readonly unknown[]) => (v: unknown): boolean => list.includes(v);
const nonBlank = (v: unknown, max: number): boolean => isText(v, max) && v.trim() !== '';

/** One check per field: [field, what is wrong when it fails, predicate over the field's value]. Table-driven so each rule reads on its own line. */
const FIELD_CHECKS: readonly (readonly [string, string, (v: unknown) => boolean])[] = [
  ['source', 'is not "openverse"', (v) => v === 'openverse'],
  ['openverse_id', 'is not 1 to 100 plain characters', (v) => nonBlank(v, 100)],
  ['title', 'is not plain text of at most 300 characters', absentOr((v) => isText(v, 300))],
  ['creator', 'is not plain text of at most 200 characters', absentOr((v) => isText(v, 200))],
  ['creator_url', 'is not an https address', absentOr(isHttps)],
  ['license', `is not one of ${LEAD_IMAGE_LICENSES.join(', ')}`, oneOf(LEAD_IMAGE_LICENSES)],
  ['license_version', 'is not like "4.0"', absentOr((v) => typeof v === 'string' && /^\d\.\d$/.test(v))],
  ['license_url', 'is not an https address', isHttps],
  ['landing_url', 'is not an https address', isHttps],
  ['query', 'is not plain text of at most 200 characters', (v) => isText(v, 200)],
  ['matched_terms', 'is not at most 10 short plain strings', (v) => Array.isArray(v) && v.length <= 10 && v.every((t) => isText(t, 60))],
  ['alt', 'is not 1 to 200 plain characters', (v) => nonBlank(v, 200)],
  ['content_type', `is not one of ${LEAD_IMAGE_CONTENT_TYPES.join(', ')}`, oneOf(LEAD_IMAGE_CONTENT_TYPES)],
  ['bytes', `is not an integer from 1 to ${LEAD_IMAGE_MAX_BYTES}`, (v) => isInt(v, 1, LEAD_IMAGE_MAX_BYTES)],
  ['width', `is not an integer from 1 to ${LEAD_IMAGE_MAX_PIXELS}`, (v) => isInt(v, 1, LEAD_IMAGE_MAX_PIXELS)],
  ['height', `is not an integer from 1 to ${LEAD_IMAGE_MAX_PIXELS}`, (v) => isInt(v, 1, LEAD_IMAGE_MAX_PIXELS)],
  ['sha256', 'is not 64 lower-case hex characters', (v) => typeof v === 'string' && SHA256.test(v)],
  ['blob_key', 'does not match the blob key pattern', (v) => typeof v === 'string' && LEAD_IMAGE_BLOB_KEY.test(v)],
  ['stored_at', 'is not a date', (v) => typeof v === 'string' && !Number.isNaN(Date.parse(v))],
];

/**
 * The checked `lead_image` of a stored session, or the first problem found. Everything read from storage goes through this before a route, a bridge or a view uses
 * it: the closed licence list, https-only URLs, plain-text fields without control characters, integer sizes within the caps, a hex sha256, and a blob key that is
 * the pattern AND this debate's own (`debate-<debateId>.lead.<ext of content_type>`), so a stored value cannot name another debate's file.
 */
export function validateLeadImage(raw: unknown, debateId: string): { ok: true; value: LeadImage } | { ok: false; problem: string } {
  const bad = (problem: string) => ({ ok: false as const, problem });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return bad('lead_image is not an object');
  if (!LEAD_IMAGE_DEBATE_ID.test(debateId)) return bad('the debate id is not a plain id');
  const r = raw as Rec;
  for (const [field, problem, ok] of FIELD_CHECKS) if (!ok(r[field])) return bad(`${field} ${problem}`);
  // t/2285 (Quality p/132#374): the stored deed address is the canonical one for its licence, so a stored value cannot send a reader to another page.
  if (r.license_url !== licenseUrlOf(r.license as LeadImageLicense, r.license_version as string | undefined)) return bad('license_url is not the canonical deed address for its licence');
  if (r.blob_key !== leadImageBlobKey(debateId, r.content_type as LeadImageContentType)) return bad("blob_key is not this debate's own key for its content_type");
  return { ok: true, value: r as unknown as LeadImage };
}

/** What a public share, a community projection or any read by someone other than the owner may carry: the image's facts and credit, never where it is stored. */
export type PublicLeadImage = Omit<LeadImage, 'blob_key'>;

export function publicLeadImage(li: LeadImage): PublicLeadImage {
  const { blob_key: _blobKey, ...rest } = li;
  return rest;
}

const LICENSE_NAME: Record<LeadImageLicense, string> = { cc0: 'CC0', pdm: 'Public Domain Mark', by: 'CC BY', 'by-sa': 'CC BY-SA' };

/** The licence as people write it: 'CC BY-SA 4.0', 'CC0 1.0', 'Public Domain Mark 1.0'. */
export function leadImageLicenseName(li: Pick<LeadImage, 'license' | 'license_version'>): string {
  const version = li.license_version ?? (li.license === 'cc0' || li.license === 'pdm' ? '1.0' : undefined);
  return version ? `${LICENSE_NAME[li.license]} ${version}` : LICENSE_NAME[li.license];
}

export interface LeadImageCredit {
  /** The whole credit as plain text. */
  text: string;
  /** Parts of `text` that are links: render each `label` inside `text` as an anchor to `url` (`rel="noopener noreferrer"`). All https. */
  links: { label: string; url: string }[];
}

/**
 * The one credit line every view shows (Report, Brief, Transcript), so attribution is built in one place: title, creator, licence (linked to its deed), the
 * source page (linked), and that the image is cropped (a crop is an adaptation under CC BY-SA). Plain text plus links; the views render it as text and anchors,
 * never as HTML.
 */
export function leadImageCredit(li: LeadImage): LeadImageCredit {
  const links: { label: string; url: string }[] = [];
  const licence = leadImageLicenseName(li);
  const title = li.title && li.title.trim() !== '' ? li.title.trim() : 'Untitled image';
  const creator = li.creator && li.creator.trim() !== '' ? li.creator.trim() : 'an unknown creator';
  const titlePart = `“${title}”`;
  links.push({ label: titlePart, url: li.landing_url });
  if (li.creator_url && creator !== 'an unknown creator') links.push({ label: creator, url: li.creator_url });
  links.push({ label: licence, url: li.license_url });
  const verb = li.license === 'cc0' || li.license === 'pdm' ? 'is marked' : 'is licensed under';
  const text = `${titlePart} by ${creator} ${verb} ${licence}. Source: Openverse. Cropped for display.`;
  return { text, links };
}
