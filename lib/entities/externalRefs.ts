// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * `external_refs` on an entity (t/1692): [{ label, url }], the links to more information. One validator for every
 * writer (the card's editor, the create path, Import-Entity's proposals) and one picker for the card (t/1693).
 *
 * A url must parse and be http: or https: only: the card renders it as a clickable link, so javascript:, data:,
 * file: and the rest are refused, as are credentials in the url (user:pass@host). Pure: no I/O, never throws.
 */

export interface ExternalRef { label: string; url: string }

export const EXTERNAL_REFS_MAX = 5;
export const EXTERNAL_REF_LABEL_MAX = 120;
export const EXTERNAL_REF_URL_MAX = 2048;

export type ExternalRefIssueCode =
  | 'not_array' | 'too_many' | 'not_object'
  | 'label_missing' | 'label_too_long'
  | 'url_missing' | 'url_invalid' | 'url_scheme' | 'url_too_long' | 'url_credentials' | 'duplicate_url';

/** `index` is the position in the list; -1 for an issue of the list itself (`not_array`, `too_many`). */
export interface ExternalRefIssue { index: number; code: ExternalRefIssueCode; message: string }

const issue = (index: number, code: ExternalRefIssueCode, message: string): ExternalRefIssue => ({ index, code, message });
const where = (index: number): string => `Link ${index + 1}`;

/** The parsed url of an http(s) string, or the issue that refuses it. */
function parseUrl(index: number, raw: unknown): { href: string } | ExternalRefIssue {
  if (typeof raw !== 'string' || raw.trim() === '') return issue(index, 'url_missing', `${where(index)} needs a web address.`);
  const text = raw.trim();
  if (text.length > EXTERNAL_REF_URL_MAX) return issue(index, 'url_too_long', `${where(index)}: the web address is longer than ${EXTERNAL_REF_URL_MAX} characters.`);
  let u: URL;
  try { u = new URL(text); } catch { return issue(index, 'url_invalid', `${where(index)}: "${text.slice(0, 60)}" is not a web address.`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return issue(index, 'url_scheme', `${where(index)}: only http and https addresses are allowed (not ${u.protocol.replace(/:$/, '')}).`);
  // The card renders the text as an href. On an https page "https:example.org/x" or "https:/example.org/x" resolves
  // RELATIVE to the page (a special scheme equal to the page's, without "//"), although new URL() calls it absolute.
  // So the text must carry "://" right after the scheme, and the stored string is returned as it is (t/1693, Quality).
  if (!/^https?:\/\//i.test(text)) return issue(index, 'url_invalid', `${where(index)}: the web address must start with http:// or https://.`);
  if (u.username !== '' || u.password !== '') return issue(index, 'url_credentials', `${where(index)}: the web address must not contain a user name or password.`);
  return { href: u.href };
}

/** The issue that refuses one ref, or the trimmed ref and its normalised href when it is acceptable on its own. */
function checkOne(index: number, ref: unknown): { ref: ExternalRef; href: string } | ExternalRefIssue {
  if (typeof ref !== 'object' || ref === null || Array.isArray(ref)) return issue(index, 'not_object', `${where(index)} must have a label and a web address.`);
  const { label, url } = ref as { label?: unknown; url?: unknown };
  const trimmedLabel = typeof label === 'string' ? label.trim() : '';
  if (trimmedLabel === '') return issue(index, 'label_missing', `${where(index)} needs a label.`);
  if (trimmedLabel.length > EXTERNAL_REF_LABEL_MAX) return issue(index, 'label_too_long', `${where(index)}: the label is longer than ${EXTERNAL_REF_LABEL_MAX} characters.`);
  const parsed = parseUrl(index, url);
  if ('code' in parsed) return parsed;
  return { ref: { label: trimmedLabel, url: (url as string).trim() }, href: parsed.href };
}

/**
 * Every problem with a list of refs; [] when it is valid. `undefined` and an empty array are valid (the field is
 * optional). Takes `unknown`, so a PUT body or a parsed JSON file can be checked as it is. A second ref with the
 * same address (compared as the parsed URL) is a `duplicate_url` issue on the later one.
 */
export function validateExternalRefs(refs: unknown): ExternalRefIssue[] {
  if (refs === undefined) return [];
  if (!Array.isArray(refs)) return [issue(-1, 'not_array', 'The links must be a list.')];
  const out: ExternalRefIssue[] = [];
  if (refs.length > EXTERNAL_REFS_MAX) out.push(issue(-1, 'too_many', `At most ${EXTERNAL_REFS_MAX} links are allowed (found ${refs.length}).`));
  const seen = new Set<string>();
  refs.forEach((r, i) => {
    const checked = checkOne(i, r);
    if ('code' in checked) { out.push(checked); return; }
    if (seen.has(checked.href)) out.push(issue(i, 'duplicate_url', `${where(i)}: this web address is already listed.`));
    seen.add(checked.href);
  });
  return out;
}

/**
 * The one link the entity card shows: the first valid ref labelled "Wikipedia" (trimmed, any case), else the first
 * valid ref, else undefined. An invalid ref is skipped, never returned and never thrown on, so a hand-edited or
 * older record cannot put an unsafe link on the card. label and url come back trimmed.
 */
export function moreInfoRef(entity: { external_refs?: unknown }): ExternalRef | undefined {
  const refs = entity?.external_refs;
  if (!Array.isArray(refs)) return undefined;
  let first: ExternalRef | undefined;
  for (let i = 0; i < refs.length; i++) {
    const checked = checkOne(i, refs[i]);
    if ('code' in checked) continue;
    if (checked.ref.label.toLowerCase() === 'wikipedia') return checked.ref;
    first ??= checked.ref;
  }
  return first;
}
