// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1861 (Design p/14#562): the optional 'More info link' of the 'Also add' entity and organization forms: one URL and its label, checked with Shared Lib's
// externalRefs validator (the one every writer uses), with Design's wording. Pure.

import { EXTERNAL_REF_LABEL_MAX, validateExternalRefs, type ExternalRef, type ExternalRefIssue } from '@lib/entities/externalRefs';

export interface MoreInfoFields { refUrl: string; refLabel: string }

export interface LinkProblem { field: 'refUrl' | 'refLabel'; message: string }

/** Design's wording for each issue the validator can raise on a single link. */
function messageFor(issue: ExternalRefIssue): LinkProblem {
  switch (issue.code) {
    case 'label_missing': return { field: 'refLabel', message: 'Add a label for this link, for example Wikipedia.' };
    case 'label_too_long': return { field: 'refLabel', message: `The label can be at most ${EXTERNAL_REF_LABEL_MAX} characters.` };
    case 'url_missing': return { field: 'refUrl', message: 'Add the web address for this label, or clear the label.' };
    case 'duplicate_url': return { field: 'refUrl', message: 'That link is already listed.' };
    case 'too_many': return { field: 'refUrl', message: 'An item can have at most 5 links.' };
    default: return { field: 'refUrl', message: 'Enter a web address that starts with http:// or https://.' };
  }
}

/** Both empty is no link and no error. Otherwise the validator decides; the first issue is shown (URL before label when both are wrong, as the field order reads). */
export function linkProblem(f: MoreInfoFields): LinkProblem | null {
  const url = f.refUrl.trim();
  const label = f.refLabel.trim();
  if (!url && !label) return null;
  const issues = validateExternalRefs([{ label, url }]);
  if (issues.length === 0) return null;
  const problems = issues.map(messageFor);
  return problems.find(p => p.field === 'refUrl') ?? problems[0];
}

/** The link to send with the registry add: the trimmed pair, or null when both fields are empty (an invalid pair never gets here: Save is refused first). */
export function linkRefs(f: MoreInfoFields): ExternalRef[] | null {
  const url = f.refUrl.trim();
  const label = f.refLabel.trim();
  return url && label ? [{ label, url }] : null;
}

/** On blur of the URL: 'Wikipedia' for a wikipedia.org host when the label is still empty (once; a typed label is never overwritten). */
export function suggestedLabel(url: string, currentLabel: string): string | null {
  if (currentLabel.trim() !== '') return null;
  const host = /^https?:\/\/(?:[^/?#@]*@)?([^/?#:]+)/i.exec(url.trim())?.[1];
  return host && /(^|\.)wikipedia\.org$/i.test(host) ? 'Wikipedia' : null;
}

/** The live count near the limit (Design: shown from 100 of 120). */
export const labelCountShown = (label: string): boolean => label.length >= EXTERNAL_REF_LABEL_MAX - 20;
export const LABEL_MAX = EXTERNAL_REF_LABEL_MAX;
