// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2762: the DOLCE rewrite prompt the DOLCE-fix button sends. The pov is the topic's business: the caller
// resolves it — the record's suggested_pov, else the camp whose role is 'skeptic', else none — and passes it
// here. With a pov the text is the AI topic's text, unchanged; with none there is no POV line and the genus
// line names no discourse. Everything below the header is the same for every topic.
export interface DolceRewriteInput {
  /** The description being rewritten. */
  desc: string;
  /** The node's suggested label (may be empty). */
  label: string;
  /** The node's category, plural (e.g. 'Beliefs'); the prompt singularises it. */
  category: string;
  /** True when the concept is cross-cutting (suggested_pov === 'situations'). */
  isSituation: boolean;
  /** The camp the rewrite is written from: the topic's camp key, or undefined when the topic declares none. */
  pov?: string;
}

export function buildDolceRewritePrompt(input: DolceRewriteInput): string {
  const { desc, label, category, isSituation, pov } = input;
  const genus = isSituation
    ? 'Line 1: "A situation that [ONE distinguishing concept]."'
    : pov !== undefined
      ? `Line 1: "A ${category.replace(/s$/, '')} within ${pov} discourse that [ONE distinguishing concept]."`
      : `Line 1: "A ${category.replace(/s$/, '')} that [ONE distinguishing concept]."`;
  const povLine = pov !== undefined ? `POV: ${pov}\n` : '';
  return `Rewrite this taxonomy node description into DOLCE genus-differentia format.

CURRENT DESCRIPTION:
"${desc}"

LABEL: "${label}"
CATEGORY: ${category}
${povLine}
REQUIRED FORMAT — exactly 3 parts:
${genus}
Line 2: "Encompasses: [3-5 concrete sub-themes as comma-separated list]."
Line 3: "Excludes: [2-3 neighboring concepts this node is NOT about]."

RULES:
- The differentia states WHAT the position IS, not WHY it is correct
- No causal connectors: do NOT use "rendering", "thereby", "thus", "therefore"
- Encompasses items should be at the same abstraction level
- Excludes items should be named neutrally without editorial

Return ONLY the rewritten description text (no JSON, no markdown, no explanation).`;
}