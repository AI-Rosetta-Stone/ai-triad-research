# Paper re-check after #8784 and #8882 (t/3517): proposed wording

Checked `docs/academic-paper-draft.md` at `9a54c9545`. The paper is unchanged; what it claims is the PI's decision. Each old text occurs exactly once. "2026-12-26" is the day both fixes merged; a copy not yet updated still behaves the old way.

## 1. Section 6.10: command-line check

Old:
> failing that, it asks the model for a verdict in a single request with a web search tool offered (Gemini's `google_search`, or Tavily for other backends when a key is configured). The model seldom used the tool: of the 1,306 such checks in saved debates that record whether a search ran, 1,230 (94%) ran none, so those verdicts rest on the model's training knowledge (older checks do not record it). The desktop and web app instead request a search in one call and a verdict in a second.

New:
> failing that, it requests a web search in one call (Gemini's `google_search`, or Tavily for other backends when a key is configured) and a verdict on what was found in a second. The desktop and web app also use two calls. In the command line and in the app's automatic checks, a check in which no search ran is recorded as unverifiable and leaves the claim's strength unchanged. In versions from before 2026-12-26 the command-line engine asked for a verdict in a single request with the search tool offered, and the model seldom used it: of the 1,306 such checks in saved debates that record whether a search ran, 1,230 (94%) ran none, so those verdicts rest on the model's training knowledge (older checks do not record it).

## 2. Section 6.10: what a verdict does

Old:
> nearly all of these entries are automatic checks, which are written only for supported and disputed verdicts. A verdict is meant to set the claim's base strength and to be stored as `verification_status` (supported, partially accurate, disputed, false, unverifiable or pending) with `verification_evidence`. The command-line engine does so. In the app, a supported or disputed verdict adds a separate supporting or attacking claim to the network, and the checked claim's base strength did not change in the saved debates. The engine adds a `[Fact-check]` transcript entry for every verdict it can read, and the app for supported and disputed ones.

New:
> nearly all of these entries are automatic checks, which were then written only for supported and disputed verdicts. In the command-line engine and in the app's automatic checks, a verdict sets the checked claim's base strength and is stored as `verification_status` (supported, partially accurate, disputed, false, unverifiable or pending) with `verification_evidence`. For a supported or disputed verdict the app also adds a supporting or attacking claim to the network, on an edge of weight zero so that the evidence counts once. A check the user requests in the app instead adds claims to the network and leaves the checked claim's strength unchanged. At synthesis the app may re-score a precise belief claim from the source documents, replacing that strength. In versions from before 2026-12-26 the app's automatic verdict did not reach the checked claim in the saved debates, and only the added claim carried it. The engine adds a `[Fact-check]` transcript entry for every verdict it can read; the app's automatic check adds one for supported and disputed verdicts and for a check that ran no search, and a requested check adds one for every verdict.

## 3. Section 6.10: steelman results

Old:
> The app's per-claim results were not kept in the saved debates, so how often its steelmans diverge cannot be measured from them.

New:
> In versions from before 2026-12-26 the app's per-claim results were not kept in the saved debates, so how often its steelmans diverge cannot be measured from those.

## 4. Section 6.10: what the command line can do (was already false before 2026-12-26)

Old:
> the CLI engine's `AIAdapter` exposes only `generateText`, while the UI's bridge API provides `generateTextWithSearch`, `nliClassify`, and `computeQueryEmbedding` as optional extensions via the `ExtendedAIAdapter` interface.

New:
> search, NLI and embeddings are optional extensions of the `AIAdapter` through the `ExtendedAIAdapter` interface. The command-line adapter provides search and embeddings but no NLI; the UI's bridge API provides all three.

## 5. Section 6.10: what the command line skips (was already false)

Old:
> while the CLI engine gets a reduced set (unanswered claims ledger and missing arguments pass only), with no code path changes required.

New:
> while the CLI engine skips the steelman comparison, with no code path changes required.

## 6. Section 8: where base scores come from

Old:
> base scores come from model ratings and, for claims checked by the command-line engine, from a model's verdict, usually given without a search where this was recorded. In the app, a supported or disputed verdict enters as an added supporting or attacking claim.

New:
> base scores come from model ratings; for claims checked automatically, from a model's verdict on what a web search found; and for some belief claims, from scoring against source documents (the command-line engine tries this before searching, and the app does it at synthesis). In versions from before 2026-12-26, command-line verdicts were usually given without a search where this was recorded, and an automatic app verdict entered only as an added supporting or attacking claim.

## 7. Section 8: thresholds

Old:
> The steelman threshold has not been checked against results: no comparison result was saved.

New:
> The steelman threshold has not been checked against results: none was saved by versions from before 2026-12-26.

## 8. Limitations

Old:
> **Fact checks differ by runtime.** Command-line checks mostly ran without a web search where this was recorded (Section 6.10), and claim strengths, and the diagnostics computed from them, inherit that. App checks search, but their supported or disputed verdicts enter as added claims and do not change the checked claim's base strength.

New:
> **Fact checks changed on 2026-12-26.** In versions from before then, command-line checks mostly ran without a web search where this was recorded, and automatic app verdicts did not change the checked claim's base strength (Section 6.10). Claim strengths in debates run on those versions, and the diagnostics computed from them, inherit this and should not be pooled with later ones. Checks a user requests in the app still do not change the checked claim's base strength.
