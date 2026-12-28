// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/537 (hardening, TL p/9#479): a PR that changes a workflow or one of the scripts the merge
// gates run is not enqueued on the strength of its own checks. It needs a second reader: a
// reviewer-App `Approved (Tech Lead):` or `Approved (Security):` review bound to the PR's current
// head, named explicitly on the command line. Applies to EVERY tier.
//
// This runs inside enqueue-pr.mjs, so the manual enqueue and every sweep get it. It reads the
// change list and the review from the GitHub API, never from a checkout of the PR. Anything it
// cannot read is a refusal (fail closed).
//
//   node operations/devops/enqueue-pr.mjs <owner>/<repo> <N> --gate-change-review=<review id> --by=<who>

import { execFileSync } from 'node:child_process';
import { isVersionSpec } from './t1-approval-guard-predicate.mjs';
import { canonicalRole, latestRoleVerdicts } from './role-review-verdicts.mjs';

/** The reviewer App's login as the REST API reports it on a review. */
export const REVIEWER_APP_REST_LOGIN = 'ai-triad-reviewer-jpsnover[bot]';

/** Roles whose approval may release a gate-file change. */
export const GATE_CHANGE_APPROVER_ROLES = ['Tech Lead', 'Security'];

/** Scripts the merge gates load or that decide an enqueue. Paths are repo-relative. */
export const GATE_SCRIPTS = [
  'operations/devops/pre-push-checks.sh', // t/2935 (TL t/2916#19): blocks a push on every agent machine, and locates and runs a binary
  'operations/devops/enqueue-pr.mjs',
  'operations/devops/gate-file-change.mjs',
  'operations/devops/running-copy-current.mjs', // t/556: enqueue-pr.mjs's origin/main currency check
  // t/564: the PR budget enqueue-pr.mjs enforces, and the modules its refusal ping loads (all in
  // enqueue-pr.mjs's import closure, so they run inside the wrapper).
  'operations/devops/pr-budget.mjs',
  'operations/devops/pr-budget-notify.mjs',
  'operations/devops/landing-vehicle.mjs', // t/656: the vehicle check enqueue-pr runs
  'operations/devops/enqueue-audit.mjs', // t/1916: the audit line enqueue-pr's CLI appends (never changes its result)
  'operations/devops/redact-secrets.mjs', // t/2115: the ONE redaction module enqueue-audit and the reference-transaction hook both load (fail-closed; never changes a result)
  'operations/devops/ci-image-config.mjs', // t/2381 P2: the ci-image-sources action runs it in the required test-container job; it writes the daemon mirror and buildkit config every build then uses
  'operations/devops/ci-pull-image.mjs', // t/2381 P2: the action pulls the buildkit image through it; which source it picks and whether it fails the job is a check input
  'operations/devops/ci-image-probe.mjs', // t/2381 P2: the action's advisory probe (cannot fail a job, but it is the fallback signal the daily count reads)
  'operations/devops/ci-image-pins.mjs', // t/2381 P2: ci-pull-image.mjs loads it to validate the data file
  'operations/devops/small-train.mjs', // t/3162: the small-change wait enqueue-pr applies
  'operations/devops/train-window.mjs', // t/1139, t/1149: the pre-close window both enqueue sweeps apply to area trains
  'operations/devops/check-pr-vehicle.mjs', // t/1126: the PR-open vehicle check (ci.yml landing-vehicle-check) runs it
  'operations/devops/my-prs.mjs',
  'operations/devops/t1-approval-at-head.mjs',
  'operations/devops/t1-approval-guard-predicate.mjs',
  'operations/devops/runner-webhook-guard.mjs', // t/2834 Rule 1: the fail-closed guard predicate the runner webhook test job runs; it decides the job's verdict
  'operations/devops/t1-approval-guard-merge-group-predicate.mjs',
  'operations/devops/role-review-verdicts.mjs',
  'operations/devops/github-retry.mjs',
  'operations/devops/tier-check-predicate.mjs',
  // The sweeps that decide enqueues, and the modules their decisions read. A sweep run by hand
  // from a PR branch uses that branch's copy (Security, t/537).
  'operations/devops/t0-enqueue-sweep.mjs',
  'operations/devops/t1-enqueue-sweep.mjs',
  'operations/devops/dependabot-enqueue-sweep.mjs',
  'operations/devops/infra-rearm-sweep.mjs',
  'operations/devops/live-pr-state.mjs',
  'operations/devops/pr-contexts.mjs',
  'operations/devops/ejected-batch.mjs',
  'operations/devops/design-review-scope.mjs',
  'operations/devops/design-gate.mjs',        // t/752: the Design gate the sweeps, enqueue-pr and merge-approval share
  'operations/devops/design-gate-fetch.mjs',  // t/752: enqueue-pr's reads for it
  'operations/devops/docker/repin-tier.mjs',
  // t/543: loaded by a workflow-run script (check-code-root-allowlist.mjs), found by the import walk.
  'operations/devops/code-root-allowlist-predicate.mjs',
  // t/543#7: the walker that keeps this list honest. Weakening it would let new drift pass the test
  // unnoticed, so a change to it needs the same second reader.
  'operations/devops/gate-path-walk.mjs',
  // t/9 (Security p/278#9 condition 5): the daily scheduled sweep deletes worktrees unattended, so the
  // sweep and its wrapper need the same second reader as the merge gates.
  'operations/devops/sweep-landed-worktrees.sh',
  'operations/devops/run-worktree-sweep.mjs',
  // t/3549: decides which worktrees the sweep must not remove.
  'operations/devops/worktree-keep.mjs',
  'operations/devops/worktree-links.mjs', // t/3544: removes links just before the sweep removes a worktree
  'operations/devops/sweep-idle-worktrees.mjs', // holds the keep-list reader worktree-keep.mjs uses
  'operations/devops/worktree-owner-core.mjs', // loaded by sweep-idle-worktrees.mjs
  'operations/devops/worktree-keep.json', // the keep list: dropping a line lets the unattended sweeps delete that worktree
];

// Every operations/devops script that a required-check workflow runs or loads (ci.yml,
// joint-gv-guard.yml, consult-hold-guard.yml, codeql.yml, t1-approval-guard.yml, tier-check.yml,
// merge-approval.yml).
// A PR that edits one of these changes what its own required check runs. Kept current by
// gate-file-change.test.mjs, which walks those workflows and fails on a script missing here.
export const WORKFLOW_RUN_SCRIPTS = [
  'operations/devops/approval-carry-over.mjs',   // t/2058: stamp carry-over (merge-approval.yml loads it; enqueue-pr and the sweeps import it): it decides which approvals count at the head
  'operations/devops/AgentAppToken.psm1',
  'operations/devops/DataRepoHooksVerdict.ps1',
  'operations/devops/FlakeVerdict.ps1',
  'operations/devops/topic-wrapper-row.mjs',   // t/2069: the topic-wrapper row, loaded by camp-literal-report.mjs (listed because the t/543 test requires every file a protected script loads; it decides no verdict)
  'operations/devops/camp-literal-baseline-total.mjs',   // t/2085: the TypeScript baseline's total, loaded by camp-literal-report.mjs (listed for the same reason: the t/543 test requires every file a protected script loads)
  'operations/devops/camp-literal-report.mjs',   // t/1956: ci.yml's camp-literal-report job (counting mode, never fails, not a required context); listed because the test requires every operations/devops script ci.yml runs, not because it decides a verdict
  'operations/devops/fold-checks-verdict.mjs',   // t/704: the last step of ci.yml's fast-checks and advisory-checks (the per-check table and verdict)
  'operations/devops/GateVerdict.ps1',
  'operations/devops/Get-BicepBaseEnv.ps1',
  'operations/devops/Get-PesterExcludePaths.ps1',
  'operations/devops/Get-TestPowerShellAbnormalEndVerdict.ps1',
  'operations/devops/Invoke-ContainerSmoke.ps1', // t/611: decides test-container's container-smoke step
  'operations/devops/Invoke-PrePushPsLint.ps1', // t/859: Verify-Config dot-sources it for Get-CiPesterVersion
  'operations/devops/ShardBalancer.ps1',
  'operations/devops/Test-BicepAcaResourcePairs.ps1',
  'operations/devops/Test-BicepEnvDrift.ps1',
  'operations/devops/Test-CitationLinkIntegrityFixtureCI.ps1',
  'operations/devops/Test-ContainerVarIsolation.ps1',
  'operations/devops/Test-EnvBicepWiring.ps1',
  'operations/devops/Test-InMemoryJobStoreScaleGuard.ps1',
  'operations/devops/azure/Test-BicepExpressionLength.ps1',
  'operations/devops/check-action-pin-resolution.mjs',
  'operations/devops/check-code-root-allowlist.mjs',
  'operations/devops/check-dockerfile-store-mounts.mjs',
  'operations/devops/check-merge-queue-liveness.sh',
  'operations/devops/check-vitest-shard-blobs.sh',
  'operations/devops/ci-merge-group-base.sh',
  'operations/devops/ci-merge-group-scope.sh',
  'operations/devops/ci-shared-input-coverage-predicate.mjs',
  'operations/devops/ci-shared-inputs.json',
  'operations/devops/cl-path-check-predicate.mjs',
  'operations/devops/create-coldstore-builder.sh',
  'operations/devops/css-brace-check.mjs',
  'operations/devops/env-var-allowlist.json',
  'operations/devops/gate-verdict.mjs',
  'operations/devops/get-merge-group-prs.sh',
  'operations/devops/guard-pr-read.sh',
  'operations/devops/dequeue-on-changes-request.mjs', // t/3285: takes a PR out of the merge queue on a change request
  'operations/devops/disarm-pr.mjs', // t/3285: its removal and read-back
  'operations/devops/merge-approval-run.mjs',
  'operations/devops/merge-approval-verdict.mjs',
  'operations/devops/packed-extract-gate.mjs', // t/660: run by ci.yml's packed-extract-check job (never-gating)
  'operations/devops/rate-limit-snapshot-step.yml',
  'operations/devops/rate-limit-snapshot-start-step.yml', // t/563
  'operations/devops/run-merge-guard-tests.sh',
  'operations/devops/run-schema-drift.ts',
  'operations/devops/scheduled-workflows.json',
  'operations/devops/staging-keyvault-whatif-guard.mjs', // t/92: run by staging-keyvault.yml
  // t/92 (SO p/44#102): the template staging-keyvault.yml applies. It grants Key Vault Secrets Officer, so an
  // edit (another principal, another scope) needs the same second reader as the workflow itself.
  'deploy/azure/staging-keyvault.bicep',

  // t/627 (SO p/44#104): staging-data-account.yml applies this template and decides with this guard. Like
  // staging-keyvault.bicep (t/92), an unreviewed edit must not change what the staging deploy creates.
  'deploy/azure/staging-data-account.bicep',
  'operations/devops/staging-data-account-whatif-guard.mjs',
  'operations/devops/test-check-merge-queue-liveness-headgreen.sh',
  'operations/devops/test-check-merge-queue-liveness-lookup-failure.sh',
  'operations/devops/test-check-vitest-shard-blobs.sh',
  'operations/devops/test-get-merge-group-prs-ejected.sh',
  'operations/devops/test-get-merge-group-prs-f4.sh',
  'operations/devops/test-get-merge-group-prs-ratelimit.sh',
  'operations/devops/test-verify-deploy-ci.sh', // t/591
  'operations/devops/verify-deploy-ci.sh', // t/591: the prod deploy preflight's CI check (deploy-azure.yml runs it)
  'operations/devops/test-powershell-shard-durations.json',
];

// Directory prefixes that count in full. `.github/ci/` holds data the gates load
// (required-contexts.json, tier-paths.json, the allowlists); `.github/scripts/` the check scripts
// ci.yml runs; `.github/codeql/` the CodeQL query and path config (t/543).
// t/559 follow-up (Security p/131#116): files that change what `pnpm install` does inside every required check. `.pnpmfile.cjs` is code
// pnpm executes at install; `.npmrc` sets the registry, script handling and linker. Protected at ANY depth (pnpm reads them per
// project directory), not only at the root.
export const INSTALL_BEHAVIOUR_BASENAMES = ['.npmrc', '.pnpmfile.cjs', 'pnpmfile.cjs'];

export const GATE_PREFIXES = ['.github/workflows/', '.github/actions/', '.github/ci/', '.github/scripts/', '.github/codeql/'];

// t/543 (agreed boundary, TL + Security, t/543#6): outside operations/devops and .github, protect
// what decides or can change a required-check workflow's verdict WITHOUT product code changing:
// gate, verdict and predicate scripts and what they load, test-selection and exclusion config,
// lint rules and allowlist/threshold config. Not product code, not its tests (CODE_UNDER_TEST).
// Kept current by gate-file-change.test.mjs: a file a workflow names, or a protected script loads,
// that is in neither list fails that test by name.
export const VERDICT_SCRIPTS = [
  // Check scripts the required-check workflows run.
  'scripts/check-quality-gates.sh', // ci.yml quality-gates job: compares counts to quality-gates.json
  'scripts/check-doc-claims.sh', // ci.yml doc-claims step: checks doc-claims.json against the docs
  'scripts/check-agents-md-budget.mjs', // ci.yml AGENTS.md instruction-budget check
  'scripts/run-agents-md-budget-tests.sh', // ci.yml: selects and runs the budget checker's own tests
  'scripts/check-commit-hygiene.sh', // ci.yml commit-hygiene check
  'scripts/validate-schemas.mjs', // ci.yml schema job: validates the taxonomy against its schemas
  'lib/topic/documentCheck.ts', // t/2132: the topic checks scripts/validate-schemas.mjs imports; it decides that script's violation counts (TL p/9#1802), and has no imports of its own
  'scripts/ci-audit-build-paths.mjs', // ci.yml build-path dependency coverage check
  'scripts/Verify-Config.ps1', // ci.yml verify-config job; its $PesterGates/$VitestGates lists select the gate tests
  'scripts/CalibrationEpochCheck.ps1', // run by Verify-Config.ps1 (warn-only lane)
  'taxonomy-editor/scripts/check-contrast.sh', // ci.yml contrast gate wrapper
  'taxonomy-editor/scripts/check-renderer-tsc.sh', // ci.yml renderer tsc error-ceiling gate
  'lib/brief/schemas/check-version-bump.mjs', // ci.yml schema version-bump check (block mode)
  'lib/embeddings/onnx-equivalence-check.mjs', // ci.yml embedding-onnx-equivalence harness and verdict (required)
  'lib/eslint-rules/generate-complexity-baseline.mjs', // ci.yml complexity-budget drift check (--drift-check)
  'lib/eslint-rules/shared-checkout-guard.mjs', // t/1668: loaded by the complexity baseline generator; refuses a write from the shared checkout
  'research/comp-linguist/analyses/embedding-drift-gate/check_composition_drift.py', // ci.yml embedding drift gate
  // t/543#7: the PowerShell complexity steps call this cmdlet to compute their verdict. Reached through
  // the AITriad module, so neither walk sees it; listed by hand.
  'scripts/AITriad/Public/Test-ComplexityBudget.ps1',
  // t/611 (SO p/273#12): ci.yml test-container's container smoke runs these phase functions from the PR's
  // own tree (through operations/devops/Invoke-ContainerSmoke.ps1, which imports the module), so a PR
  // could loosen a phase and lock a route in one change. Reached through the module; listed by hand.
  'scripts/AITriad/Private/TaxEditorSmokeTestPhases.ps1',
  // Defines the deploy smoke's OverallPass, which the container smoke's gate is pinned to.
  'scripts/AITriad/Public/Invoke-TaxEditorSmokeTest.ps1',
  // The verdict helpers those phases call (SO p/273#14): the DataPresence verdict, and the Health and
  // Endpoint checks whose callers include the rollback gates. Loosening one could hide a locked route.
  // RECORDED RESIDUAL, deliberately unprotected: scripts/AITriad/Private/Invoke-RemoteCheck.ps1 is the
  // shared HTTP transport (~70 callers); a change there shows everywhere, so it is not listed.
  'scripts/AITriad/Private/Test-DataPresenceAssertion.ps1',
  'scripts/AITriad/Public/Test-TaxEditorHealth.ps1',
  'scripts/AITriad/Public/Test-TaxEditorEndpoints.ps1',
  // t/543 (Security p/131#48): its `test` block chooses which taxonomy-editor and lib tests the
  // required vitest run executes. Same class as summary-viewer/vitest.config.ts; read by default name.
  'taxonomy-editor/vite.config.ts',
  // Modules those scripts load (found by the import walk).
  'taxonomy-editor/scripts/check-contrast.mjs', // the contrast checker check-contrast.sh runs
  'taxonomy-editor/scripts/contrast-gate.mjs', // the contrast verdict predicate check-contrast.sh runs
  'taxonomy-editor/scripts/check-px-font-size.mjs', // the px font-size checker ci.yml's contrast-check job runs with --max 0 (t/932)
  'taxonomy-editor/scripts/packed-window-check.mjs', // t/3153: decides the verdict of ci.yml's packed window check step
  'lib/schema/checkSchemaDrift.ts', // schema-drift predicate, loaded only by operations/devops/run-schema-drift.ts
  'lib/schema/extractors.ts', // schema-drift field extractors, loaded only by the drift check
  'lib/schema/promptWriterGuard.ts', // schema-drift prompt-writer guard, loaded only by the drift check
  'scripts/AITriad/Private/New-ActionableError.ps1', // dot-sourced by operations/devops/GateVerdict.ps1; shared with the product module
  // ESLint rules the lint jobs and the complexity drift check load.
  'lib/eslint-rules/complexity-budget.js', // complexity ratchet rule
  'lib/eslint-rules/complexity-budget-predicate.js', // complexity ratchet predicate
  'lib/eslint-rules/no-actionable-error-message-nesting.js', // lint rule
  'lib/eslint-rules/no-bare-throw.js', // lint rule
  'lib/eslint-rules/require-flight-recorder-in-catch.js', // lint rule
  'lib/eslint-rules/require-warn-on-degraded-catch-return.js', // lint rule
  'lib/eslint-rules/require-windows-hide.js', // lint rule
  'lib/eslint-rules/require-windows-hide-disable-reason.js', // lint rule
  'taxonomy-editor/eslint-rules/no-data-root-write.js', // lint rule
  'taxonomy-editor/eslint-rules/no-inline-style.js', // lint rule
  'taxonomy-editor/eslint-rules/no-raw-data-root-read.js', // lint rule
  'taxonomy-editor/eslint-rules/no-unmanaged-module-resources.js', // lint rule
  'taxonomy-editor/eslint-rules/no-scroll-ancestors.js', // lint rule
  // Lint baselines (per-file allowlists). Read by path string from the ESLint configs and the
  // PowerShell complexity steps, so the import walk does not see them; listed by hand.
  'lib/eslint-rules/complexity-baseline.json', // taxonomy-editor complexity-budget baseline
  'lib/eslint-rules/lib-complexity-baseline.json', // lib complexity-budget baseline
  'lib/eslint-rules/camp-literal-baseline.json', // t/2815#8 (Lead decision, TL ruling t/2815#5 names it a gate file): the camp-literal per-file baseline read by the camp-literal report and its generator; a change moves what the camp-literal check counts as allowed, so it needs the same second reader as the other lint baselines
  'tests/baselines/camp-literals.json', // t/3266 (TL p/471#467): the PowerShell camp-literal per-file baseline; raising it with the code would pass the test, so it needs the same second reader as the TypeScript one
  'tests/Measure-CampLiteral.Tests.ps1', // t/3266 (TL p/471#467): the test that compares a fresh count with that baseline, so it decides the verdict
  'scripts/Measure-CampLiteral.ps1', // t/3266: produces the count that test compares, so changing it can change the verdict
  'lib/eslint-rules/bare-throw-baseline.json', // no-bare-throw baseline (lib and taxonomy-editor)
  'workflow-app/complexity-baseline.json', // workflow-app complexity-budget baseline
  'taxonomy-editor/eslint-rules/scroll-ancestors-baseline.json', // no-scroll-ancestors baseline
  'summary-viewer/complexity-baseline.json', // summary-viewer complexity-budget baseline
  'scripts/complexity-baseline.json', // PowerShell complexity budget baseline, scripts/ (warn-first)
  'operations/complexity-baseline.json', // PowerShell complexity budget baseline, operations/ (warn-first)
  // Threshold and allowlist data those scripts read. The import walk does not follow data reads,
  // so these are listed by hand.
  'quality-gates.json', // ceilings for check-quality-gates.sh, check-renderer-tsc.sh and check-contrast.sh
  'doc-claims.json', // the claims check-doc-claims.sh verifies
  'docs/agent-instruction-budgets.json', // the budgets check-agents-md-budget.mjs enforces
  // Lint and test-selection config that `pnpm run lint`, `pnpm run test` and vitest read by default
  // name. No workflow names them, so neither walk can see them; listed by hand.
  'lib/eslint.config.mjs', // ci.yml lib-lint (pnpm run lint in lib/)
  'summary-viewer/eslint.config.mjs', // ci.yml lint matrix (matrix.app)
  'workflow-app/eslint.config.mjs', // ci.yml lint matrix (matrix.app)
  'taxonomy-editor/eslint.config.mjs', // ci.yml lint matrix (matrix.app)
  'summary-viewer/vitest.config.ts', // test include/exclude for the summary-viewer vitest run
  'workflow-app/vitest.config.mts', // test include/exclude for the workflow-app vitest run
  'taxonomy-editor/smoke/playwright.config.mjs', // render-smoke's Playwright config: its testIgnore decides which specs BLOCK ci-gate (t/2177 S3-4: topic-pages is ignored there until promoted), so a change can flip a check verdict without product code changing (t/543 rule; DevOps Lead decision p/233#1747)
];

// t/543: repo files the required-check workflows name, or protected scripts load, that are product
// code, product config or tests of it. Deliberately NOT protected: a PR that changes them is
// checked by the gates, it does not change what the gates decide. Listed so the test can tell
// "deliberately unprotected" from "forgotten". "Lead decision" marks a borderline call made deliberately (t/543#7); each is a stated limit.
export const CODE_UNDER_TEST = [
  'taxonomy-editor/scripts/vite-asset-inline.ts', // t/943: font inlining only; decides no check verdict (loaded by vite.config.ts)
  'lib/extraction/packed-extract-check.cjs', // t/660: Shared Lib's test of product code, run by the never-gating packed-extract-check job; MOVE to the protected list in the change that adds the job to ci-gate's needs
  'operations/devops/refactorer/packets.test.mjs', // t/1074: tests of the refactorer packet tool, run by ci.yml gate-self-health; the tool decides no check verdict
  'operations/devops/refactorer/verify.test.mjs', // t/1074: tests of the refactorer verify tool, run by ci.yml gate-self-health; the tool decides no check verdict
  'operations/devops/refactorer/mutation.test.mjs', // t/1095: tests of the refactorer mutation check, run by ci.yml gate-self-health; the tool decides no check verdict
  'deploy/azure/runner/function/github-webhook.test.mjs', // t/2834: regression tests of the runner webhook handler (product code under deploy/azure/runner), run by ci.yml gate-self-health through node --test; the verdict is node's exit code, which the workflow step decides, so the test decides no check verdict (the workflow edit is protected)
  // Product config and data named in ci.yml path filters (what a change triggers) or read by checks.
  '.aitriad.json', // product data-root config; schema/container filters
  '.dockerignore', // container build context; container filter
  'ai-models.json', // product model registry; the subject of the config gates
  'ai-usages.json', // product usage registry; debate/container filters
  'CHANGELOG.md', // product doc copied into the image; container filter
  'AGENTS.md', // instruction doc; the subject of the AGENTS.md budget check, linked in guard messages
  'REPO_MAP.md', // generated doc; the subject of the warn-only REPO_MAP drift step
  'docs/agent-pr-approval.md', // doc linked from tier-check's PR comment text
  'docs/lessons/INDEX.md', // generated doc; the subject of the lessons-index freshness step
  'research/comp-linguist/docs/metric-provenance-register.md', // doc read by CalibrationEpochCheck (warn-only)
  'lib/debate/soul-docs/pov-tags.json', // product registry; the subject of the pov-tags scan step
  'Dockerfile', // dev image; Trivy scan subject
  'taxonomy-editor/Dockerfile', // prod image; container build and Trivy scan subject
  'deploy/azure/Dockerfile.base', // base image; container build and Trivy scan subject
  'deploy/azure/main.bicep', // infra; the subject of the bicep checks
  'deploy/azure/infra-monitoring.bicep', // infra: the alert rules and action group main.bicep calls as a module (t/75); the subject of the alert checks
  'pnpm-lock.yaml', // dependency lockfile; electron/lib/container filters
  'pnpm-workspace.yaml', // workspace and overrides; the subject of the lockfile-overrides check
  'taxonomy-editor/pnpm-lock.yaml', // dependency lockfile; the subject of the lockfile-overrides check
  'scripts/requirements.txt', // python dependencies of product scripts
  'scripts/embed_model_pins.json', // product embedding model pins
  'scripts/embed_model_pins.py', // product embedding model loader
  'scripts/embed_taxonomy.py', // product embedding script; imported by check_composition_drift.py
  'package.json', // Lead decision (t/543#7): unprotected; its scripts block decides what `pnpm run lint/test` runs (test selection), but it is also the product dependency manifest
  'taxonomy-editor/package.json', // Lead decision (t/543#7): unprotected; as package.json (scripts block decides what lint/test runs; also product dependencies)
  'lib/debate/tsconfig.json', // Lead decision (t/543#7): unprotected; compiler config for the lib/debate tsc check; strictness or include can change the verdict, but it is also product build config
  // Product code named in ci.yml (filters, or run as the thing under test).
  'build/AITriad/AITriad.psd1', // module build output, checked by Test-ModuleManifest
  'scripts/Build-Module.ps1', // product module build
  'scripts/AITriad/AITriad.psd1', // product PowerShell module manifest
  'scripts/AITriad/AITriad.psm1', // product PowerShell module; imported by Test-CitationLinkIntegrityFixtureCI.ps1 to run the cmdlet under test
  'scripts/AITriad/Public/Test-CitationLinkIntegrity.ps1', // product cmdlet; citation-link-ci filter
  'scripts/AITriad/Public/Build-NodeSourceIndex.ps1', // product cmdlet; citation-link-ci filter
  'scripts/AITriad/Private/Get-SummariesInputHash.ps1', // product helper; citation-link-ci filter
  'scripts/AITriad/Private/Compare-NodeSourceIndexKeySet.ps1', // product helper; citation-link-ci filter
  'scripts/AITriad/Private/Get-NodeSourceIndexLink.ps1', // product helper; citation-link-ci filter
  'lib/ai-client/cache-pricing-cli.ts', // product CLI; verify-config filter (warn-only lane)
  'lib/ai-client/registry.ts', // product model registry code; verify-config filter
  'lib/debate/schemas.ts', // product Zod schemas; the subject of the schema-drift check
  'lib/debate/cli.ts', // product debate CLI, run for the golden evals
  'lib/schema/pov-tags-cli.ts', // Lead decision (t/543#7): unprotected; product CLI run in --scan-data mode as the pov-tags check; the product code path, not a separate gate
  'lib/topic/browser.ts', // t/1968, Shared Lib p/312#24: product code, the topic checks scripts/validate-schemas.mjs (a gate file) imports via lib/topic/documentCheck.ts; unprotected, the gates judge a change to it. documentCheck.ts itself is protected (VERDICT_SCRIPTS, t/2132)
  'evals/run.mjs', // structural evals of product output (continue-on-error)
  'taxonomy-editor/src/server/briefExportJobs.ts', // product server code; powershell filter
  'taxonomy-editor/src/server/storage/topicBlobKinds.ts', // product server code; powershell filter (t/2182)
  'taxonomy-editor/src/server/storage/siteStateStore.ts', // product server code; powershell filter (t/2565)
  'taxonomy-editor/src/renderer/hooks/useDebateStore/shared/modelConfig.ts', // product code; debate filter
  'research/comp-linguist/scripts/reconcile_grounding.py', // product reconciler, run with its own --selftest
  'deploy/azure/smoke-healthz.sh', // readiness smoke test of the product image
  'taxonomy-editor/smoke/topic-pages.smoke.mjs', // t/2177 S3-4: a Playwright spec of the product's topic pages, run by a non-blocking ci.yml step; whether it blocks is decided by playwright.config.mjs (protected), not by this file
  'scripts/build-lessons-index.mjs', // doc generator; its output is diffed by a warn-only step
  // Tests of product code (named in the verify-config filter or run directly).
  'scripts/build-lessons-index.test.mjs', // test of the lessons-index generator
  'taxonomy-editor/scripts/check-contrast.test.mjs', // self-test of check-contrast.mjs (the checker is protected)
  'taxonomy-editor/scripts/check-px-font-size.test.mjs', // self-test of check-px-font-size.mjs (the checker is protected; t/932)
  'tests/FlakeVerdict.Tests.ps1', // test of operations/devops/FlakeVerdict.ps1
  'tests/OutletKeySetVerdict.Tests.ps1', // test of operations/devops/OutletKeySetVerdict.ps1 on synthetic fixtures
  'tests/Test-AIModelsConfig.Tests.ps1', // Lead decision (t/543#7): unprotected; Pester test of ai-models.json, also a Verify-Config gate over committed config
  'tests/ModelLiteralLint.Tests.ps1', // Lead decision (t/543#7): unprotected; Pester lint over product source (model-id literals); a lint written as a test
  'tests/OutletsKeySetGate.Tests.ps1', // Lead decision (t/543#7): unprotected; Pester parity gate over real repo files; a gate written as a test
  'tests/AIBackendProfiles.Completeness.Tests.ps1', // Lead decision (t/543#7): unprotected; Pester completeness gate over product config; a gate written as a test
  'lib/ai-config/modelLiteralLint.test.ts', // Lead decision (t/543#7): unprotected; vitest lint over product source (model-id literals); a lint written as a test
  'lib/ai-config/modelLiteralLint.conformance.test.ts', // Lead decision (t/543#7): unprotected; conformance corpus test shared with the PS lint
  'lib/oped/__tests__/outletsKeySetGate.test.ts', // Lead decision (t/543#7): unprotected; vitest parity gate over real repo files; a gate written as a test
  'lib/debate/__tests__/configInvariant.test.ts', // test of product config invariants
  'lib/electron-shared/modelDiscovery.test.ts', // test of product model discovery
  'taxonomy-editor/src/server/__tests__/keysValidation.test.ts', // test of product key validation
  'taxonomy-editor/src/main/__tests__/modelConfigCache.test.ts', // test of product model config cache
  'taxonomy-editor/src/renderer/hooks/useTaxonomyStore/slices/__tests__/registryCompleteness.test.ts', // test of product registry
  // Unit tests of operations/devops gate scripts. The scripts are protected; their tests are reviewed as code.
  'operations/devops/actions-cache-budget.test.mjs', // test of actions-cache-budget.mjs
  'operations/devops/record-base-ref-retry.test.mjs', // t/238: unit test of the record-base-ref retry; reviewed as code
  'operations/devops/cancel-superseded-runs.test.mjs', // test of cancel-superseded-runs
  'operations/devops/check-action-pin-resolution.test.mjs', // test of check-action-pin-resolution.mjs
  'operations/devops/check-dockerfile-store-mounts.test.mjs', // test of check-dockerfile-store-mounts.mjs
  'operations/devops/ci-filter-coverage.test.mjs', // drift test of ci.yml's changes filters (ci.yml is protected)
  'operations/devops/ci-merge-group-scope.test.mjs', // test of ci-merge-group-scope.sh
  'operations/devops/ci-shared-input-coverage-workflow.test.mjs', // test of a ci.yml step script (ci.yml is protected)
  'operations/devops/code-root-allowlist-predicate.test.mjs', // test of check-code-root-allowlist
  'operations/devops/collect-flake-heal-runs.test.mjs', // test of collect-flake-heal-runs
  'operations/devops/comment-filter-workflow.test.mjs', // test of the guard workflows' comment filters
  'operations/devops/dependabot-docker-gate.test.mjs', // test of dependabot-docker-gate.mjs
  'operations/devops/dependabot-enqueue-sweep.test.mjs', // test of dependabot-enqueue-sweep.mjs
  'operations/devops/docker/base-pin-cves.test.mjs', // test of base-pin-cves.mjs, the drift issue-vs-PR routing (t/605)
  'operations/devops/docker/base-pin-drift.test.mjs', // test of base-pin-drift.mjs, the runtime pin drift check (t/255)
  'operations/devops/docker/node-pin-parity.test.mjs', // test of node-pin-parity.mjs, the node builder-stage digest parity check (t/2122)
  'operations/devops/docker/docker-digest-only.test.mjs', // test of the Docker digest pinning rule
  'operations/devops/docker/frontend-pin-drift.test.mjs', // test of frontend-pin-drift.mjs, the Dockerfile frontend digest check (t/3210)
  'operations/devops/ejected-batch.test.mjs', // test of ejected-batch.mjs
  'operations/devops/enqueue-pr.test.mjs', // test of enqueue-pr.mjs
  'operations/devops/pack-git-policy.test.mjs', // test of the topic-pack git policy data (lib/topic/pack-git-policy.json), a product contract two readers apply (t/3159)
  'operations/devops/flake-heal-tripwire.test.mjs', // test of flake-heal-tripwire.mjs
  'operations/devops/gate-verdict.test.mjs', // test of gate-verdict.mjs
  'operations/devops/gh-budget.test.mjs', // test of gh-budget
  'operations/devops/topic-pack/topic-check.test.mjs', // t/3301: test of the topic repositories' workflow template
  'operations/devops/github-retry-workflow.test.mjs', // test of github-retry wiring in workflows
  'operations/devops/github-retry.test.mjs', // test of github-retry.mjs
  'operations/devops/guard-pr-read.test.mjs', // test of guard-pr-read.sh
  'operations/devops/live-pr-state.test.mjs', // test of live-pr-state.mjs
  'operations/devops/my-prs.test.mjs', // test of my-prs
  'operations/devops/merge-queue-dequeue-alert.test.mjs', // t/3336: test of the dequeue alert's issue text
  'operations/devops/pr-contexts.test.mjs', // test of pr-contexts.mjs
  'operations/devops/pr-triage-activity.test.mjs', // test of pr-triage-activity
  'operations/devops/pr-volume-metric.test.mjs', // test of pr-volume-metric
  'operations/devops/precommit-hint-guard-parity.test.mjs', // parity test of the pre-commit hint and the worktree guard
  'operations/devops/rate-limit-snapshot-step.test.mjs', // test of rate-limit-snapshot-step.yml
  'operations/devops/role-review-verdicts.test.mjs', // test of role-review-verdicts.mjs
  'operations/devops/scheduled-workflow-health.test.mjs', // test of scheduled-workflow-health.mjs
  'operations/devops/staging-keyvault-whatif-guard.test.mjs', // test of staging-keyvault-whatif-guard (t/92)
  'operations/devops/azure/staging-role-drift.test.mjs', // test of staging-role-drift.mjs, run in PR CI since t/2135

  'operations/devops/staging-data-account-whatif-guard.test.mjs', // test of staging-data-account-whatif-guard (t/627)
  'operations/devops/sweep-landed-worktrees.test.mjs', // test of sweep-landed-worktrees.sh (t/9)
  'operations/devops/run-worktree-sweep.test.mjs', // test of run-worktree-sweep.mjs (t/9)
  'operations/devops/remote-branch-report.mjs', // report-only remote-branch pass the daily sweep loads (t/718): decides no verdict, deletes nothing
  'operations/devops/remote-branch-report.test.mjs', // test of remote-branch-report.mjs (t/718)
  'operations/devops/stuck-pr-classifier.test.mjs', // test of stuck-pr-classifier
  'operations/devops/t0-enqueue-sweep.test.mjs', // test of t0-enqueue-sweep.mjs
  'operations/devops/t0-rule-order.test.mjs', // rule-order test of t0-enqueue-sweep.mjs
  'operations/devops/t1-approval-guard-predicate.test.mjs', // test of t1-approval-guard-predicate.mjs
  'operations/devops/runner-webhook-guard.test.mjs', // t/2834: test of runner-webhook-guard.mjs (the guard predicate), run by ci.yml's runner webhook job; the predicate decides the verdict, the test verifies it
  'operations/devops/t1-approval-guard-workflow.test.mjs', // test of t1-approval-guard.yml wiring
  'operations/devops/t1-enqueue-sweep.test.mjs', // test of t1-enqueue-sweep.mjs
  'operations/devops/tier-check-predicate.test.mjs', // test of tier-check-predicate.mjs
  'operations/devops/tier-check-workflow.test.mjs', // test of tier-check.yml wiring
];

// GitHub's "list pull request files" returns at most this many files. At or above it the list
// may be cut short, so it is treated as unreadable.
export const PR_FILES_API_CAP = 3000;

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** PURE. True when a repo-relative path is a workflow, a composite action, gate data or a script under .github, or a gate or verdict script. */
export function isGateFile(path) {
  if (typeof path !== 'string' || !path) return false;
  const p = path.replace(/\\/g, '/').replace(/^\.\//, '');
  return GATE_PREFIXES.some((pre) => p.startsWith(pre)) || GATE_SCRIPTS.includes(p) || WORKFLOW_RUN_SCRIPTS.includes(p) ||
    VERDICT_SCRIPTS.includes(p) || INSTALL_BEHAVIOUR_BASENAMES.includes(p.slice(p.lastIndexOf('/') + 1));
}

/**
 * PURE. Decides from what the shims read.
 *   files:    { paths: string[] | null, expectedCount: number | null }   (null paths = unreadable)
 *   override: null (no flag given) or { review: object | null }          (null review = unreadable)
 * Returns { allow, reason, gateFiles, detail }:
 *   'no_gate_files'            allow  -- nothing to do
 *   'files_unreadable'         refuse -- the change list could not be read, or may be cut short
 *   'gate_files_no_override'   refuse -- gate files changed and no review was named
 *   'override_unreadable'      refuse -- the named review could not be read
 *   'override_invalid'         refuse -- the named review does not qualify (detail says why)
 *   'gate_files_overridden'    allow  -- a qualifying review at this head was named
 */
export function gateFileChangeVerdict({ files, headSha, override, reviewerLogin = REVIEWER_APP_REST_LOGIN, scriptsPaths = [] }) {
  const paths = files?.paths;
  if (!Array.isArray(paths)) return { allow: false, reason: 'files_unreadable', gateFiles: [], detail: 'the list of changed files could not be read' };
  if (paths.length >= PR_FILES_API_CAP) {
    return { allow: false, reason: 'files_unreadable', gateFiles: [], detail: `the PR changes ${paths.length} or more files, more than the API lists` };
  }
  if (!Number.isInteger(files.expectedCount) || files.expectedCount !== files.listedCount) {
    return { allow: false, reason: 'files_unreadable', gateFiles: [], detail: `the API listed ${files.listedCount} changed file(s) but the PR reports ${files.expectedCount}` };
  }
  // t/559: a package.json whose `scripts` block changed (or could not be read, or parsed) at base or head is a gate change too:
  // `scripts` decide what `pnpm run lint/test` runs inside required checks. Computed by scriptsGatePaths from the two reads.
  const gateFiles = [...new Set([...paths.filter(isGateFile), ...scriptsPaths])].sort();
  if (gateFiles.length === 0) return { allow: true, reason: 'no_gate_files', gateFiles, detail: null };
  if (!override) return { allow: false, reason: 'gate_files_no_override', gateFiles, detail: null };
  const r = override.review;
  if (!r || typeof r !== 'object') return { allow: false, reason: 'override_unreadable', gateFiles, detail: 'the named review could not be read' };
  const why = [];
  if (r.user?.login !== reviewerLogin) why.push(`it is from ${r.user?.login ?? 'an unknown account'}, not the reviewer App`);
  // lint:review-state-ok: one review named by id (--gate-change-review), bound to the head; its role comes from the body
  if (r.state !== 'APPROVED') why.push(`its state is ${r.state ?? 'unknown'}, not APPROVED`);
  if (!headSha || r.commit_id !== headSha) why.push(`it is bound to ${String(r.commit_id).slice(0, 9)}, not the current head ${String(headSha).slice(0, 9)}`);
  const role = /^Approved \(([^)]+)\):/.exec(String(r.body ?? '').trimStart())?.[1] ?? null;
  if (!GATE_CHANGE_APPROVER_ROLES.includes(role)) {
    why.push(`its body does not start with "Approved (${GATE_CHANGE_APPROVER_ROLES.join(')" or "Approved (')}):"`);
  }
  if (why.length) return { allow: false, reason: 'override_invalid', gateFiles, detail: why.join('; ') };
  return { allow: true, reason: 'gate_files_overridden', gateFiles, detail: `review ${r.id} by ${role}`, role };
}

// ── t/559: a change under a package.json `scripts` key is a gate change ─────────────────────────────────────────────
// package.json and taxonomy-editor/package.json stay unprotected as FILES (protecting them would put every dependency bump in
// front of the Tech Lead or Security), but their scripts decide what a required check executes. The caller reads each changed
// package.json at the PR's merge base and at its head; scriptsGatePaths decides from those reads. Dependency-only changes are
// unaffected. Fail closed: a read that failed, or JSON that does not parse, on either side counts as a gate change.
export const PACKAGE_JSON_PATH = /(?:^|\/)package\.json$/;
export const WORKSPACE_YAML_PATH = /(?:^|\/)pnpm-workspace\.yaml$/;
// package.yaml and package.json5 are manifests pnpm also reads. Their scripts are not compared: ANY change to one is a gate change.
export const OTHER_MANIFEST_PATH = /(?:^|\/)package\.(?:yaml|json5)$/;

function canonicalJson(v) {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

const namesOf = (e) => [e?.filename, e?.previous_filename].filter((n) => typeof n === 'string' && n);

/** PURE. The scripts of one side's read: { ok, scripts } (scripts null when there is no file or no scripts key). */
export function scriptsOfRead(read) {
  if (!read || typeof read !== 'object') return { ok: false };
  if (read.missing === true) return { ok: true, scripts: null };
  if (typeof read.text !== 'string') return { ok: false };
  try {
    const j = JSON.parse(read.text);
    if (!j || typeof j !== 'object' || Array.isArray(j)) return { ok: false };
    return { ok: true, scripts: Object.prototype.hasOwnProperty.call(j, 'scripts') ? j.scripts : null };
  } catch {
    return { ok: false };
  }
}

/**
 * PURE. The workspace members of a pnpm-workspace.yaml text: the sorted, unique entries of its top-level `packages:` list
 * ({ ok: true, packages } with packages null when there is no such key). A block or inline list is read; any other shape inside
 * the block is { ok: false } (unreadable counts as a change).
 */
export function workspacePackagesOf(text) {
  if (typeof text !== 'string') return { ok: false };
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const i = lines.findIndex((l) => /^packages\s*:/.test(l));
  if (i < 0) return { ok: true, packages: null };
  const unquote = (x) => x.trim().replace(/^(['"])(.*)\1$/, '$2');
  const rest = lines[i].replace(/^packages\s*:/, '').replace(/\s+#.*$/, '').trim();
  const out = [];
  if (rest.startsWith('[')) {
    if (!rest.endsWith(']')) return { ok: false };
    for (const item of rest.slice(1, -1).split(',')) if (item.trim()) out.push(unquote(item));
  } else if (rest !== '') {
    return { ok: false };
  } else {
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j];
      if (l.trim() === '' || /^\s*#/.test(l)) continue;
      if (/^\S/.test(l)) break;                       // the next top-level key ends the block
      const m = /^\s*-\s+(.+?)\s*(?:\s#.*)?$/.exec(l);
      if (!m) return { ok: false };
      out.push(unquote(m[1]));
    }
  }
  return { ok: true, packages: [...new Set(out)].sort() };
}

/** PURE. Paths of changed package.yaml / package.json5 files (either name of a rename): ANY change to one is a gate change. */
export function immediateManifestPaths(entries) {
  return (entries ?? []).filter((e) => namesOf(e).some((n) => OTHER_MANIFEST_PATH.test(n))).map((e) => e.filename);
}

/** PURE. The files whose content must be read at both sides, as { path, basePath, status, kind }: package.json (scripts) and pnpm-workspace.yaml (packages:). */
export function packageJsonTargets(entries) {
  const out = [];
  for (const e of entries ?? []) {
    const names = namesOf(e);
    const kind = names.some((n) => PACKAGE_JSON_PATH.test(n)) ? 'package.json' : names.some((n) => WORKSPACE_YAML_PATH.test(n)) ? 'workspace' : null;
    if (kind) out.push({ path: e.filename, basePath: e.previous_filename || e.filename, status: e.status, kind });
  }
  return out;
}

/**
 * PURE. A read that came back "missing" (HTTP 404) is only legitimate where the file's status says it can be: a REMOVED file at the
 * head, an ADDED file at the base. Anywhere else a 404 is an error (a just-pushed commit that is not readable yet looks the same
 * as a deleted file, and null-versus-null would read as "no change").
 */
function readForStatus(read, side, status) {
  if (read?.missing !== true) return read;
  const allowed = side === 'head' ? status === 'removed' : status === 'added';
  return allowed ? read : { error: new Error(`a ${side} read of a ${status ?? 'status-less'} file returned 404`) };
}

/** Top-level keys of pnpm-workspace.yaml that may change without review: dependency overrides and catalogs (Dependabot-adjacent, routine security bumps). */
export const WORKSPACE_FREE_KEYS = Object.freeze(['overrides', 'catalog', 'catalogs']);

/**
 * PURE. The reviewable facts of a pnpm-workspace.yaml (Security p/131#116, INVERTED): every top-level key EXCEPT overrides, catalog and
 * catalogs is a fact, so a key pnpm adds tomorrow (patchedDependencies, packageExtensions, dangerouslyAllowAllBuilds, verifyDepsBeforeRun,
 * registry, ignoreScripts, allowBuilds, hooks, pnpmfile...) is covered without being named. \`packages:\` is compared as a sorted,
 * unique member list (order, quotes and comments do not matter); every other gated key is compared as its block text with full-line
 * comments and blank lines removed. A line at column 0 that is not a `key:` (a document marker, a stray list item, a tab) makes the file
 * unrecognised: { ok: false } (fail closed).
 */
export function workspaceFactsOf(text) {
  if (typeof text !== 'string') return { ok: false };
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks = new Map();
  let key = null;
  for (const l of lines) {
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    const m = /^([A-Za-z_][\w.-]*)\s*:(.*)$/.exec(l);
    if (/^\S/.test(l)) {
      if (!m || blocks.has(m[1])) return { ok: false };      // not a key line, or the same key twice
      key = m[1];
      blocks.set(key, [l.trim()]);
    } else {
      if (key === null) return { ok: false };               // indented content before any key
      blocks.get(key).push(l.replace(/\s+$/, ''));
    }
  }
  const fact = {};
  for (const [k, body] of blocks) {
    if (WORKSPACE_FREE_KEYS.includes(k)) continue;
    if (k === 'packages') {
      const w = workspacePackagesOf(body.join('\n'));
      if (!w.ok) return { ok: false };
      fact[k] = w.packages;
    } else {
      fact[k] = body.join('\n');
    }
  }
  return { ok: true, fact };
}

/**
 * PURE (t/806, SO p/136#129). The free blocks of a pnpm-workspace.yaml as a flat map of one entry per override or catalog name:
 * 'overrides:<name>', 'catalog:<name>', 'catalogs:<catalog>:<name>' -> its value (quotes and a trailing comment removed). Only the
 * shapes these blocks really have are read (2-space entries, and one more level under 'catalogs'); anything else in a free block is
 * { ok: false } (fail closed). Other top-level keys are skipped here: workspaceFactsOf already gates them.
 */
export function workspaceFreeEntriesOf(text) {
  if (typeof text !== 'string') return { ok: false };
  const entries = new Map();
  let block = null;
  let catalog = null;
  const unquote = (raw) => {
    let v = raw.trim();
    const q = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(v);
    if (q) return q[2];
    v = v.replace(/\s+#.*$/, '').trim();
    return v;
  };
  const KEY = /^(?:"([^"]+)"|'([^']+)'|([^\s:'"#][^\s:]*))/;
  for (const l of text.replace(/\r\n/g, '\n').split('\n')) {
    if (l.trim() === '' || /^\s*#/.test(l)) continue;
    if (/^\S/.test(l)) {
      const m = /^([A-Za-z_][\w.-]*)\s*:/.exec(l);
      if (!m) return { ok: false };
      block = WORKSPACE_FREE_KEYS.includes(m[1]) ? m[1] : null;
      catalog = null;
      if (block && l.replace(/^[A-Za-z_][\w.-]*\s*:/, '').replace(/\s+#.*$/, '').trim() !== '') return { ok: false };   // an inline value after the key
      continue;
    }
    if (block === null) continue;
    const indent = l.length - l.trimStart().length;
    const body = l.trim();
    const km = KEY.exec(body);
    if (!km) return { ok: false };
    const name = km[1] ?? km[2] ?? km[3];
    const rest = body.slice(km[0].length);
    if (!rest.startsWith(':')) return { ok: false };
    const value = rest.slice(1);
    if (block === 'catalogs') {
      if (indent === 2 && value.replace(/\s+#.*$/, '').trim() === '') { catalog = name; continue; }
      if (indent === 4 && catalog !== null) { entries.set(`catalogs:${catalog}:${name}`, unquote(value)); continue; }
      return { ok: false };
    }
    if (indent !== 2) return { ok: false };
    entries.set(`${block}:${name}`, unquote(value));
  }
  return { ok: true, entries };
}

/**
 * PURE (t/806). overrides, catalog and catalogs stay free in the workspace compare, but a pnpm override can point at a URL, a git spec or an
 * npm: alias, so a forged one could re-point a dependency like t/796's lockfile case. A change under them is free only when EVERY changed or new
 * VALUE is a plain version spec (isVersionSpec: no URL, npm:, git, file:, link:, workspace:, $ref or "-", and a concrete lower bound). A NEW name is
 * judged the same way as a changed one (it passes with a plain version spec) while WORKSPACE_FREE_ALLOW_NEW_NAMES is true; with the switch off a new
 * name is a gate change. Unparseable on either side is not free. Returns { ok, why }.
 *
 * DECIDED (Lead p/233#333, Security p/131#138): WORKSPACE_FREE_ALLOW_NEW_NAMES = true. The backtest of every pnpm-workspace.yaml change since 2026-09-01 shows
 * only 2 of 7 bumps stay free when a new name is gated, and 7 of 7 when a new name with a plain version spec is allowed, so a new name passes when its value is a
 * plain version spec with a concrete lower bound (isVersionSpec). The switch stays so it can be flipped back to "a new name is a review".
 *
 * REMOVAL: a removed entry is free only when the same PR also changes a pnpm-lock.yaml (`allowRemoval`; SO after #5656: the lockfile alone, not any package.json,
 * because a package.json edit is cheap to attach and proves nothing about the override). Every real override removal (0f96a2345, an `undici@>=7.0.0 <7.29.1`
 * selector raise) came with a lockfile change, and a bare removal in an otherwise unrelated PR is a gate change.
 *
 * NOT DETECTED, on purpose: a downgrade of an override to a real, published, vulnerable version (for example `>=1.20.0 <2` to `1.2.0`) passes, because
 * the value is a plain version spec. This is accepted because the same reach already exists free through a `dependencies` edit in package.json (t/776), and
 * a version-content check would need a vulnerability database. The Dependabot exemption and review still see the lockfile that results.
 */
export const WORKSPACE_FREE_ALLOW_NEW_NAMES = true;
export function workspaceFreeValuesOk(baseText, headText, { allowNewNames = WORKSPACE_FREE_ALLOW_NEW_NAMES, allowRemoval = false } = {}) {
  const b = workspaceFreeEntriesOf(baseText);
  const h = workspaceFreeEntriesOf(headText);
  if (!b.ok || !h.ok) return { ok: false, why: 'its overrides, catalog or catalogs block could not be read' };
  if (!allowRemoval) {
    for (const k of b.entries.keys()) if (!h.entries.has(k)) return { ok: false, why: `it removes ${k} without a package.json or pnpm-lock.yaml change in the same PR` };
  }
  for (const [k, v] of h.entries) {
    if (b.entries.get(k) === v) continue;
    if (!b.entries.has(k) && !allowNewNames) return { ok: false, why: `it adds the name ${k}, which the file did not have` };
    if (!isVersionSpec(v)) return { ok: false, why: `it changes ${k} to a value that is not a plain version spec (${String(v).slice(0, 60)})` };
  }
  return { ok: true, why: '' };
}

function factOfRead(read, kind) {
  if (kind === 'workspace') {
    if (read?.missing === true) return { ok: true, fact: null };
    const f = workspaceFactsOf(read?.text);
    return { ...f, text: read?.text };
  }
  const r = scriptsOfRead(read);
  return { ok: r.ok, fact: r.scripts };
}

/**
 * PURE. The paths that are gate changes by manifest rules (t/559): a package.json whose `scripts` changed; ANY changed package.yaml or
 * package.json5; a pnpm-workspace.yaml whose `packages:` list or any top-level key other than overrides/catalog/catalogs changed. `reads` is
 * { base: { [basePath]: read }, head: { [path]: read } } with each read { text } | { missing: true } | { error }. A missing read entry,
 * a read error, unparseable content, or a 404 that the file's status does not allow counts as a change.
 */
export function scriptsGatePaths({ entries, reads }) {
  const out = [...immediateManifestPaths(entries)];
  // t/806: a removed override is free only alongside a pnpm-lock.yaml change (a selector raise always regenerates the lockfile).
  const allowRemoval = (entries ?? []).some((e) => namesOf(e).some((n) => /(^|\/)pnpm-lock\.yaml$/.test(n)));
  for (const t of packageJsonTargets(entries)) {
    const b = factOfRead(readForStatus(reads?.base?.[t.basePath], 'base', t.status), t.kind);
    const h = factOfRead(readForStatus(reads?.head?.[t.path], 'head', t.status), t.kind);
    if (!b.ok || !h.ok || canonicalJson(b.fact) !== canonicalJson(h.fact)) { out.push(t.path); continue; }
    // t/806: the gated keys are equal; a change inside overrides/catalog/catalogs must still be only plain version values of names already present.
    if (t.kind === 'workspace' && b.text !== h.text && typeof b.text === 'string' && typeof h.text === 'string' && !workspaceFreeValuesOk(b.text, h.text, { allowRemoval }).ok) out.push(t.path);
  }
  return [...new Set(out)];
}

/** One side's read through gh: { text } | { missing: true } | { error }. A 404 is a missing file; anything else is an error. */
function readContentAt(repo, path, ref, ghFn) {
  try {
    return { text: ghFn(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${ref}`]) };
  } catch (err) {
    return /404|Not Found/i.test(String(err?.stderr ?? err?.message ?? err)) ? { missing: true } : { error: err };
  }
}

/**
 * Reads what scriptsGatePaths needs through gh (sync). Returns { paths, error }: a failure to find the merge base is an error, and the
 * caller must refuse. When no package.json or pnpm-workspace.yaml changed, nothing is read.
 */
export function fetchScriptsGatePaths(repo, baseRef, headSha, entries, ghFn = gh) {
  const targets = packageJsonTargets(entries);
  const immediate = immediateManifestPaths(entries);
  if (targets.length === 0) return { paths: immediate, error: null };
  try {
    const mergeBase = JSON.parse(ghFn(['api', `repos/${repo}/compare/${encodeURIComponent(baseRef)}...${headSha}`, '--jq', '{sha: .merge_base_commit.sha}'])).sha;
    if (typeof mergeBase !== 'string' || !/^[0-9a-f]{40}$/.test(mergeBase)) throw new Error('no merge base for the compare');
    const reads = { base: {}, head: {} };
    for (const { path, basePath } of targets) {
      reads.base[basePath] = readContentAt(repo, basePath, mergeBase, ghFn);
      reads.head[path] = readContentAt(repo, path, headSha, ghFn);
    }
    return { paths: scriptsGatePaths({ entries, reads }), error: null };
  } catch (err) {
    return { paths: [...new Set([...immediate, ...targets.map((t) => t.path)])], error: err };
  }
}

/**
 * Reads the PR's changed files from the GitHub API (both names of a rename), with the PR's own
 * count for a completeness check. Never throws: a failure returns { paths: null }.
 */
export function fetchChangedFiles(repo, prNumber, ghFn = gh) {
  try {
    const expectedCount = JSON.parse(ghFn(['api', `repos/${repo}/pulls/${prNumber}`, '--jq', '{changed_files}'])).changed_files;
    const out = ghFn(['api', '--paginate', `repos/${repo}/pulls/${prNumber}/files?per_page=100`, '--jq', '.[] | [.filename, (.previous_filename // ""), (.status // "")] | @json']);
    const rows = out.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
    const paths = rows.flatMap(([name, prev]) => (prev ? [name, prev] : [name]));
    return { paths, entries: rows.map(([filename, prev, status]) => ({ filename, previous_filename: prev || undefined, status: status || undefined })), listedCount: rows.length, expectedCount, error: null };
  } catch (err) {
    return { paths: null, listedCount: null, expectedCount: null, error: err };
  }
}

/** Reads one review by id from the GitHub API. Never throws: a failure returns { review: null }. */
export function fetchReview(repo, prNumber, reviewId, ghFn = gh) {
  if (!/^[1-9]\d{0,18}$/.test(String(reviewId))) return { review: null, error: new Error('the review id is not a number') };
  try {
    return { review: JSON.parse(ghFn(['api', `repos/${repo}/pulls/${prNumber}/reviews/${reviewId}`])), error: null };
  } catch (err) {
    return { review: null, error: err };
  }
}

// ── t/2864: find the gate-change review at the head when none is named ──────────────────────────────────────────────
/** Every page of the PR's reviews and comments. An unreadable or odd answer is an error, never an empty list. */
// An entry missing a field a verdict depends on could hide a block, so one such entry makes the whole list unreadable (DevOps Lead on #8482).
// A PENDING review is an unsent draft: GitHub gives it no date, and it carries no verdict.
const REVIEW_STATES = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED', 'PENDING'];
// GitHub's CommentAuthorAssociation values. Any other value cannot be classed as able or unable to block, so it is unreadable.
const AUTHOR_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'FIRST_TIMER', 'FIRST_TIME_CONTRIBUTOR', 'MANNEQUIN', 'NONE'];
const text = (v) => typeof v === 'string' && v !== '';
const dated = (v) => text(v) && !Number.isNaN(Date.parse(v));
const reviewReadable = (r) => text(r.user?.login) && REVIEW_STATES.includes(r.state) && (r.body == null || typeof r.body === 'string')
  && (r.state === 'PENDING' || (AUTHOR_ASSOCIATIONS.includes(r.author_association) && text(r.commit_id) && dated(r.submitted_at)));
const commentReadable = (c) => text(c.user?.login) && typeof c.body === 'string' && dated(c.created_at) && (c.updated_at == null || dated(c.updated_at));

export function fetchGateReviewInputs(repo, prNumber, ghFn = gh) {
  const all = (path, readable) => {
    const pages = JSON.parse(ghFn(['api', '--paginate', '--slurp', path]));
    if (!Array.isArray(pages) || !pages.every((p) => Array.isArray(p) && p.every((x) => x && typeof x === 'object'))) throw new Error(`${path} did not return a list of pages`);
    const entries = pages.flat();
    const bad = entries.findIndex((x) => !readable(x));
    if (bad >= 0) throw new Error(`${path} entry ${bad + 1} (id ${entries[bad].id ?? 'none'}) is missing a field the verdict needs`);
    return entries;
  };
  try {
    return { reviews: all(`repos/${repo}/pulls/${prNumber}/reviews?per_page=100`, reviewReadable), comments: all(`repos/${repo}/issues/${prNumber}/comments?per_page=100`, commentReadable), error: null };
  } catch (err) {
    return { reviews: null, comments: null, error: err };
  }
}

const gateApprovalRole = (r) => canonicalRole(/^Approved \(([^)]+)\):/.exec(String(r?.body ?? '').trimStart())?.[1]?.trim() ?? '');

function namesRole(body, role) {
  const first = String(body ?? '').trimStart().split('\n')[0].replace(/^[\s*_#>]+/, '');
  const named = [...first.matchAll(/\(([^)]*)\)/g)].flatMap((m) => m[1].split(',')).concat(/^([A-Za-z -]+?)\s*:/.exec(first)?.[1] ?? []);
  // "TL" counts here only: this can withdraw an approval, never grant one (t/3118; Second Opinion on #8482).
  const full = (n) => (n.toLowerCase() === 'tl' ? 'Tech Lead' : canonicalRole(n));
  return named.some((n) => full(n.trim()).toLowerCase() === role.toLowerCase());
}

/**
 * PURE. Has a later reviewer-App review or comment that is not itself an approval named this approval's role? Then it is withdrawn, however it is worded
 * ("NOT approved (Security):"). With `headSha`, only reviews at that head count (the lookup). Without it, reviews at ANY head count: a named review may be
 * carried over from an earlier head, and a later withdrawal anywhere must stop it (t/3118). Comments carry no head and always count.
 */
export function approvalWithdrawn(approval, { reviews, comments, headSha = null, reviewerLogin = REVIEWER_APP_REST_LOGIN }) {
  const role = gateApprovalRole(approval);
  const since = Date.parse(approval.submitted_at ?? '');
  const later = (at) => !(Date.parse(at ?? '') < since);   // an unreadable time counts as later
  return (reviews ?? []).some((r) => r && r.user?.login === reviewerLogin && (headSha == null || r.commit_id === headSha) && r.state !== 'APPROVED' && later(r.submitted_at) && namesRole(r.body, role))
    || (comments ?? []).some((c) => c && c.user?.login === reviewerLogin && later(c.updated_at ?? c.created_at) && !/^[\s*_]*Approved\s*\(/.test(String(c.body ?? '')) && namesRole(c.body, role));
}

/**
 * PURE. The reviewer-App gate approval to use at `headSha`: { review, outstanding }. Verdicts, role spellings and clearing are the shared gate rules
 * (role-review-verdicts.mjs, latestRoleVerdicts mode 'gate', over the same reviews and comments merge-approval reads).
 *   - ANY role's outstanding change request, from any head, means no review is looked up (TL ruling t/2864#17: a T0 PR has no later check); `outstanding` names them.
 *   - A role's slot must be `approved` at this head.
 *   - A later review or comment at this head that is not itself an approval and names that role (in parentheses, or opening its first line) withdraws the approval,
 *     however it is worded ("NOT approved (Security):"): fail closed (Second Opinion on #8482).
 * Nothing is carried from an earlier head. Tech Lead is preferred, then the newest. gateFileChangeVerdict still judges what is returned.
 * `blockingAssociations` (who besides the App can request changes) and `farFuturePush` (a comment may block, never approve) are merge-approval's, passed in.
 */
export function pickGateReview({ reviews, comments, headSha, blockingAssociations, farFuturePush, reviewerLogin = REVIEWER_APP_REST_LOGIN }) {
  if (!Array.isArray(blockingAssociations) || !farFuturePush) throw new Error('pickGateReview: blockingAssociations and farFuturePush are required');
  const mine = (reviews ?? []).filter((r) => r && r.user?.login === reviewerLogin);
  const myComments = (comments ?? []).filter((c) => c && c.user?.login === reviewerLogin);
  const verdicts = [...latestRoleVerdicts({
    reviews: (reviews ?? []).filter((r) => r && (r.user?.login === reviewerLogin || blockingAssociations.includes(r.author_association)))
      .map((r) => ({ body: r.body, login: r.user?.login, commitId: r.commit_id, submittedAt: r.submitted_at, state: r.state })),
    comments: myComments.map((c) => ({ body: c.body, createdAt: c.created_at, updatedAt: c.updated_at, login: c.user?.login })),
    reviewerAppLogin: reviewerLogin, headSha, lastPushAt: farFuturePush, mode: 'gate',
  }).values()];
  const outstanding = verdicts.filter((v) => v.kind === 'changes_requested').map((v) => v.role);
  if (outstanding.length) return { review: null, outstanding };
  const roleOf = gateApprovalRole;
  const usable = mine.filter((r) => {
    // lint:review-state-ok: exact head, reviewer App, and the shared slot must also be approved at the head
    if (r.state !== 'APPROVED' || r.commit_id !== headSha || !GATE_CHANGE_APPROVER_ROLES.includes(roleOf(r))) return false;
    const slot = verdicts.find((v) => v.role === roleOf(r));
    return slot?.kind === 'approved' && slot.atHead === true && !approvalWithdrawn(r, { reviews, comments, headSha, reviewerLogin });
  });
  const rank = (r) => GATE_CHANGE_APPROVER_ROLES.indexOf(roleOf(r));
  return { review: usable.sort((x, y) => rank(x) - rank(y) || Date.parse(y.submitted_at ?? '') - Date.parse(x.submitted_at ?? ''))[0] ?? null, outstanding };
}

/** PURE. The refusal text for a verdict that does not allow (Goal / Problem / Location / Next steps). */
export function gateFileRefusalMessage({ repo, prNumber, headSha, verdict }) {
  const shown = verdict.gateFiles.slice(0, 8).join(', ') + (verdict.gateFiles.length > 8 ? `, and ${verdict.gateFiles.length - 8} more` : '');
  const problem = {
    files_unreadable: `cannot tell whether this PR changes a workflow or a gate script: ${verdict.detail}.`,
    gate_files_no_override: `this PR changes workflow or gate-script files, or a package.json scripts block (${shown}), which need a second reader before they land.${verdict.detail ? ` ${verdict.detail}` : ''}`,
    override_unreadable: `this PR changes workflow or gate-script files (${shown}), and ${verdict.detail}.`,
    override_invalid: `this PR changes workflow or gate-script files (${shown}), and the named review does not release it: ${verdict.detail}.`,
  }[verdict.reason];
  return `enqueue-pr: refusing to arm/enqueue #${prNumber} on ${repo} (${verdict.reason}).\n` +
    `  Goal:       land #${prNumber} via the merge queue.\n` +
    `  Problem:    ${problem}\n` +
    '  Location:   operations/devops/gate-file-change.mjs (gateFileChangeVerdict, t/537).\n' +
    `  Next steps: ask the Tech Lead or Security to review the workflow diff and approve through the reviewer App at ${String(headSha).slice(0, 9)} ` +
    'with a body starting "Approved (Tech Lead):" or "Approved (Security):", then rerun with ' +
    '--gate-change-review=<that review\'s id> --by=<your collaborator id>.';
}
