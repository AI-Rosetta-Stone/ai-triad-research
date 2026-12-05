# ADR-007: File-size budget + cohesion-extraction pattern for oversized source files

**Status:** accepted; amended twice (see "Amendment (2026-07-22)" and "Amendment 1 (2026-12-05)" below; Amendment 1 adds a ratcheted exemption for files whose best split fails replay)
**Date:** 2026-07-22
**Author:** Technical Lead

## Context

Several first-party source files have grown large enough that an agent cannot safely whole-file `Read` them without overrunning the context window and triggering **autocompact / compaction thrashing** — the session loses working context, re-reads, and thrashes. This hit a TL session on 2026-07-22 and degrades every agent who must work in these files. The largest offenders (scan 2026-07-22, `>1500` LOC): `lib/debate/prompts.ts` (4660), `lib/debate/debateEngine.ts` (4233), `taxonomy-editor/src/server/server.ts` (3315), `lib/debate/turnPipeline.ts` (2863), `lib/debate/types.ts` (2232), `taxonomy-editor/src/server/storage/githubAPIBackend.ts` (2169), `.../storage/fileIO.ts` (2118), `lib/debate/calibrationLogger.ts` (1841), `taxonomy-editor/src/main/ipcHandlers.ts` (1762), `lib/debate/argumentNetwork.ts` (1632), `lib/debate/turnValidator.ts` (1617), `lib/debate/claimExtractionPipeline.ts` (1542), plus several `>1500`-LOC test files.

The root `AGENTS.md` carries a stopgap ("never whole-file Read `debateEngine.ts` or other large `lib/debate` files — Grep + offset/limit ranges only"). That is a workaround, not a fix: the files stay oversized, edits stay risky, and reviewers still pay the whole-file cost. This is a recurring operational failure, so the budget is documented as a one-way-door architectural constraint (an enforced gate, not a guideline).

## Decision

**1. File-size budget (first-party source; excludes `node_modules`, build output, and machine-generated files carrying a generated-header marker).**

| Class | Soft-warn | Hard-fail |
|-------|-----------|-----------|
| Non-test source (`*.ts`/`*.tsx`, not `*.test.*`/`*.spec.*`) | 1000 LOC | **1500 LOC** |
| Test source (`*.test.ts`, `*.spec.ts`, etc.) | 1500 LOC | **2000 LOC** |
| Generated files (explicit `@generated` / auto-gen header) | — | exempt |

LOC = ESLint `max-lines` counting (blank lines and comments **not** skipped, for a stable single number; the gate config is the source of truth). The hard-fail thresholds are the enforced ceiling; soft-warn is advisory to catch files trending toward the ceiling.

**2. Extraction pattern — split by cohesion behind a stable barrel export.**
- Extract cohesive sub-modules (a coherent group of functions/types with a shared concern) into sibling files, then **barrel-re-export from the original path** so importers do not churn. The original module path keeps its public export surface byte-for-byte.
- **No public-API change and no behavior change** — this is mechanical decomposition, not a rewrite or a dependency-graph re-architecture. `prompts.ts` (many independent prompt builders → grouped builder modules) and `debateEngine.ts` (orchestration vs. the pipelines it drives) are the model cases.
- Prefer extraction that also shrinks the *reviewer* cost: a sub-module a reviewer can whole-file Read (<~800 LOC) is the target granularity, not merely "under 1500."

**3. Anti-regression gate.**
- Add an ESLint `max-lines` rule (per package flat config, e.g. `lib/eslint.config.mjs` and the taxonomy-editor config) enforcing the thresholds above.
- Seed it with an **explicit baseline** of the current offenders (per-file overrides) so the gate fails on NEW growth and NEW files over budget, but does not red-wall the existing offenders until each is split. Each baseline entry is removed as its file lands under budget (the baseline shrinks monotonically to zero).
- **Gate metadata is co-located** at point of use (the baseline list + threshold live in the eslint config, not in ticket history) — Gate Co-Location rule.
- **Prove the failure case** before trusting the gate: a deliberately over-budget file must fail the gate, and a clean file must pass — Gate Verification rule.

## Consequences

- New oversized files are blocked at CI; the existing offenders are burned down via per-owner Phase-2 tickets under epic t/1681, each removing its baseline entry as it lands.
- Once the baseline reaches zero, the root-`AGENTS.md` "never whole-file Read `lib/debate`" stopgap can be relaxed to reference the enforced budget instead of naming files.
- Barrel re-exports add one indirection hop per split module — accepted; importers are unaffected and the dependency graph is unchanged.
- The budget is a fleet-wide constraint: any role adding a file over the hard-fail ceiling must either split it or supersede this ADR. Changing the thresholds or the exemption classes requires a new ADR superseding this one.
- Test-file ceiling is deliberately higher (2000) because test files legitimately run long via many independent cases; they still get a ceiling because a `>2000`-LOC test file is itself un-Read-able and usually signals a suite that should be split by concern.

## Amendment (2026-07-22) — reconciliation with the pre-existing LOC gate

Design review of the gate implementation (t/1685) surfaced that a LOC gate **already existed** and this ADR did not account for it: the `quality-gates` CI job runs `scripts/check-quality-gates.sh`, reading per-file `loc_ceilings` from `quality-gates.json` via `wc -l` (warning-only; entries for `debateEngine.ts`, `server.ts`, `prompts.ts`, `styles.css`). Two LOC gates with divergent counts (`wc -l` newline-count vs ESLint physical-line `max-lines` — the visible 4650-vs-4660 drift on `prompts.ts`) is exactly the divergent-signal hazard §3's Gate Co-Location rule warns against. Rulings (t/1685#2):

- **ESLint `max-lines` is the single source of truth for `.ts/.tsx` LOC.** The `.ts` entries are **removed** from `quality-gates.json.loc_ceilings`; `check-quality-gates.sh` is narrowed to what ESLint can't do — the 5MB byte-guard, the `styles.css` ceiling, and `tsc_error_ceilings` (t/1692, DevOps).
- **lib eslint needs a CI step to have teeth.** `lib` is not a `test-electron` matrix app, so its `eslint .` (the new `max-lines` rule *and* the existing async-safety rules) never runs in CI. A `working-directory: lib` lint step is added to `ci.yml` (t/1692, DevOps). Until it lands, the lib gate is local-only.
- **Sequencing:** the eslint gates (lib t/1685; taxonomy-editor mirror t/1691) must be in place *with teeth* before the script's `.ts` ceilings are removed, or the current offenders briefly lose LOC coverage. t/1692 is blocked_by both.
- **Generated-file exemption** ships as a documented path-glob override (flat-config globs match by path, not a `@generated` header marker) — a minor wording deviation from §3, since there are no generated `.ts` files today.
- **Soft-warn tiers (1000/1500) are deferred** to a follow-up: a single `max-lines` instance cannot emit warn@1000 *and* error@1500 (last-match-wins, they don't stack). Hard-fail ships now; the soft tier needs a second mechanism.

## Amendment 1 (2026-12-05): ratcheted exemption when a file's best split fails replay

**Status:** accepted (Tech Lead, 2026-12-05; PI go in session). **Amends:** ADR-007, "File-size budget + cohesion-extraction pattern for oversized source files". **Evidence:** t/1138 (Cohesion Review Phase 0), t/1130.

### Context

ADR-007 caps non-test source at 1,500 lines so an agent can read a whole file, and burns the existing offenders down by splitting each one "by cohesion" behind a barrel export. The split is assumed to help: a smaller file is cheaper to read.

The Cohesion Review (t/1130) tested that assumption on this repository. For each oversized file it proposed the best available split (a Louvain partition of the file's symbols, built from 120 days of ticket co-change history). It then replayed the next 60 days of real tickets to measure whether the split cut the modelled read cost. A split passed only if it cut read cost by at least 10% and beat 95% of 200 random partitions of the same sizes.

Of the 7 files with enough history to test, **1 passed** (`taxonomy-editor/src/server/storage/githubAPIBackend.ts`, a 33% cut) and **6 failed**. Four of the six cut read cost by less than 10% or raised it (`chatStream.ts` family, `DebateWorkspace.tsx`, `NewDebateDialog.tsx`, `App.tsx`). Two cut it more (`server.ts` 35%, `DebateTab.tsx` 13%) but no more than random splits of the same sizes did. The one permitted threshold refit changed nothing (t/1138#10). A study of the eight splits landed in July was inconclusive (t/1135).

So for most oversized files here, a forced split adds file boundaries and imports without reducing what an agent reads for a real task. Agents already read these files in ranges (Grep plus offset and limit), which is what ADR-007's stopgap asked for.

### Decision

1. **Ratcheted exemption.** An existing file over the hard limit whose best proposed split fails replay is exempt from a forced split. Its entry in the `max-lines` baseline stays and is **ratcheted**: the allowed size is the file's size when the exemption is recorded, and every later change may only keep or lower it. A file whose split *passes* replay is split as before.
2. **Unchanged:** a new file may not exceed the hard limit; no file may grow past its baseline; the soft-warn level, the barrel-export extraction pattern and the gate rules (co-location, proof of the failure case) stand.
3. **Re-test on request.** An owner may propose a split of an exempt file at any time; it lands if it passes replay with the read-only cohesion tools on main (`operations/devops/cohesion`), and the file then leaves the baseline as ADR-007 describes.
4. **Record.** Each exemption names its replay result (run id, change and interval) next to its baseline entry, so the reason is co-located with the gate.

### Consequences

- The exempt files keep their size; agents keep reading them in ranges. The root `AGENTS.md` range-read rule therefore stays for those files.
- `githubAPIBackend.ts` is split (ServerStorage owns it; RefactorerComplex does it, behaviour-preserving).
- The Cohesion Review program stops at Phase 0 (two misses). No model spend was made; the tools stay on main, read-only and unscheduled, for re-tests under item 3.
- Files that were not testable (fewer than 8 held-out tickets) keep their current baseline entries and are neither split nor exempted until a re-test says which.
