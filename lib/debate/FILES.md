# DebateTool — File Inventory

Reference index of the key modules in `lib/debate/` (the debate engine core). **Reference only** — behavioral norms, conventions, and testing/parent-role guidance live in `AGENTS.md`. This index drifts as the tree evolves; it is also discoverable via directory listing, `resolve_owner`, and `REPO_MAP.md`.

## Key Modules

| File | Purpose |
|------|---------|
| `debateEngine.ts` | Core debate orchestration (turns, rounds, synthesis) |
| `debateEngine/phases/crossRespond.ts` | The cross-respond phase: the fixed and adaptive loops, and one round |
| `debateEngine/phases/crossRespondModerator.ts` | A round's moderator step: who answers whom, and whether to step in |
| `debateEngine/phases/crossRespondInput.ts` | What a speaker is given for their turn |
| `debateEngine/phases/crossRespondTurn.ts` | The turn itself, the source card offered with it, and over-generation |
| `debateEngine/phases/crossRespondSave.ts` | What a round saves of a turn: caveats, the scope check, its entry and the dialectical record |
| `debateEngine/phases/crossRespondRecord.ts` | What a round records about a saved turn: its frame similarity, its diagnostics, drift telemetry and move counts |
| `debateEngine/phases/crossRespondClaims.ts` | What a round does once a turn's claims are extracted: the revoiced claim, the lookahead gate, the checks it does not wait for, and the moderator's state |
| `debateEngine/phases/crossRespondLoopSteps.ts` | The steps around each round of the fixed and adaptive loops: peaks, scores, phase changes, pruning and the mid-debate steps |
| `factCheckSearchPrompt.ts` | The automatic fact check's two requests: a plain one that makes the model search, and the verdict on what it found |
| `factCheckModel.ts` | Which model a command-line fact check searches and judges with (t/3610) |
| `unsupportedFigures.ts` | Which figures a turn states that nothing it was given states (t/3394); the one definition of a figure |
| `figureLabels.ts` | Whether a figure's sentence reads as a proposal or a what-if (t/3394) |
| `debateEngine/phases/figureRecord.ts` | Writes a turn's unsupported figures into its diagnostics (t/3394) |
| `orchestration.ts` | Moderator selection: who speaks next and why (shared by engine + renderer); also exports the turn retry |
| `moderatorInterventions.ts` | The four ways the moderator steps in: the closing COMMIT, the policy challenge, the crux focus and the move the model picks |
| `turnRetry.ts` | Runs a turn, has it checked, and tries again when the check asks for it; keeps the best attempt |
| `turnRetryHints.ts` | Which repair hints a retry can act on, and how well they worked |
| `calibrationLogger/extract-math.ts` | The small calculations behind the calibration data point |
| `turnPipeline.ts` | Per-turn 4-stage pipeline (Brief → Plan → Draft → Cite) |
| `argumentNetwork.ts` | Incremental argument graph extraction and mapping |
| `qbaf.ts` | QBAF strength computation, Shapley attribution |
| `counterfactualCrux.ts` | CE-QArg counterfactual argument removal analysis |
| `convergenceSignals.ts` | Anti-sycophancy and convergence detection |
| `phaseTransitions.ts` | Adaptive phase transition logic and signal evaluation |
| `strategicHints.ts` | Opponent-aware strategic hints from AN + commitments |
| `doctrinalAnchoring.ts` | Doctrinal boundary embedding and confidence flooring |
| `cruxRegistry.ts` | Cross-debate crux persistence and retrieval |
| `documentAnalysis.ts` | Document pre-analysis (i-nodes, taxonomy mapping, tension points) |
| `aiAdapter.ts` | AI backend abstraction for debate/chat calls |
| `servedCost.ts` | What a reply costs, priced by the model that answered (Azure); what a spending limit adds up (t/3912) |
| `stageJsonMode.ts` | Asks an Ollama model for JSON on the debate stage calls (t/3487) |
| `prompts.ts` | 27+ prompt templates for debate AI calls |
| `types.ts` | Core type definitions (DebateSession, claims, synthesis) |
| `taxonomyTypes.ts` | PovNode, SituationNode, edge types (canonical for all apps) |
| `taxonomyContext.ts` | BDI-structured taxonomy context formatting |
| `steelmanVulnerability.ts` | Read and write a node's steelman_vulnerability in either form (AI `from_<camp>` or camp map) through the topic (t/2772) |
| `seatInfo.ts` | A seat's label and info from the debate's topic; the AI table only for the built-in topic (t/2878) |
| `taxonomyLoader.ts` | Load taxonomy data from disk |
| `topicSelect.ts` | Which topic pack a CLI or MCP run uses: context, domain phrase, default seats, taxonomy (t/2813) |
| `batchToolTopic.ts` | The batch tools' topic: `--topic-pack` or `AI_TRIAD_TOPIC_PACK`, refusing any but the built-in AI topic before a file is touched (t/2778) |
| `harvestUtils.ts` | Promote debate findings into taxonomy |
| `debateTested.ts` | Debate-tested harvest writer + tier/sort-key computation (t/1523) |
| `testingFigures.ts` | Per-idea testing figures and unapplied reflection suggestions (t/3551); renderer-safe |
| `unrecordedDebates.ts` | Saved debates not yet in the ideas' records (t/3657); how-to in `BACKFILL-DEBATE-RECORDS.md` |
| `editWeighing.ts` | What a reflection edit removes and adds, and the advice from strength against standing (t/3553); renderer-safe |
| `reflectionReview/` | Past-edit review: the review and decisions file types; a made-up example of each in `fixtures/`; the run, its code checks and `reflectionReviewCli.ts` (t/3563) |
| `calibrationLogger.ts` | Calibration data collection |
| `calibrationOptimizer.ts` | Calibration parameter optimization |
| `cli.ts` | CLI runner for debates |

## Test my draft (`draftTest/`, t/3777)

- `parts.ts` splits a draft into exact slices; `agenda.ts` orders them; `types.ts` is the saved shape.
- `runPart.ts` runs one part's rounds (no moderator); `reply.ts` owns the reply shape; `listing.ts` numbers problems and fixes; `callCount.ts` gives the most calls a run can take.
- `host.ts` (viewpoints, soul, grounding, company check) is shared by the app and `run.ts`, the command that runs or prints a part (`nodeSelection.ts` picks its nodes on this machine).
- `run.ts` runs parts from the command line; `continueRun.ts` carries on from a saved first reading and plants a change for the last test (command line only, t/3854).
- `further.ts` adds one later round to a finished part; `carryOver.ts` keeps the author's answers when a part's list is rebuilt (t/3808).
- `summary.ts` writes a part's problem list and `check.ts` has a second model check it; `printCheck.ts` prints that check's prompt for a saved part, sending nothing.
- The second reader (`draftCheckModel`): with Claude debating and Google kept it is `gemini-3.8-flash`, the measured one (t/3971). **Unmeasured:** a Gemini debate is checked by Claude's basic model (Haiku 4.5); it needs a measurement or a switch to Sonnet 5.6 before the website question (t/3972, t/3885).
- `earlier.ts` (command only, t/3894): `--earlier` puts other runs' saved lists on the draft, so `runPart` writes the app's EARLIER PARTS block.
- `authorWords.ts` drops what the author typed. Prompts: `prompts/draftTest.ts` (wording approved, D-334; not reachable by users until the last test passes, t/3810).
- Gemini Flash-Lite debaters get no taxonomy block (t/3834): `draftUsesTaxonomy` in `host.ts`, on the shared `../flashLite.ts` test. A host sets `taxonomy` in the run and first-look deps from it.
