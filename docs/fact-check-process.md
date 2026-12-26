# Fact-Checking in the Debate Engine

**Last updated:** 2026-12-26  **Author:** Documentation

This document explains what the **Fact Check** card in a debate is telling you: when a
fact-check is triggered, the verdict vocabulary, how the verdict is reached, how it feeds
back into the argument network (QBAF) scores, and how it steers the rest of the debate.

The command-line engine and the desktop and web app check claims differently. Where they
differ, this page says which one it means.

If you arrived here from the bookmark on a Fact Check card, start with
[What the card shows you](#what-the-card-shows-you).

## What the Card Shows You

A Fact Check card is a **system** transcript entry that appears between debater turns. It
verifies a *single* empirical claim that a debater just made. Reading it left-to-right,
top-to-bottom:

- **Verdict chip** — one of five values (see [Verdict Vocabulary](#verdict-vocabulary)).
  The card is tinted by verdict (`supported` green, `disputed`/`false` red, etc.).
- **`Sources: [1] [2] …`** — inline links to the external web sources the grounded search
  consulted. Click a number to open that source; the same list is expanded, with grounded
  spans, under **Show Web Evidence**. A card may have no sources. Since
  2026-12-26 an automatic check that runs no search says so and is recorded `unverifiable`.
  Older cards with no sources can still show a verdict: it rests on the model's training
  knowledge.
- **Show Web Evidence** — toggles the raw web-search evidence and the numbered source list
  with per-source grounded-span counts and max confidence.
- **Discrepancy row** (only on `partially_accurate`) — names the specific detail that is
  off: a *dimension* (Magnitude / Timing / Attribution / Scope / Existence), a severity
  (minor / major), and a `claimed → actual` delta. This row is **evidence-gated** — see
  [The `partially_accurate` gate](#the-partially_accurate-gate).
- **Checked text** — the exact claim text that was verified (the full claim, even when the
  debater's statement embedded a truncated quote).

The verdict is not just a label: it changes strengths in the argument network. See
[How Results Update QBAF Scores](#how-results-update-qbaf-scores).

## Verdict Vocabulary

The shared verdict axis (source of truth: `lib/debate/types/factVerdict.ts`, t/1701) measures
the polarity of the **core** claim. Genus–differentia definitions:

| Verdict | Chip label | Meaning |
|---|---|---|
| `supported` | Supported | Core claim + material details corroborated by the weight of evidence. |
| `partially_accurate` | Partially Accurate | A *support* verdict: direction is right, but evidence identifies a specific, material discrepancy in a detail. **Requires** a complete `discrepancy` object. |
| `disputed` | Disputed | A *contested* verdict: authoritative sources conflict on the central assertion; evidence is mixed, not decisive. Does **not** absorb detail errors. |
| `false` | False | The central assertion is directly contradicted by authoritative sources (direction wrong, decisively). |
| `unverifiable` | Unverifiable | Can be neither confirmed nor denied with the available evidence. This is also the conservative fallback on parse failure or a rejected `partially_accurate`. |

> **Legacy note.** Older data stored `verified`; it is aliased to `supported` **on read**
> via `normalizeVerdict` (no data rewrite). The inline auto-check web-search prompt still
> emits the legacy `verified`/`disputed`/`unverifiable` subset, which is normalized before
> display; the full five-value vocabulary is what the card renders.

### The `partially_accurate` gate

`partially_accurate` is the one verdict a classifier could abuse as a no-lose "mostly right"
default, so it is **structurally gated** (`factCheckValidator.ts`). It is only valid when it
carries a `discrepancy` that both **names the error** (`claimed`) and **sources the truth**
(`actual` + `source`) — all three non-empty. A `partially_accurate` verdict missing any of
those is rejected and downgraded to `unverifiable`, and the rejection is recorded on the
flight recorder. This is why every `partially_accurate` card shows a populated discrepancy
row.

## When Fact-Checks Trigger

Automatic fact-checking runs **after claim extraction** on each debate turn. A claim is checked
only when all of these hold:

1. **BDI category is Belief.** Only empirical claims are fact-checkable. Desires (normative)
   and Intentions (strategic) are not subject to factual verification.
2. **Specificity is `precise`.** The claim contains specific numbers, dates, named entities,
   or directly verifiable facts. `general` and `abstract` claims are skipped.
3. **The adapter has a search call** (`generateTextWithSearch`). Both the command-line adapter
   and the app have one.
4. **Cap of 2 claims per turn.** At most the first two precise beliefs of a turn are checked,
   to bound API cost and latency.

A person can also request a check on a claim in the app.

## How the Verdict Is Reached

### Command-line engine (`verifyPreciseClaims`)

Two paths, tried in order per claim.

**Path 1: Evidence QBAF (when the source corpus resolves).** Uses the project's own source
documents as the evidence base (`evidenceQbaf.ts`, `evidenceRetriever.ts`):

1. **Retrieve:** search the source corpus (`ai-triad-data/sources/`) with hybrid keyword and
   embedding similarity; return top evidence passages with similarity scores.
2. **Classify:** an LLM labels each passage `support` / `contradict` / `irrelevant`, and
   assigns `source_reliability` and `relevance`.
3. **Compute:** build a micro-QBAF (claim node plus one node per passage, edges weighted by
   relevance), run DF-QuAD gradual semantics, and emit a continuous `computed_strength`
   (0–1). That value is used directly as the claim's `base_strength`.

The full evidence graph is persisted on the node (`node.evidence_graph`) for post-debate
analysis and the Evidence tab.

**Path 2: search, then verdict (fallback; t/3397).** Both calls go to the debate's model.

1. **Search.** A plain request asks for recent, authoritative sources on the claim
   (`factCheckSearchPrompt.ts`, the app's wording). Gemini searches with `google_search`; other
   backends use Tavily when a key is configured.
2. **Verdict.** A second call judges the claim against what the search returned and gives a
   verdict, a 1–2 sentence evidence summary and a confidence (`high`/`medium`/`low`). The
   search citations become the card's `Sources`.

If the first call returns no citations and no search queries, no search ran. There is no second
call: the claim is recorded `unverifiable`, its strength and `scoring_method` stay as they were,
a WARN is logged, and the model's reply is kept in the entry as `model_answer`. A failed call
adds a `pending` entry and leaves the strength; an unreadable verdict adds nothing.

Debates run before 2026-12-26 used one request with the search tool only offered. Of the 1,306
such checks in saved debates that record whether a search ran, 1,230 (94%) ran none (counted
2026-12-25, t/3416).

### Desktop and web app (`runInlineFactCheck`)

The same two steps as the command line's Path 2: a search call with the shared request
(`factCheckSearchPrompt.ts`), then a verdict call on what it found. The app does not try the
source corpus as part of this check.

- **No search.** If the search call returns no citations and no queries, or fails, there is no
  verdict call. The claim is recorded `unverifiable`, its strength is unchanged, no supporting or
  attacking claim is added, and the card keeps the model's reply as `model_answer`.
- **Any verdict** is saved on the claim. Only `supported` and `disputed` also write a card and
  add a claim. A verdict the app cannot read counts as `unverifiable`.
- A failed verdict call leaves the claim `pending`.

A check that a person requests is a separate path.

In debates saved before 2026-12-26, nearly all app entries on `gemini-3.5-flash-lite` record
sources (378 of 379), and most on other models do (499 of 586). These entries include a few
checks a person requested.

## How Results Update QBAF Scores

The verdict from a check that searched (or, on the command line, the evidence
`computed_strength`) sets the claim's `base_strength`, which then propagates through the whole
argument network via QBAF. A check that ran no search changes no strength.

In the app, a supported or disputed verdict also adds a separate supporting or attacking claim.
Its edge to the checked claim carries `weight: 0`, so the evidence is not counted twice
(t/3420). Debates saved before 2026-12-26 are different: the checked claim kept its old
strength, and the added claim's edge moved its computed strength.

Mapping (`factCheckToBaseStrength` in `argumentNetwork/strength.ts`):

| Path / verdict | Confidence | base_strength |
|---|---|---|
| Evidence QBAF | — | `computed_strength` (0–1, used directly) |
| `supported` | high / medium / low | 0.85 / 0.70 / 0.55 |
| `disputed` or `false` | high / medium / low | 0.15 / 0.30 / 0.40 |
| `unverifiable` | any | 0.50 |

A web verdict also sets the claim's `scoring_method` to `fact_check`, which **overwrites** any extraction-time
score (e.g. a claim the ThinkPRM chain scored 0.70 at extraction can be revised to 0.15 if the
inline check finds it `false` with high confidence).

**Propagation is transitive.** A `supported` claim attacking an opponent's claim drives that
opponent's strength down and boosts the supported claim's own supporters; a `false` claim's
supporters lose credibility with it. Verifying one claim can shift many.

## How Fact-Checks Steer the Debate

- **Transcript visibility** — the fact-check entry sits in the shared transcript, so it enters
  every debater's subsequent context window. A debater seeing `AN-12 [disputed]` knows to
  defend, revise, or drop that claim.
- **QBAF strength display** — a `false`/`disputed` claim shows a very low computed strength;
  debaters on the FIELD-AWARE strategy target weak claims with UNDERCUT / EMPIRICAL CHALLENGE
  moves.
- **Moderator steering** — the moderator's QBAF context surfaces high-strength unaddressed
  claims to direct attention toward, and may CHALLENGE a debater who keeps re-asserting a
  disputed claim.
- **Calibration** — verdicts feed `borderline_claim_survival_rate`: a `disputed`/`false` claim
  that survives the debate un-refuted signals the debate failed to engage available
  counter-evidence.

## Where Fact-Check Fits Among Scoring Paths

Fact-checking is one of several ways a Belief claim can be scored. Priority (highest wins; the app has no corpus step in
its inline check):

```
1. Inline fact-check (verifyPreciseClaims)      — post-extraction, overwrites everything
2. ThinkPRM verification (belief_verification)  — extraction time
3. Evidence QBAF at extraction                  — extraction time
4. Specificity proxy (precise/general/abstract) — zero-cost fallback
5. Generic (0.50)                               — no scoring data
```

---

*Owner: Computational Linguist · AI Triad Research · Verdict vocabulary per t/1701 ·
Verdict vocabulary reviewed 2026-08-10*
