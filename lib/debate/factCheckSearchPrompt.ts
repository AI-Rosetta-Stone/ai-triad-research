// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3397: the request that makes a model run its web search for a fact check. A plain request for
 * sources does; the same model offered the search tool with a JSON-verdict request seldom does.
 * This is the desktop and web app's wording (`useDebateStore/shared/argumentNetwork.ts`), which
 * should import it from here so the two can't drift.
 */
export function factCheckSearchPrompt(claim: string, domain = 'AI policy'): string {
  return `Fact-check this claim from ${/^[aeio]/i.test(domain) ? 'an' : 'a'} ${domain} debate. Find recent, authoritative sources that support or contradict it. Be specific about what evidence you found.

Claim: "${claim}"`;
}

/** The second call: a verdict on the claim from what the search call returned. */
export function factCheckVerdictPrompt(claim: string, found: string): string {
  return `Verify this empirical claim using the web search results below.

Claim: "${claim}"

=== WEB SEARCH RESULTS ===
${found}

Assess whether the evidence supports, disputes, or cannot verify this claim.

Return ONLY JSON (no markdown, no code fences):
{
  "verdict": "verified" or "disputed" or "unverifiable",
  "evidence": "1-2 sentence summary of the most relevant evidence found",
  "confidence": "high" or "medium" or "low"
}`;
}
