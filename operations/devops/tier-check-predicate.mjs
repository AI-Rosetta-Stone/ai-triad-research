import { latestRoleVerdicts } from './role-review-verdicts.mjs';

/**
 * Pure predicate for the advisory tier-declaration check (t/4103, t/4092 SO dissent 2).
 *
 * Known blanks (named at the point of use per TL design review, t/4103#6/#7 — not closed by
 * this check, each is a visible surviving vector):
 *  - data-mutation tooling (migrate/backfill/restore scripts): execution is gated by
 *    /data-mutation's recorded-authorization requirement, not by this PR-time check.
 *  - a lint severity raised through a shared preset or `extends` rather than an inline rule
 *    entry in the config file itself — R2c only scans the config file's own diff text.
 *  - a required context added through branch-protection API/UI: not visible in any PR diff,
 *    and changing branch protection is a PI-only setting outside this repo anyway.
 *  - a T2 change landing in a file this repo's R1 list doesn't yet name.
 *  - a truthful-looking but wrong `Schema-change: additive` line — R3 only checks the line
 *    exists and its value, never whether the diff actually matches that claim.
 *  - branch-protection or ruleset changes made through the GitHub API/UI directly: outside
 *    this repo's diff entirely.
 *  - overlay-repo gates (`.orca/feedback-rules/*`, `.orca-git` hooks): tracked in a separate
 *    repo, invisible to this check.
 *  - `.githooks/*` local pre-commit gates: not currently on R1; the t/4103 replay showed these
 *    change rarely, so they're left as a named blank rather than added speculatively.
 *  - the workflow file itself (`tier-check.yml`) still runs as the PR's own copy under the
 *    `pull_request` trigger: loading the config and predicate from base's live tip (below) stops
 *    a PR from narrowing R1 or weakening a rule in the same change, but the workflow YAML's own
 *    logic is not re-pinned to base. Only promotion to a required check plus branch protection
 *    fully closes this, which is why `tier-check.yml` itself stays on R1.
 *  - a predicate commit mid-transition on base's tip (e.g. one that bumps TIER_CHECK_API without
 *    also updating every workflow caller) reads as skew and is skipped, not caught -- it is
 *    reported neutrally rather than silently evaluated with a half-landed contract, but closing
 *    the gap for real needs the version bump and the workflow update to land in the same PR.
 */

/**
 * Contract version for everything the workflow imports from this module when it loads the
 * module from the base branch's live tip (not from the PR's own copy). Bump this whenever an
 * exported name, its signature, or its return shape changes in a way the workflow depends on.
 *
 * Why this exists (t/4103#14, PR #3155 postmortem round 2): the workflow previously loaded this
 * predicate from `pr.base.sha`, the commit the PR's base pointed to when the PR was opened/last
 * synced -- NOT the live tip of the base branch. A PR opened before #3171 landed had a `base.sha`
 * that predated `factsFromListFiles`, so loading from that stale SHA crashed with
 * `factsFromListFiles is not a function` even though main itself was fine. The fix is twofold:
 * load from the base branch's current tip instead of the pinned `base.sha`, AND check this
 * version number before trusting the loaded module's exports, since the live tip can still be
 * mid-transition (a predicate commit that hasn't finished landing) or, for the very PR that
 * first adds TIER_CHECK_API, simply absent. A mismatch or a missing predicate is a known,
 * EXPECTED state (skew or bootstrap) -- it must read as a neutral "skipped", never as a crash.
 */
// 2 (t/2578): evaluateTierCheck's return gains `forcedT2`, and consultHoldLabelAction is a new
// export the tier-check workflow calls to apply/remove the `consult-hold` label on T2 PRs.
// RULE (t/2647#5): an additive export is compatible without a bump ONLY when every new consumer
// treats it as optional and handles its absence; an unguarded, newly required export changes the
// workflow's contract and must bump. consultHoldLabelDiagnostics (t/2647) is guarded-optional (the
// workflow's typeof check), so TIER_CHECK_API stays at 2: a bump would make every un-rebased PR
// head skew against the new base (checkApiVersion mismatch -> early r1FallbackCheck return) until
// they rebase.
export const TIER_CHECK_API = 2;

/**
 * @param {number|undefined} actualVersion the base module's own TIER_CHECK_API, if any
 * @param {number} expectedVersion this workflow run's own TIER_CHECK_API (from its own copy)
 */
export function checkApiVersion(actualVersion, expectedVersion) {
  if (typeof actualVersion !== 'number') {
    return { compatible: false, reason: 'base predicate has no TIER_CHECK_API export (pre-versioning, or not yet installed on base)' };
  }
  if (actualVersion !== expectedVersion) {
    return { compatible: false, reason: `base predicate API version ${actualVersion} does not match this workflow's expected ${expectedVersion}` };
  }
  return { compatible: true, reason: null };
}

const TIER_LINE_RE = /^Tier:\s*T([012])\b/;
const SCHEMA_CHANGE_RE = /^Schema-change:\s*(additive|breaking)\b/m;
const SEVERITY_ADD_RE = /(['"])error\1|:\s*2\b/;
const PSD1_ERROR_RE = /\bError\b/;
const RULE_KEY_RE = /['"]([\w./-]+)['"]\s*:/;
const CONTINUE_ON_ERROR_RE = /^\s*continue-on-error:\s*true\s*$/;
const TEST_FILE_RE = /\.test\.|__tests__\//;
const COMMENT_LINE_RE = /^\s*(\/\/|\/\*|\*|#)/;

export function extractTier(body) {
  if (!body) return null;
  const firstLine = body.trim().split('\n')[0].trim();
  const m = TIER_LINE_RE.exec(firstLine);
  return m ? `T${m[1]}` : null;
}

/**
 * Found via PR #4395: diagnostic only, NEVER used for R1-R4's pass/fail -- those stay strict
 * to the first-line requirement (root AGENTS.md). Finds a `Tier:` line anywhere in the body,
 * so the advisory comment can distinguish "no tier declared at all" from "tier declared, just
 * not on the first line" -- the exact confusion that left a real T1 PR reading as "declared
 * tier: (none)" with no clue why.
 */
const TIER_LINE_ANYWHERE_RE = /^Tier:\s*T([012])\b/m;
export function extractTierAnywhere(body) {
  if (!body) return null;
  const m = TIER_LINE_ANYWHERE_RE.exec(body);
  return m ? `T${m[1]}` : null;
}

export function extractSchemaChange(body) {
  if (!body) return null;
  const m = SCHEMA_CHANGE_RE.exec(body);
  return m ? m[1] : null;
}

export function isDependabot(headRefName) {
  return (headRefName ?? '').startsWith('dependabot/');
}

/**
 * Maps the REST `pulls.listFiles` payload into predicate facts. The REST field is `filename`,
 * NOT `path` -- the GraphQL `files.nodes[].path` field used by the offline replay script does
 * not exist on this payload, and reading it silently returns `undefined` for every entry
 * (t/4103 PR #3155 crash, same class as #3141/t/4123: logic built against an assumed shape
 * instead of the recorded one). Always go through this function in the workflow; never read
 * `f.path` directly off a `pulls.listFiles` entry.
 * @param {Array<{filename: string, patch?: string}>} files
 */
export function factsFromListFiles(files) {
  const paths = [];
  const patchesByPath = new Map();
  for (const f of files ?? []) {
    if (typeof f?.filename !== 'string') continue;
    paths.push(f.filename);
    if (typeof f.patch === 'string') patchesByPath.set(f.filename, f.patch);
    // A rename away from an R1 path is still an R1 change (e/291 SO C2). The old path is judged
    // too; it has no patch of its own.
    if (typeof f.previous_filename === 'string') paths.push(f.previous_filename);
  }
  return { paths, patchesByPath };
}

/** @param {string[]} paths @param {{r1Paths: string[], r1Globs: string[]}} config */
export function checkR1(paths, config) {
  for (const p of paths) {
    if (config.r1Paths.includes(p)) return p;
    for (const g of config.r1Globs ?? []) {
      if (matchGlob(p, g)) return p;
    }
  }
  return null;
}

/**
 * R1 applied alone, as a plain path match against the base-tip CONFIG (JSON, no code to
 * trust) -- the fallback used when the base predicate is skewed or missing entirely (t/4103,
 * Lead review on PR #3172). Closes the self-exemption-by-skew path: `EXPECTED_API` comes from
 * the PR's own HEAD copy, so a PR that bumps `TIER_CHECK_API` in its own head (deliberately or
 * by accident) would otherwise get "verdict skipped (skew)" and never be judged at all, since
 * nothing else catches it once `tier-check-predicate.mjs` itself is on R1.
 *
 * NOT USED BY THE WORKFLOW'S SKEW FALLBACK (t/4103, e/291). The workflow once called this from
 * the HEAD module, which under `pull_request` is the PR's own code. So a PR could bump
 * TIER_CHECK_API and stub this function to get "skipped" while touching an R1 path. The
 * workflow now runs a self-contained `inlineR1Fallback` (tier-check.yml, BEGIN/END r1-inline),
 * and the step never imports the HEAD predicate at all: its TIER_CHECK_API is read from the
 * file's text (e/291 SO C1), because importing it would run the PR's top-level code in the same
 * realm as the fallback. The only module the step imports is the BASE copy, written to a temp
 * file. This export remains for unit tests and offline replay only.
 * REMAINING BLANK: a PR that edits tier-check.yml itself. Only promotion to a required,
 * base-pinned check closes that.
 * @param {string[]} paths @param {{r1Paths: string[], r1Globs: string[]}} config @param {string|null} tier
 */
export function evaluateR1Only(paths, config, tier) {
  const hit = checkR1(paths, config);
  if (hit && tier !== 'T2') {
    return { pass: false, comments: [`R1: touches ${hit}, must declare Tier: T2`] };
  }
  return { pass: true, comments: [] };
}

// Small dependency-free glob matcher: supports a single trailing '*' segment, which is all
// R1's glob entries need (e.g. 'operations/devops/Move-PiCredential*.ps1').
function matchGlob(path, glob) {
  const re = new RegExp('^' + glob.split('*').map(escapeRegex).join('.*') + '$');
  return re.test(path);
}
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * R2a: a workflow-yml diff hunk that REMOVES a `continue-on-error: true` line.
 * @param {Array<{path: string, removedLines: string[]}>} workflowDiffs
 */
export function checkR2a(workflowDiffs) {
  for (const d of workflowDiffs) {
    if (!/^\.github\/workflows\/.*\.ya?ml$/.test(d.path)) continue;
    if (d.removedLines.some((l) => CONTINUE_ON_ERROR_RE.test(l))) return d.path;
  }
  return null;
}

/**
 * R2b: an entry ADDED to the `ci-gate` job's `needs:` set in .github/workflows/ci.yml.
 * Compares the parsed sets (not diff lines) because the list wraps across lines.
 * @param {string[]|null} baseNeeds @param {string[]|null} headNeeds
 */
export function checkR2b(baseNeeds, headNeeds) {
  if (!headNeeds) return null;
  const base = new Set(baseNeeds ?? []);
  const added = headNeeds.filter((n) => !base.has(n));
  return added.length > 0 ? added : null;
}

/**
 * R2c: a lint severity raised to 'error' in an eslint/PSScriptAnalyzer config file.
 * Exception: don't fire if a removed line in the same hunk already had 'error' for the same
 * rule key (moving/reformatting an existing error rule doesn't count).
 * @param {Array<{path: string, addedLines: string[], removedLines: string[]}>} lintDiffs
 * @param {{r2cGlobs: string[]}} config
 */
export function checkR2c(lintDiffs, config) {
  const hits = [];
  for (const d of lintDiffs) {
    if (!config.r2cGlobs.some((g) => matchGlob(d.path, g))) continue;
    const isPsd1 = /\.psd1$/.test(d.path);
    const severityRe = isPsd1 ? PSD1_ERROR_RE : SEVERITY_ADD_RE;

    const removedErrorKeys = new Set();
    for (const line of d.removedLines) {
      if (COMMENT_LINE_RE.test(line)) continue;
      if (!severityRe.test(line)) continue;
      const km = RULE_KEY_RE.exec(line);
      removedErrorKeys.add(km ? km[1] : `__line__:${line.trim()}`);
    }

    for (const line of d.addedLines) {
      if (COMMENT_LINE_RE.test(line)) continue;
      if (!severityRe.test(line)) continue;
      const km = RULE_KEY_RE.exec(line);
      const key = km ? km[1] : `__line__:${line.trim()}`;
      if (removedErrorKeys.has(key)) continue; // same-key reformat/move, not a raise
      hits.push({ path: d.path, line: line.trim() });
    }
  }
  return hits.length > 0 ? hits : null;
}

/** @param {string[]} paths @param {string|null} schemaChange @param {string|null} tier
 *  @param {{schemaDirPrefixes: string[]}} config */
export function checkR3(paths, schemaChange, tier, config) {
  const hits = paths.filter((p) => config.schemaDirPrefixes.some((pre) => p.startsWith(pre)) && !TEST_FILE_RE.test(p));
  if (hits.length === 0) return null;
  if (!schemaChange) return { kind: 'missing_line', path: hits[0] };
  if (schemaChange === 'breaking' && tier !== 'T2') return { kind: 'breaking_no_t2', path: hits[0] };
  return null;
}

/** @param {string|null} tier @param {boolean} dependabot @param {Date} prCreatedAt @param {Date} graceCutoff */
export function checkR4(tier, dependabot, prCreatedAt, graceCutoff) {
  if (dependabot) return false;
  if (tier !== null) return false;
  return prCreatedAt >= graceCutoff;
}

/** R5: advisory only — never changes pass/fail. @param {string|null} tier @param {string[]} labels */
export function checkR5(tier, labels) {
  if (tier !== 'T2') return false;
  return !(labels ?? []).includes('consult-hold');
}

const SO_DID_NOT_REVIEW_RE = /\bSO did not review\b/i;
// The SO's real marker (t/4412, t/4266#13 TL review): "**SO clearing comment ..., head `<sha>`.**"
// -- matched generically (any text before "head", not a fixed ticket/e-mail reference) and
// REQUIRES the literal current headSha in the body, binding the evidence to the head itself
// rather than to a timestamp (closes the push-after-clearing gap without relying on clocks).
const SO_CLEARING_PREFIX_RE = /\bSO clearing comment\b/i;

/**
 * P2 / R6 (t/4266, TL t/4266#2-4, fixed per t/4266#13): a PR that declares `Tier: T2` or
 * touches an R1 path needs EITHER the `consult-hold` label OR head-bound clearing evidence --
 * the gap that let #3380 merge T1-declared on an R1 path with no hold at all. Evidence is
 * bound to `headSha`, not to time (t/4266#13 fix 2+3: a stale approval edited after a push, or
 * a loose time window, must not count):
 *   - a reviewer-App review, `state === 'APPROVED'`, `commitId === headSha`, body starting
 *     `Approved (Tech Lead):` or `Approved (PI):`, from `reviewerAppLogin` (t/4096#58: T2
 *     approvals are TL reviewer-App reviews, same identity t1-approval-guard already trusts)
 *     -- OR a comment starting `Approved (PI):` (no head-binding available for a comment, so
 *     this alternative alone still needs the SO half below to be head-bound);
 *   AND
 *   - a comment containing the SO's own "SO clearing comment" marker with the literal
 *     `headSha` inside it, OR a comment matching "SO did not review" (createdAt only --
 *     t/4266#13 fix 3: never `updatedAt`, which would let editing an old comment fake freshness).
 * Advisory only for now (ships T1, warn-only cycle first, per Gate Promotion Discipline);
 * folded into `comments` the same way R5 is, never into `pass`, until promoted.
 * t/4266#15 (TL regression catch): dropping all timestamps broke the TWO comment-based paths
 * that have no head-binding of their own (`Approved (PI):` and "SO did not review" are plain
 * prose, not SHA-stamped) -- without a freshness check, any old one of these comments would
 * clear every future head forever. `lastPushAt` freshness (`created_at >= lastPushAt`) is
 * restored for exactly those two; the App review (`commitId === headSha`) and the SO clearing
 * marker (`body.includes(headSha)`) stay head-bound and need no timestamp at all.
 * @param {boolean} tierOrR1 whether the PR declares Tier: T2 or has an R1 hit
 * @param {string[]} labels
 * @param {Array<{body: string, createdAt: string}>} comments issues.listComments shape (created_at only)
 * @param {Array<{state: string, commitId: string, login: string, body: string}>} reviews pulls.listReviews shape
 * @param {string} headSha
 * @param {string} reviewerAppLogin
 * @param {string|Date} lastPushAt
 */
export function checkR6(tierOrR1, labels, comments, reviews, headSha, reviewerAppLogin, lastPushAt) {
  if (!tierOrR1) return false;
  if ((labels ?? []).includes('consult-hold')) return false;

  // t/116(b) (TL p/12#58): the approval comes from the shared gate-mode verdicts, not from a review's
  // state. Approvals are head-bound. A changes-request is sticky across pushes and blocks whatever
  // other approvals exist. Only reviewer-App reviews clear a role verdict, so no comment (shared login
  // or App) can lift a block or approve (Quality t/116#12, t/116#14; PI ruling t/116#31).
  // Any outstanding changes-request blocks, from any reviewer and through any comment path.
  // Comments can ADD a block but never clear one (SO p/44#90, t/116#12). Each comment is classified by
  // the same parser on its own, and only a comment it reads purely as a changes-request goes into the
  // blocks call. So no approval-shaped comment in any spelling the parser accepts ('Approved (Quality):',
  // 'Approved(Quality):', 'Approved\n(Quality):') and no 'Design-exempt' comment can lift a block: only a
  // reviewer-App REVIEW by the same role (or a dismissal) does.
  const blockComments = (comments ?? []).filter((c) => {
    const verdicts = [...latestRoleVerdicts({ reviews: [], comments: [c], reviewerAppLogin, headSha, lastPushAt, mode: 'gate' }).values()];
    return verdicts.length > 0 && verdicts.every((v) => v.kind === 'changes_requested');
  });
  const blocks = latestRoleVerdicts({ reviews, comments: blockComments, reviewerAppLogin, headSha, lastPushAt, mode: 'gate' });
  if ([...blocks.values()].some((v) => v.kind === 'changes_requested')) return true;
  // Approvals count only from reviewer-App REVIEWS bound to the head. No comment approves, not even
  // one posted by the App: PI ruling t/116#31 ('only a reviewer-App review counts ... never an
  // Approved (PI): comment'), the same rule enqueue-pr applies (t/534). Comments still BLOCK above.
  const approvals = latestRoleVerdicts({ reviews, comments: [], reviewerAppLogin, headSha, lastPushAt, mode: 'gate' });
  const approved = [...approvals].some(([role, v]) => v.kind === 'approved' && TL_OR_PI_ROLE_RE.test(role));

  const soCleared = (comments ?? []).some((c) => {
    const body = c.body ?? '';
    if (SO_DID_NOT_REVIEW_RE.test(body)) return isFreshAfterPush(c, lastPushAt);
    return SO_CLEARING_PREFIX_RE.test(body) && body.includes(headSha);
  });

  return !(approved && soCleared);
}

// The role slots that can clear R6's approval (canonical names, with or without the space).
const TL_OR_PI_ROLE_RE = /^(tech ?lead|pi)$/i;

// 'SO did not review' has no head SHA of its own, so it must postdate the last push (t/4266#15).
function isFreshAfterPush(c, lastPushAt) {
  const t = new Date(c.createdAt).getTime();
  const pushMs = new Date(lastPushAt).getTime();
  return Number.isFinite(t) && Number.isFinite(pushMs) && t >= pushMs;
}

/**
 * t/2578: the consult-hold label decision for one PR. PURE.
 *
 * A T2 PR -- declared `Tier: T2` on its first body line, or FORCED to T2 by a tier-honesty floor
 * (an R1 path, an R2a/R2b/R2c hit, or an R3 breaking schema change) -- carries the `consult-hold`
 * label until a reviewer-App Tech Lead APPROVED review is bound to the head SHA (commit_id ===
 * headSha). This is the label half of t/2578: rule B (merge-approval-verdict.mjs) now requires a
 * Second Opinion AND a Tech Lead approval at head for a declared T2 (it used to accept any single
 * T1 role, which let #7888 merge on a Security approval alone), and the consult-hold flow needs
 * the label present while that approval is outstanding.
 *
 * Non-T2 PRs are never touched here: a label some other flow put on one is left alone. Removal
 * needs the TL approval AT THE HEAD -- an old-head approval does not clear a new push (the same
 * head-binding the reviews already have).
 *
 * @param {object} input
 * @param {string|null} input.tier declared tier from the first body line (extractTier's output)
 * @param {boolean} input.forcedT2 whether a tier-honesty floor forced this PR to T2
 * @param {Array<{name?: string}|string>} input.labels the PR's current labels
 * @param {Array<{state: string, commitId: string|null, login: string, body: string}>} input.reviews
 * @param {string|null} input.headSha the head commit SHA to bind the TL approval to
 * @param {string} input.reviewerAppLogin the reviewer-App login whose reviews count
 * @param {string} input.lastPushAt head commit date (unused for reviews -- they bind by SHA)
 * @returns {{ action: 'add' | 'remove' | 'none', reason: string }}
 */
export function consultHoldLabelAction(input) {
  const { tier, forcedT2, labels, reviews, headSha, reviewerAppLogin, lastPushAt } = input;
  const isT2 = tier === 'T2' || forcedT2 === true;
  const hasLabel = (labels ?? []).some((l) => String(l?.name ?? l) === CONSULT_HOLD_LABEL);
  if (!isT2) {
    return { action: 'none', reason: 'not a T2 PR (declared or forced); consult-hold is left untouched' };
  }
  const slots = latestRoleVerdicts({ reviews, comments: [], reviewerAppLogin, headSha, lastPushAt, mode: 'gate' });
  const tlApprovedAtHead = [...slots.values()].some((v) => v.kind === 'approved' && v.atHead && TL_LABEL_ROLE_RE.test(v.role));
  if (tlApprovedAtHead) {
    return hasLabel
      ? { action: 'remove', reason: 'a reviewer-App Tech Lead approval is at the head' }
      : { action: 'none', reason: 'T2 with a Tech Lead approval at the head; no consult-hold label to remove' };
  }
  return hasLabel
    ? { action: 'none', reason: 'T2 without a Tech Lead approval at the head; the label stays' }
    : { action: 'add', reason: 'T2 (declared or forced) with no Tech Lead approval at the head' };
}

const CONSULT_HOLD_LABEL = 'consult-hold';
// normalizeRole('Tech Lead') === 'techlead'; the verdict grammar keeps the role as written, so
// match both spellings (the t/311 alias table does not cover this pair).
const TL_LABEL_ROLE_RE = /^tech\s?lead$/i;

/**
 * t/2647: safe diagnostics for the consult-hold label decision -- the same input
 * consultHoldLabelAction takes, answered with counts, booleans and the decision's own
 * fixed strings only. Never review bodies, tokens or third-party logins (t/2647#1):
 * `decision`/`decisionReason` are computed by calling consultHoldLabelAction on the
 * same input, so the diagnostics can never disagree with the action actually taken.
 *
 * The rejection categories, as counts: `appApprovedAtOldHead` (an App approval not at
 * the head), `appChangesRequested`, `appOtherState` (any other App review state) and
 * `tlApprovedAtHead` for the qualifying case. `fromReviewerApp`/`otherLogins` split
 * the raw review list without naming any login.
 *
 * @param {{ tier: string|null, forcedT2: boolean|undefined, labels: Array<{name?: string}|string>, reviews: Array<any>, headSha: string|null, reviewerAppLogin: string, lastPushAt: string|null }} input the same input consultHoldLabelAction takes
 * @returns {object} frozen, JSON-serializable diagnostics
 */
export function consultHoldLabelDiagnostics(input) {
  const { tier, forcedT2, labels, reviews, headSha, reviewerAppLogin, lastPushAt } = input;
  const isT2 = tier === 'T2' || forcedT2 === true;
  const labelPresent = (labels ?? []).some((l) => String(l?.name ?? l) === CONSULT_HOLD_LABEL);
  // Same classification the decision uses, so tlApprovedAtHead cannot disagree with it.
  const slots = latestRoleVerdicts({ reviews, comments: [], reviewerAppLogin, headSha, lastPushAt, mode: 'gate' });
  const tlApprovedAtHead = [...slots.values()].some((v) => v.kind === 'approved' && v.atHead && TL_LABEL_ROLE_RE.test(v.role));
  const decision = consultHoldLabelAction(input);
  const list = reviews ?? [];
  const app = list.filter((r) => r?.login === reviewerAppLogin);
  const stateOf = (r) => String(r?.state ?? '').toUpperCase();
  return Object.freeze({
    tier: tier ?? null,
    forcedT2: forcedT2 === true,
    isT2,
    labelPresent,
    tlApprovedAtHead,
    decision: decision.action,
    decisionReason: decision.reason,
    reviewCounts: Object.freeze({
      total: list.length,
      fromReviewerApp: app.length,
      otherLogins: list.length - app.length,
      appApprovedAtHead: app.filter((r) => stateOf(r) === 'APPROVED' && r?.commitId === headSha).length,
      appApprovedAtOldHead: app.filter((r) => stateOf(r) === 'APPROVED' && r?.commitId !== headSha).length,
      appChangesRequested: app.filter((r) => stateOf(r) === 'CHANGES_REQUESTED').length,
      appOtherState: app.filter((r) => { const s = stateOf(r); return s !== 'APPROVED' && s !== 'CHANGES_REQUESTED'; }).length,
    }),
  });
}

/**
 * Combine R1-R5 into one verdict. `pass` reflects R1-R4 only (R5 is advisory and never fails
 * the check). `comments` lists human-readable advisory text for any hit, including R5.
 */
export function evaluateTierCheck(input) {
  const { body, headRefName, paths, prCreatedAt, graceCutoff, labels, config, workflowDiffs, lintDiffs, baseCiGateNeeds, headCiGateNeeds, approvalComments, reviews, headSha, reviewerAppLogin, lastPushAt } = input;
  const tier = extractTier(body);
  const schemaChange = extractSchemaChange(body);
  const dependabot = isDependabot(headRefName);

  const r1 = checkR1(paths, config);
  const r2a = checkR2a(workflowDiffs ?? []);
  const r2b = checkR2b(baseCiGateNeeds ?? null, headCiGateNeeds ?? null);
  const r2c = checkR2c(lintDiffs ?? [], config);
  const r3 = checkR3(paths, schemaChange, tier, config);
  const r4 = checkR4(tier, dependabot, prCreatedAt, graceCutoff);
  const r5 = checkR5(tier, labels);
  // R6 only evaluates when the caller supplies headSha -- callers that don't track PR
  // comments/reviews/head (e.g. offline replay) simply don't get this advisory, same as R5
  // being skipped by omitting labels.
  const r6 = headSha !== undefined
    ? checkR6(tier === 'T2' || Boolean(r1), labels, approvalComments ?? [], reviews ?? [], headSha, reviewerAppLogin, lastPushAt)
    : false;

  const failures = [];
  if (r1 && tier !== 'T2') failures.push({ rule: 'R1', detail: `touches ${r1}, must declare Tier: T2` });
  if (r2a && tier !== 'T2') failures.push({ rule: 'R2a', detail: `removes continue-on-error: true in ${r2a}, must declare Tier: T2` });
  if (r2b && tier !== 'T2') failures.push({ rule: 'R2b', detail: `adds ${r2b.join(', ')} to ci-gate's needs:, must declare Tier: T2` });
  if (r2c && tier !== 'T2') failures.push({ rule: 'R2c', detail: `raises lint severity to error (${r2c.map((h) => h.path).join(', ')}), must declare Tier: T2` });
  if (r3?.kind === 'missing_line') failures.push({ rule: 'R3', detail: `touches ${r3.path}, needs a Schema-change: additive|breaking line` });
  if (r3?.kind === 'breaking_no_t2') failures.push({ rule: 'R3', detail: `Schema-change: breaking in ${r3.path} must declare Tier: T2` });
  if (r4) {
    const misplaced = extractTierAnywhere(body);
    failures.push(misplaced
      ? { rule: 'R4', detail: `Tier: ${misplaced} is declared in the body but not on the first line (required by root AGENTS.md) -- tooling can't find it there; move it to line 1` }
      : { rule: 'R4', detail: 'no Tier: T0|T1|T2 line in the PR body' });
  }

  const comments = failures.map((f) => `${f.rule}: ${f.detail}`);
  if (r5) comments.push('R5 (advisory): declared Tier: T2 but the consult-hold label is missing');
  if (r6) comments.push('R6 (advisory, t/4266): T2/R1 change with no consult-hold and no fresh SO+PI clearing evidence for this head');

  // t/2578: a PR whose tier was FORCED to T2 by a tier-honesty floor (R1 path, R2a/b/c hit, or R3
  // breaking schema change) -- not one that declared T2 itself. consultHoldLabelAction uses it so a
  // forced-T2 PR gets the consult-hold label too.
  const forcedT2 = ((r1 && tier !== 'T2') || (r2a && tier !== 'T2') || (r2b && tier !== 'T2') || (r2c && tier !== 'T2') || r3?.kind === 'breaking_no_t2');

  return { tier, pass: failures.length === 0, failures, r5Advisory: r5, r6Advisory: r6, comments, forcedT2 };
}
