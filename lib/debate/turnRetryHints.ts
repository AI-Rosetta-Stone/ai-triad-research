// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** Repair hints for a turn that is tried again (moved out of orchestration.ts, t/3656): which ones a retry can act on, and how well they worked. */

import type { TurnValidation, HintEffectiveness, HintSpecificity, HintSource } from './types.js';

/** Patterns identifying hints the debater cannot plausibly act on with the
 *  available evidence corpus. These typically demand empirical research the
 *  debater can't manufacture — cost-benefit data, retrospective program
 *  evaluations, technical feasibility studies, false-positive rates. Keep this
 *  list conservative: false positives (filtering an actually-actionable hint)
 *  are worse than false negatives (running an extra retry). */
const UNANSWERABLE_HINT_PATTERNS: RegExp[] = [
  /lacks?\s+(?:empirical\s+)?(?:evidence|case\s+stud|data|example|demonstrat)/i,
  /no\s+(?:empirical\s+)?(?:data|evidence)\s+(?:that|on|for|supporting)/i,
  /no\s+analysis\s+of\s+whether.*(?:achieved|reached|delivered)/i,
  /(?:false[- ]positive|false[- ]negative)\s+rates?/i,
  /(?:no\s+)?cost[- ]benefit\s+(?:data|analysis|evidence)/i,
  /scale\s+economics/i,
  /technical(?:ly)?\s+(?:vague|feasibility)\b.*\bwithout\s+(?:degrading|sacrificing|breaking)/i,
  /unclear\s+how.*without\s+degrading/i,
  /precedent\s+(?:validity|effectiveness)\s+unsubstantiated/i,
  // Citation bank-miss warnings — the scrub already handled these; retrying won't help.
  /not (?:found )?in (?:the )?(?:verified|citation) (?:sources|bank)/i,
  /ArXiv ID not in citation bank/i,
  /URL not in citation bank/i,
  /likely fabricated/i,
  /(?:fabricated|unverifiable)\s+(?:citation|reference|source)/i,
  /missing citation/i,
];

export function filterActionableHints(hints: string[]): string[] {
  return hints.filter(h => {
    // Remove unanswerable hints (evidence the corpus doesn't have)
    if (UNANSWERABLE_HINT_PATTERNS.some(re => re.test(h))) return false;
    // Remove cite-targeted hints — they're actionable but by the cite stage, not draft.
    // Sending them to the draft retry wastes a retry attempt on something the draft can't fix.
    if (CITE_HINT_PATTERN.test(h)) return false;
    return true;
  });
}

/** Cite-specific hint pattern — matches hints targeting taxonomy_refs, policy_refs,
 *  relevance quality, and grounding_confidence (all addressed by the Cite stage). */
const CITE_HINT_PATTERN = /taxonomy_refs.*(?:filler|too-short|relevance)|No new taxonomy_refs|Unknown taxonomy node|Unknown policy_refs|grounding_confidence/i;

/** Classify which pipeline stage a repair hint targets.
 *  Used by orchestration retry to determine which stages can be frozen. */
export function classifyHintTarget(hint: string): 'cite' | 'draft' | 'judge' {
  if (CITE_HINT_PATTERN.test(hint)) return 'cite';
  // Judge-internal hints (score calibration, parse issues) aren't actionable by any stage
  if (/judge.*(?:parse|fail|error)|process_reward/i.test(hint)) return 'judge';
  return 'draft';
}

// ── Hint effectiveness analysis ──────────────────────────

/** Classify hint specificity based on text patterns. */
function classifySpecificity(hint: string): HintSpecificity {
  // Concrete: references a specific fragment, quotes text, names a specific fix
  if (/['"][^'"]{5,}['"]/.test(hint) || /cut off|truncat|missing|malformed|empty/.test(hint)) {
    return 'concrete';
  }
  // Structural: asks questions, identifies gaps that need judgment
  if (/\?|who\s|what\s|how\s|where\s|undefined|unspecified|lacks\s/.test(hint)) {
    return 'structural';
  }
  // Evaluative: states weakness without specific fix
  return 'evaluative';
}

/** Classify hint source based on position in the repairHints array and content. */
function classifySource(hint: string, errorIssues: string[], warningIssues: string[]): HintSource {
  if (errorIssues.includes(hint)) return 'validation_error';
  if (warningIssues.includes(hint)) return 'validation_warning';
  return 'judge_weakness';
}

/** Extract a quoted or referenced text fragment from a hint. */
function extractCitedFragment(hint: string): string | undefined {
  // Match quoted text: 'fragment' or "fragment"
  const quoted = hint.match(/['"]([^'"]{5,})['"]/);
  if (quoted) return quoted[1];
  // Match after colon: "Incomplete citation: 'evocation hazards'..."
  const afterColon = hint.match(/:\s*['"]?([A-Z][^.;]{10,})/);
  if (afterColon) return afterColon[1].trim();
  return undefined;
}

/** Extract hint category from prefix (QUALITY, DRAFT, STRUCTURAL, etc.). */
function extractCategory(hint: string): string {
  // Hints from the judge are typically prefixed by the pipeline
  if (/^\[?DRAFT\]?/i.test(hint)) return 'DRAFT';
  if (/^\[?QUALITY\]?/i.test(hint)) return 'QUALITY';
  if (/^\[?STRUCTURAL\]?/i.test(hint)) return 'STRUCTURAL';
  if (/paragraph|hedge|duplication/i.test(hint)) return 'DRAFT';
  if (/node|taxonomy|grounding/i.test(hint)) return 'STRUCTURAL';
  return 'QUALITY';
}

/**
 * Analyze the effectiveness of repair hints by comparing pre-retry and post-retry statements.
 * Called after each retry to assess whether the hints were addressed.
 */
export function analyzeHintEffectiveness(
  hints: string[],
  preStatement: string,
  postStatement: string,
  preScore: number,
  postScore: number,
  preValidation: TurnValidation,
): HintEffectiveness[] {
  const preErrors = preValidation.dimensions.schema.issues.concat(
    preValidation.dimensions.grounding.issues,
  );
  const preWarnings: string[] = []; // warnings are mixed into repairHints

  return hints.map(hint => {
    const specificity = classifySpecificity(hint);
    const source = classifySource(hint, preErrors, preWarnings);
    const category = extractCategory(hint);
    const citedFragment = extractCitedFragment(hint);

    // Check if the cited fragment still appears in the retry
    let fragmentPersists: boolean | undefined;
    if (citedFragment) {
      const fragLower = citedFragment.toLowerCase();
      fragmentPersists = postStatement.toLowerCase().includes(fragLower);
    }

    const scoreDelta = postScore - preScore;
    const resolution = settleHint(citedFragment, fragmentPersists, scoreDelta);

    return {
      hint_text: hint,
      category,
      source,
      specificity,
      resolution,
      cited_fragment: citedFragment,
      fragment_persists: fragmentPersists,
      pre_score: Math.round(preScore * 100) / 100,
      post_score: Math.round(postScore * 100) / 100,
      score_delta: Math.round(scoreDelta * 100) / 100,
    };
  });
}

// Determine resolution
function settleHint(citedFragment: string | undefined, fragmentPersists: boolean | undefined, scoreDelta: number): HintEffectiveness['resolution'] {
  if (citedFragment && fragmentPersists === false) {
    // The specific problem text was removed — likely fixed
    return scoreDelta >= 0 ? 'fixed' : 'partially_fixed';
  }
  if (citedFragment && fragmentPersists === true) {
    // Same text still there
    return scoreDelta < -0.05 ? 'made_worse' : 'ignored';
  }
  // No fragment to check — use score heuristic
  if (scoreDelta > 0.05) return 'fixed';
  if (scoreDelta > -0.02) return 'partially_fixed';
  if (scoreDelta < -0.05) return 'made_worse';
  return 'ignored';
}
