// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4340: every environment that mints an Azure (or other federated) credential must restrict
// which branch/ref can get that token, or the credential's full privilege is available to any
// branch. `production`'s Contributor+User-Access-Administrator credential was available to any
// branch for as long as the repo has existed, and `staging` was the same, until t/4340 fixed
// both. A GitHub environment can be "configured" (custom_branch_policies: true) with an empty
// policy list -- that still restricts nothing, the gap this predicate exists to catch.
//
// TL review (PR #3527): a HAND-KEPT list of credentialed environments reproduces t/4340's own
// failure class -- a check that silently stops covering the thing it was built to cover, the
// moment someone adds a new `environment:` without remembering to update this file's comment.
// So coverage is computed, not maintained: every real environment in the repo, PLUS every
// `environment:` value any workflow file actually references, minus an explicit, commented
// EXEMPT_ENVIRONMENTS opt-out list. An environment on neither list is simply not required (it
// isn't referenced by anything); an environment that IS referenced or exists, and isn't exempt,
// must have a branch policy or this fails -- there is no third, silently-uncovered state.

/** Environments deliberately excluded from the branch-policy requirement. Empty today: every
 * known environment in this repo mints a credential and must be restricted. Add an entry here
 * ONLY with a comment naming why that specific environment needs no restriction. */
export const EXEMPT_ENVIRONMENTS = [];

/**
 * t/4958 (Tech Lead review of #5285): environments KNOWN to mint no credential. Only these may be
 * downgraded to informational when they have no branch policy, and only while they also hold 0
 * secrets and 0 variables. "0 secrets and 0 variables" alone is NOT evidence of no credential:
 * cloud OIDC trust (an Azure federated credential with subject
 * `repo:<owner>/<repo>:environment:<name>`) is keyed on the environment's NAME, and the client id
 * can live in repo-level variables. `production` and `staging` here are exactly that shape (0/0,
 * trusted by the deploy app). Every entry needs a comment saying why it is safe and how that was
 * checked; an environment that cannot be shown credential-less stays off this list and keeps
 * failing.
 */
export const CREDENTIAL_LESS_ENVIRONMENTS = new Map([
  // Created by GitHub's Copilot coding agent for its own runs; no workflow here deploys with it.
  // Checked 2026-11-24 (t/4958): 0 secrets, 0 variables, no branch policy; no Azure federated
  // credential in the tenant names `environment:copilot` (all 8 app registrations scanned; this
  // repo's subjects are only staging, production and monitoring; 0 user-assigned managed
  // identities). Limit: other clouds and package-registry trusted publishing were not checked,
  // and this repo publishes to neither. Re-check before adding OIDC trust for this name.
  ['copilot', 'GitHub Copilot coding agent environment; no OIDC trust or secret (checked 2026-11-24, t/4958)'],
]);

// ── t/2980: reading `environment:` out of workflow YAML ──────────────────────────────────────
// No YAML library is installed where this runs, so this is a line-based reader of the forms a
// workflow can use. The danger is a FALSE GREEN -- a name silently not found -- so anything that is
// neither a literal name nor a whole `${{ }}` expression is reported as unresolved and fails the
// check, never skipped. The YAML key forms it cannot read (explicit `?`, tag, anchor, alias, escaped
// key) fail on sight, as does any line it cannot parse that holds `environment:`.
//
// LIMIT, not a guarantee: an expression's value is not read. It may name an environment that does
// not exist yet, which GitHub creates on first use; the next scheduled run (every 6 h) then sees it
// in the repo's list. Until then, or if it is deleted first, that name is not checked.

/** Drop a `#` comment: YAML treats `#` as one only at line start or after whitespace, outside quotes. */
function stripComment(line) {
  let quote = null;
  let previous = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"') i++;
    } else if ((ch === '"' || ch === "'") && ['', ':', '-', '[', '{', ','].includes(previous)) {
      quote = ch; // a quote opens a scalar only where a value starts; `it's` is plain text
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
    if (!/\s/.test(ch)) previous = ch;
  }
  return line.trimEnd();
}

/** One scalar value -> `{ name }`, `{ expression }`, or `null` when it cannot be resolved. */
function readScalar(raw) {
  const value = raw.trim();
  const quoted = /^"([^"\\]*)"$/.exec(value) ?? /^'((?:[^']|'')*)'$/.exec(value);
  const text = quoted ? quoted[1].replaceAll("''", "'") : value;
  if (/^\$\{\{(?:(?!\}\}).)*\}\}$/.test(text)) return { expression: text };
  if (text === '' || text.includes('${{')) return null;
  if (!quoted && (/^[[\]{}&*!|>%@`"'#,?:-]/.test(text) || /:(\s|$)/.test(text) || /^(~|null)$/i.test(text))) return null;
  return { name: text };
}

/** `{ name: x, url: y }` on one line -> the `name` value, or `null` when there is not exactly one. */
function readFlowName(value) {
  if (!value.endsWith('}')) return null;
  const entries = value.slice(1, -1).match(/(?:"[^"]*"|'[^']*'|\$\{\{(?:(?!\}\}).)*\}\}|[^,"'{}])+/g) ?? [];
  const names = entries.map((e) => /^\s*(["']?)name\1\s*:\s+(.*)$/.exec(e)).filter(Boolean);
  return names.length === 1 ? readScalar(names[0][2]) : null;
}

const KEY_LINE = /^( *)((?:-[ \t]+)*)("[^"]*"|'[^']*'|[^\s:#"'[{][^:]*?)[ \t]*:(?:[ \t]+(.*))?$/;

/** Every mapping key of a workflow with its parent keys, skipping block-scalar (`run: |`) bodies. */
function readKeys(text) {
  const keys = [];
  const loose = [];
  const stack = [];
  let blockColumn = null;
  text.split(/\r?\n/).forEach((original, i) => {
    const indent = original.length - original.trimStart().length;
    if (blockColumn !== null) {
      if (original.trim() === '' || indent > blockColumn) return;
      blockColumn = null;
    }
    const line = stripComment(original);
    if (line === '') return;
    const m = KEY_LINE.exec(line);
    if (!m) {
      loose.push({ line: i + 1, text: line });
      return;
    }
    const column = m[1].length + m[2].length;
    const key = m[3].replace(/^(["'])(.*)\1$/, '$2');
    const value = (m[4] ?? '').trim();
    while (stack.length && stack.at(-1).column >= column) stack.pop();
    keys.push({ line: i + 1, text: line, column, key, value, parents: stack.map((s) => s.key) });
    stack.push({ column, key });
    if (/^(?:[&!]\S+\s+)*[|>][0-9+-]*$/.test(value)) blockColumn = column;
  });
  return { keys, loose };
}

/** `environment:` opening a block mapping -> its direct `name:` child, or `null`. */
function readBlockName(keys, index) {
  const parent = keys[index];
  const next = keys[index + 1];
  if (!next || next.column <= parent.column) return null;
  for (const k of keys.slice(index + 1)) {
    if (k.column <= parent.column) break;
    if (k.column === next.column && k.key === 'name') return readScalar(k.value);
  }
  return null;
}

/** A key written with `?`, a tag, an anchor, an alias or a backslash escape: not readable here. */
const UNREADABLE_KEY = /^\s*(?:-[ \t]+)*(?:[?!&*]|"[^"]*\\.*"\s*:)|[{,]\s*"[^"]*\\[^"]*"\s*:/;

/**
 * Pure: every literal environment name a set of workflow file texts references, every expression
 * found in its place, and everything that could not be resolved. Forms read: `environment: name` (plain or quoted,
 * with or without a trailing comment), the block form (`name:` child) and `{ name: x }`.
 * `${{ }}` expressions are skipped (the repo's own environment list covers what they can select),
 * as are the `workflow_dispatch`/`workflow_call` input DEFINITIONS named `environment`.
 * @param {{path: string, text: string}[]} workflowFiles
 */
export function readWorkflowEnvironments(workflowFiles) {
  const names = new Set();
  const unresolved = [];
  const expressions = [];
  for (const { path, text } of workflowFiles ?? []) {
    const { keys, loose } = readKeys(text ?? '');
    const fail = (entry) => unresolved.push({ path, line: entry.line, text: entry.text.trim() });
    // A flow mapping hides its keys from the line reader (`deploy: {environment: x}`).
    const hidden = /[{,]\s*(?:(?:\?|![^\s,{}]*|&[^\s,{}]+)\s+)*(["']?)environment\1\s*:/;
    const notRead = new Set([
      ...loose.filter((l) => /environment["']?\s*:/.test(l.text)),
      ...[...loose, ...keys].filter((e) => UNREADABLE_KEY.test(e.text)),
      ...[...loose, ...keys.filter((k) => k.key !== 'environment')].filter((e) => hidden.test(e.text)),
    ]);
    notRead.forEach(fail);
    keys.forEach((entry, index) => {
      if (entry.key !== 'environment') return;
      const [top, second, third] = entry.parents;
      if (top === 'on' && (second === 'workflow_dispatch' || second === 'workflow_call') && third === 'inputs') return;
      let found;
      if (entry.value === '') found = readBlockName(keys, index);
      else if (entry.value.startsWith('{')) found = readFlowName(entry.value);
      else found = readScalar(entry.value);
      if (!found) fail(entry);
      else if (found.name) names.add(found.name);
      else expressions.push({ path, line: entry.line, value: found.expression });
    });
  }
  return { names: [...names].sort(), expressions, unresolved };
}

/**
 * The names {@link readWorkflowEnvironments} found. THROWS if any `environment:` is unresolved, so
 * the workflow's own error path fails the check and opens an issue.
 * @param {{path: string, text: string}[]} workflowFiles
 */
export function workflowEnvironmentNames(workflowFiles) {
  const { names, unresolved } = readWorkflowEnvironments(workflowFiles);
  if (unresolved.length > 0) {
    const where = unresolved.map((u) => `${u.path}:${u.line} \`${u.text}\``).join('; ');
    throw new Error(`Goal: list every environment the workflows use. Problem: ${unresolved.length} \`environment:\` value(s) could not be resolved to a name, so coverage is unknown. Location: ${where}. Next Steps: write each as a literal name or a whole \${{ }} expression, or teach readWorkflowEnvironments the form.`);
  }
  return names;
}

/**
 * Pure: the set of environments this check must evaluate -- every real repo environment plus
 * every workflow-referenced name, minus the exemption list.
 * @param {string[]} repoEnvironmentNames
 * @param {string[]} workflowReferencedNames
 */
export function requiredEnvironments(repoEnvironmentNames, workflowReferencedNames) {
  const all = new Set([...(repoEnvironmentNames ?? []), ...(workflowReferencedNames ?? [])]);
  for (const exempt of EXEMPT_ENVIRONMENTS) all.delete(exempt);
  return [...all].sort();
}

/**
 * Pure: does one environment's branch-policy configuration actually restrict which ref can get
 * its credential?
 *
 * t/4958: a policy-less environment is reported as informational, not a failing gap, ONLY when
 * it is on CREDENTIAL_LESS_ENVIRONMENTS AND holds 0 secrets AND 0 variables (e.g. `copilot`, the
 * environment GitHub's Copilot coding agent creates). 0/0 alone fails: OIDC trust is keyed on the
 * environment name, so a 0/0 environment can still mint a cloud credential (Tech Lead, #5285).
 * Fail CLOSED whenever the counts aren't both known integers: an unreadable or unprovided count
 * is never read as "credential-less" (same discipline as the existing `missing` arm).
 * @param {{name: string, deploymentBranchPolicy: {protected_branches: boolean, custom_branch_policies: boolean} | null, policyCount: number, missing?: boolean, secretsCount?: number, variablesCount?: number, countsError?: string}} env
 */
export function evaluateEnvironmentBranchPolicy(env) {
  const name = env?.name ?? '(unnamed)';
  if (env?.missing) {
    return { name, pass: false, reason: 'referenced (by a workflow or the repo environment list) but does not exist, or could not be read -- never read a missing/unreadable environment as clean' };
  }
  const policy = env?.deploymentBranchPolicy;
  let noPolicyReason = null;
  if (policy == null) {
    noPolicyReason = 'deployment_branch_policy is null -- no branch restriction configured at all';
  } else {
    const { protected_branches, custom_branch_policies } = policy;
    if (custom_branch_policies && (env.policyCount ?? 0) === 0) {
      noPolicyReason = 'custom_branch_policies is true but 0 branch/tag policies are configured -- the selected-branches list is empty';
    } else if (!custom_branch_policies && !protected_branches) {
      noPolicyReason = 'neither protected_branches nor custom_branch_policies is enabled';
    }
  }
  if (noPolicyReason == null) {
    return { name, pass: true, reason: null };
  }

  if (env?.countsError) {
    return { name, pass: false, reason: `${noPolicyReason}, and this environment's secret/variable counts could not be read (${env.countsError}) -- fail closed, never read an unreadable count as credential-less` };
  }
  const { secretsCount, variablesCount } = env ?? {};
  const countsKnown = Number.isInteger(secretsCount) && Number.isInteger(variablesCount);
  if (!countsKnown) {
    return { name, pass: false, reason: `${noPolicyReason}, and this environment's secret/variable counts were not provided -- fail closed, never read an unknown count as credential-less` };
  }
  if (secretsCount === 0 && variablesCount === 0) {
    const why = CREDENTIAL_LESS_ENVIRONMENTS.get(name);
    if (why) {
      return { name, pass: true, info: true, reason: `${noPolicyReason}, but this environment has 0 secrets and 0 variables and is on the credential-less allowlist (${why}) -- reported as informational only` };
    }
    return { name, pass: false, reason: `${noPolicyReason}; it has 0 secrets and 0 variables, but that does not prove it mints no credential (OIDC trust is keyed on the environment name, and the client id can be a repo variable) and it is not on CREDENTIAL_LESS_ENVIRONMENTS -- any branch could get a credential trusted for this environment` };
  }
  return { name, pass: false, reason: `${noPolicyReason}, and this environment has ${secretsCount} secret(s)/${variablesCount} variable(s) -- a real credential with no branch restriction, any branch can get it` };
}

/** Pure: evaluate every required environment and collect the gaps. */
export function evaluateAll(envs) {
  const results = (envs ?? []).map(evaluateEnvironmentBranchPolicy);
  const gaps = results.filter((r) => !r.pass);
  return { pass: gaps.length === 0, results, gaps };
}
