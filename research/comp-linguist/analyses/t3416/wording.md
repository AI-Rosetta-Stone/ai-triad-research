# Fact checks and steelman checks: what the paper says, and proposed wording

**In plain words:** the command-line engine and the app check claims differently. The engine offers the model a search tool, and it seldom uses it. The app runs a search first and nearly always records sources on the default model, but its verdict does not change the checked claim's base strength (the added claim does move its computed strength). The steelman check has no saved comparison result from either. No number in the paper was computed from any of these. The paper is unchanged.

## What the saved debates show

588 saved debates, all models, 12-25, no AI calls (`count.py`, `app.py`, `appnodes.py`, `steelman.py`).

**Command-line engine**, 1,658 automatic checks:

- 352 do not record whether a search ran (the field dates from 07-09, `b54338d73`; 349 of them are older). What they did is unknown.
- **Of the 1,306 that record it, 1,230 (94%) ran no search.** 642 of those still say supported or disputed.
- 1,229 claim strengths were set by a check recorded as unsearched, 6.9% of all 17,867 claims, in 218 of 572 debates with a claim network (median 25% of their claims, 90th percentile 38%).

**App**, 965 fact-check entries, of which 961 are automatic (they name the claim they checked):

- On `gemini-3.5-flash-lite`, 378 of 379 record sources. On other models, 499 of 586 do; 87 do not. A recorded source was not read to see whether it bears on the claim.
- An entry is written only for `supported` or `disputed`, so app checks that ended `unverifiable` leave none and are not measured here.
- A supported or disputed verdict adds a separate supporting or attacking claim (957 saved). **None of the 961 checked claims is saved as scored by the verdict:** 902 carry no verification status, and 59 carry the status and score of a later pass against the source corpus. Cause, read from code and not reproduced: the per-turn strength update replaces each claim before the check writes to it (t/3420).

**Steelman check**, 639 steelman claims:

- **No saved claim holds a comparison result.**
- Command line: 320 claims. 207 are recorded as unchecked because it has no NLI service; 113 are older than the 09-18 repair and hold nothing.
- App: 291 claims, no result saved (the same replaced-claim fault). The comparison did run: 4 `[Steelman check]` entries.
- 28 more are in debates whose runtime I cannot tell (8 unchecked for lack of NLI, 20 older).
- Until 09-18 (`a22e05e39`) a name mismatch meant the check never ran at all.

## Do reported results depend on these checks?

| Reported result | Built from | Could it change? |
|---|---|---|
| Calibration agreement, §5.4 (r, ICC, α, MAE) | 41 claims from source documents, rated offline | No |
| Embedding field and model comparisons, §3.3, §6.21 | taxonomy node text | No |
| Relevance threshold, 93.3% and 65% of pairs | node-pair similarities | No |
| FIRE, 15–30% more claims | document extraction | No |
| Domain vocabulary, 3,855 mismatches | extraction mismatches in 93 transcripts | No |
| Voice tells, 80–93% reduction | wording of debate text | Not a strength measure. Verdict entries do sit in the debaters' context; I see no route to the word counts and did not recompute it |
| Counts (100+ debates, taxonomy and corpus sizes) | counts | No |
| E1 and E3 | results pending | Nothing reported yet. **E3 and the §8.14 studies should not run until the checks behave as described** |

## Proposed wording

Line numbers are `docs/academic-paper-draft.md` on main, 12-25.

### 1. Line 577, §6.10 item 2 (the main one)

**Old:**
> After claim extraction, Belief claims with `specificity: 'precise'` (containing specific numbers, dates, or named entities) are auto-fact-checked via web search — Gemini backends use the native `google_search` tool, while non-Gemini backends use Tavily search (Tavily is a web search API optimized for LLM consumption, used as fallback when Gemini's native search tool is unavailable), extending empirical verification to all configured backends rather than restricting it to Gemini-only deployments. Results are stored on the argument network node as `verification_status` (verified/disputed/unverifiable) and `verification_evidence`. Disputed claims inject a `[Fact-check]` system entry before the next turn. A cap of 2 verifications per turn bounds API cost. When web search is unavailable (CLI adapter), verification silently skips.

**New** (the first two sentences of the item stay):
> After claim extraction, Belief claims with `specificity: 'precise'` (containing specific numbers, dates, or named entities) are sent for an automatic check, at most two per turn. The command-line engine and the app check them differently. The command-line engine first tries passages from the project's source corpus, classified and scored as a small argument framework; failing that, it asks the model for a verdict in a single request with a web search tool offered (Gemini's `google_search`, or Tavily for other backends when a key is configured). The model seldom used the tool: of the 1,306 such checks in saved debates that record whether a search ran, 1,230 (94%) ran none, so those verdicts rest on the model's training knowledge (older checks do not record it). The desktop and web app instead request a search in one call and a verdict in a second. On `gemini-3.5-flash-lite`, 378 of 379 saved app fact-check entries record sources, and on other models 499 of 586; nearly all of these entries are automatic checks, which are written only for supported and disputed verdicts. A verdict is meant to set the claim's base strength and to be stored as `verification_status` (supported, partially accurate, disputed, false, unverifiable or pending) with `verification_evidence`. The command-line engine does so. In the app, a supported or disputed verdict adds a separate supporting or attacking claim to the network, and the checked claim's base strength did not change in the saved debates. The engine adds a `[Fact-check]` transcript entry for every verdict it can read, and the app for supported and disputed ones.

### 2. Line 924, §8.5

**Old:** "(embeddings for drift, web search for verification, NLI for steelman checking) that operates outside the prompt."

**New:** "(embeddings for drift, web search for verification, NLI for steelman checking) that operates outside the prompt. Offering a model a search tool is not the same as running a search: given only the tool, the model seldom used it where this was recorded (Section 6.10)."

### 3. Line 926, §8.5

**Old:** "The CLI adapter lacks web search, NLI, and embedding computation; the UI bridge provides all three."

**New:** "The CLI adapter lacks NLI. It computes embeddings and has a search call, but for Gemini models that call only offers the search tool, and without a Tavily key it does not search for other models. The UI bridge provides all three."

### 4. Line 958, §8.7

**Old:** "Argument acceptability is computed symbolically rather than read from a language-model verdict."

**New:** "Argument acceptability is computed symbolically from the argument graph rather than read from a language model's overall verdict. Its inputs are not independent of the model: base scores come from model ratings and, for claims checked by the command-line engine, from a model's verdict, usually given without a search where this was recorded. In the app, a supported or disputed verdict enters as an added supporting or attacking claim."

### 5. Line 145, §3.0

**Old:** "argument strength computation is kept entirely symbolic"

**New:** "argument strength propagation is kept entirely symbolic"

### 6. Line 1199, Conclusion item 9

**Add at the end:** "This demonstrates the architecture, not the effect: neither the verification step's value against hallucinated evidence nor the steelman check's against fabricated positions has been measured."

### 7. Line 579, §6.10 item 3 (steelman validation)

**Old:** "When NLI is unavailable, validation silently skips."

**New:** "The comparison needs an NLI service. The command-line engine has none, so no steelman in a command-line debate has been compared; the desktop app has one, and so does the web app for signed-in users. Before 2026-09-18 a fault in matching the opponent's name meant the check did not run at all. The app's per-claim results were not kept in the saved debates, so how often its steelmans diverge cannot be measured from them."

### 8. Line 1097, §8.12 (intervention thresholds)

**Add at the end:** "The steelman threshold has not been checked against results: no comparison result was saved."

## Optional: one line under §8.12 Limitations

"**Fact checks differ by runtime.** Command-line checks mostly ran without a web search where this was recorded (Section 6.10), and claim strengths, and the diagnostics computed from them, inherit that. App checks search, but their supported or disputed verdicts enter as added claims and do not change the checked claim's base strength."

## If the system is fixed first

The ruled fix (a check with no search becomes `unverifiable`, strength unchanged) waits for the t/3057 count. The counts above describe debates already run and stay true of them. When it lands, the present-tense sentences about how each runtime behaves need a second look.

## Other documents (item 4)

Correct these per runtime, once Debate Engine agrees the facts:

- `docs/debate-system-overview.md:1045` ("are auto-fact-checked via web search"; "CLI adapter lacks search")
- `docs/artifact-guide.md:74` ("auto-verified via web search")
- `docs/fact-check-process.md`: "When Fact-Checks Trigger" (says the CLI has no search), Path 2 ("the model searches the web"), and the intro's description of `Sources`
- `docs/debate-turn-validation.md:26` mentions the `google_search` fact check; check the wording
- `docs/debate-system-overview.md`, Steelman Validation: say where it can run
