// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1679 (docs/ux/debate-dispute-row-layout.md §4): the reason of a dispute's verdict is shown in a popover opened from the winning position's pill, whose
// heading supplies the subject ("Why the Safetyist's argument was stronger"). The view builder (lib/debate/synthesisView.ts, Debate Engine) keeps ONE string,
// `Why: the Safetyist's argument had fewer logical gaps.` (the brief export prints it verbatim), so the body is that string without its subject and prefix.
// A phrase-only field on DisputeCardView would remove this string surgery; until Debate Engine adds one, this is the single place that does it.

const WITH_SUBJECT = /^Why: the .+?'s argument (.+)$/;

/** `Its argument had fewer logical gaps.` from `Why: the Safetyist's argument had fewer logical gaps.`; any other `Why: …` loses just the prefix. */
export function reasonBody(why: string): string {
  const m = WITH_SUBJECT.exec(why);
  if (m) return `Its argument ${m[1]}`;
  return why.replace(/^Why:\s*/, '');
}

/** `Why the Safetyist's argument was stronger`. */
export function reasonHeading(campLabel: string): string {
  return `Why the ${campLabel}'s argument was stronger`;
}

/** t/1806 (Design docs/ux/debate-dispute-card-round2.md §2): the line under the winning badge, `Stronger: its argument had fewer logical gaps.` The subject is the badge above, so it is not
 *  repeated; an unlisted criterion reads `Stronger: {code}.`. */
export function strongerLine(why: string): string {
  const body = reasonBody(why).trim();
  const lowered = /^Its argument /.test(body) ? `its${body.slice(3)}` : body;
  return `Stronger: ${/[.!?]$/.test(lowered) ? lowered : `${lowered}.`}`;
}
