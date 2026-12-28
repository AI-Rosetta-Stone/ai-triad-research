#!/usr/bin/env node
// .github/scripts/complexity-tickets.mjs
// Turns complexity-budget signal into GitHub issues, so over-budget files get
// scheduled refactor work instead of only a red lint line (both arms are advisory;
// neither blocks a merge).
//
//   report            Upsert ONE tracking issue (label complexity:report) listing the
//                     worst offenders across every complexity baseline, and close any
//                     complexity:refactor issue whose file is shown to be fixed or gone
//                     (see resolution below; t/3639).
//                     Run weekly by .github/workflows/complexity-report.yml.
//
//   file-violations   For each file a CI run flagged (ESLint local/complexity-budget or
//                     PS Test-ComplexityBudget), open a complexity:refactor issue, or
//                     comment on the open one. Inputs are the JSON reports uploaded by
//                     test-electron / complexity-budget (ci.yml job complexity-tickets).
//
// Flags: --dir <reports dir> (file-violations; report: the PowerShell scan's ps-<root>.json
// files), --top <N> (report), --dry-run (print
// writes instead of calling gh). Author-run tests:
//   node --test .github/scripts/complexity-tickets.test.mjs

import { readFileSync, readdirSync, existsSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const REFACTOR_LABEL = 'complexity:refactor'
export const REPORT_LABEL = 'complexity:report'
export const REPORT_TITLE = 'Complexity budget: worst offenders'
const TITLE_PREFIX = 'Complexity: refactor '

// Every baseline the two ratchets enforce. `root` is the directory baseline keys are
// relative to; prefixing it gives the repo-relative path used in issue titles.
export const BASELINES = [
  { baseline: 'lib/eslint-rules/complexity-baseline.json', root: 'taxonomy-editor', lang: 'TypeScript' },
  { baseline: 'lib/eslint-rules/lib-complexity-baseline.json', root: 'lib', lang: 'TypeScript' }, // t/2227: added by #2903 on 10-08 but never listed here, so no lib/ file was ever reported
  { baseline: 'summary-viewer/complexity-baseline.json', root: 'summary-viewer', lang: 'TypeScript' },
  { baseline: 'scripts/complexity-baseline.json', root: 'scripts', lang: 'PowerShell' },
  { baseline: 'workflow-app/complexity-baseline.json', root: 'workflow-app', lang: 'TypeScript' },
  { baseline: 'operations/complexity-baseline.json', root: 'operations', lang: 'PowerShell' },
]

const ESLINT_RULE = 'local/complexity-budget'
// Budget breaches only; config errors (baselineLoadError, thresholdMismatch,
// scanScopeMismatch) are not a file's complexity and must not file refactor tickets.
const ESLINT_BREACH_IDS = new Set(['overThreshold', 'maxExceeded', 'countOverExceeded'])

const toPosix = p => p.split(sep).join('/')

export function issueTitle(path) { return `${TITLE_PREFIX}${path}` }

export function pathFromTitle(title) {
  return title.startsWith(TITLE_PREFIX) ? title.slice(TITLE_PREFIX.length) : null
}

/** Parse one baseline file's JSON into offender rows. */
export function offendersFromBaseline(json, { root, lang }) {
  return Object.entries(json)
    .filter(([key]) => key !== '__meta__')
    .map(([key, v]) => ({ path: `${root}/${key.replace(/\\/g, '/')}`, lang, max: v.max, countOver: v.countOver }))
}

export function loadOffenders(repoRoot, baselines = BASELINES) {
  const rows = []
  for (const b of baselines) {
    const file = join(repoRoot, b.baseline)
    if (!existsSync(file)) {
      console.warn(`WARN complexity-tickets: baseline ${b.baseline} not found; its files are left out of the report`)
      continue
    }
    rows.push(...offendersFromBaseline(JSON.parse(readFileSync(file, 'utf-8')), b))
  }
  return rows
}

export function rankOffenders(rows) {
  return [...rows].sort((a, b) => b.max - a.max || b.countOver - a.countOver || a.path.localeCompare(b.path))
}

/** ESLint `--format json` output → violations, one per breaching message. */
export function violationsFromEslint(results, repoRoot) {
  const out = []
  for (const r of results) {
    for (const m of r.messages ?? []) {
      if (m.ruleId !== ESLINT_RULE || !ESLINT_BREACH_IDS.has(m.messageId)) continue
      out.push({ path: toPosix(relative(repoRoot, r.filePath)), detail: m.message })
    }
  }
  return out
}

/** Test-ComplexityBudget result ({ root, violations }) → violations. */
export function violationsFromPs({ root, violations }) {
  return (violations ?? []).map(v => {
    const o = v.Observed ?? {}
    const detail = v.Reason === 'new-offender'
      ? `File complexity max ${o.max} exceeds threshold (file not in baseline).`
      : `File complexity max ${o.max} / countOver ${o.countOver} exceeds baseline max ${v.Baseline?.max} / countOver ${v.Baseline?.countOver}.`
    return { path: `${root}/${String(v.File).replace(/\\/g, '/')}`, detail }
  })
}

/**
 * The PowerShell scan made for the report: ps-<root>.json files ({ root, violations }) in `dir`.
 * Returns the roots that were scanned and the files still over budget in them.
 */
export function readPsScan(dir) {
  const roots = new Set()
  const over = new Set()
  if (!existsSync(dir)) return { roots, over }
  for (const name of readdirSync(dir)) {
    if (!/^ps-.+\.json$/.test(name)) continue
    const json = JSON.parse(readFileSync(join(dir, name), 'utf-8').replace(/^\uFEFF/, ''))
    roots.add(json.root)
    for (const v of violationsFromPs(json)) over.add(v.path)
  }
  return { roots, over }
}

const NEW_FILE_NOTE = 'Not in the baseline on main: this is a new over-threshold file.'

/**
 * t/3639: why a refactor issue whose file is in no baseline may be closed, or null to leave it open.
 * Being in no baseline is not evidence by itself: a new over-threshold file was never in one.
 */
export function resolution(path, body, { repoRoot, scan }) {
  if (!existsSync(join(repoRoot, path))) return 'no longer exists on main'
  const root = path.split('/')[0]
  if (/\.psm?1$/i.test(path) && scan.roots.has(root)) {
    return scan.over.has(path) ? null : 'measures at or under the threshold on main'
  }
  // Not measured here. An issue filed for a baselined file is resolved when its entry is gone:
  // Update-ComplexityBaseline and the ESLint generator drop an entry only at or under the threshold.
  return String(body ?? '').includes('Recorded on main:') ? 'has left its complexity baseline' : null
}

/** Merge per-message violations into one entry per file. */
export function groupByPath(violations) {
  const byPath = new Map()
  for (const v of violations) {
    const details = byPath.get(v.path) ?? []
    if (!details.includes(v.detail)) details.push(v.detail)
    byPath.set(v.path, details)
  }
  return [...byPath].map(([path, details]) => ({ path, details }))
}

export function readReports(dir, repoRoot) {
  const violations = []
  if (!existsSync(dir)) {
    console.warn(`WARN complexity-tickets: report dir ${dir} does not exist; no violations to file`)
    return violations
  }
  for (const name of readdirSync(dir, { recursive: true })) {
    const file = join(dir, String(name))
    if (!file.endsWith('.json')) continue
    let json
    try {
      json = JSON.parse(readFileSync(file, 'utf-8'))
    } catch (err) {
      console.warn(`WARN complexity-tickets: skipping unreadable report ${file}: ${err.message}`)
      continue
    }
    if (Array.isArray(json)) violations.push(...violationsFromEslint(json, repoRoot))
    else if (json && Array.isArray(json.violations)) violations.push(...violationsFromPs(json))
    else console.warn(`WARN complexity-tickets: skipping ${file}: neither an ESLint result array nor a PS budget result`)
  }
  return violations
}

export function context(env = process.env) {
  return {
    pr: env.PR_NUMBER || '',
    runUrl: env.RUN_URL || '',
    sha: env.COMMIT_SHA || '',
    // t/965: GitHub sets GITHUB_EVENT_NAME on every runner; a push to main (no PR number) only creates missing issues.
    push: !env.PR_NUMBER && env.GITHUB_EVENT_NAME === 'push',
  }
}

function trigger(ctx) {
  const where = ctx.pr ? `PR #${ctx.pr}` : `commit ${ctx.sha.slice(0, 8) || '(unknown)'}`
  return ctx.runUrl ? `${where} ([run](${ctx.runUrl}))` : where
}

export function newIssueBody({ path, details }, baselineRow, ctx) {
  const current = baselineRow
    ? `Recorded on main: max **${baselineRow.max}**, **${baselineRow.countOver}** function(s) over the threshold of 15.`
    : NEW_FILE_NOTE
  return [
    `\`${path}\` hit the complexity budget in ${trigger(ctx)}:`,
    '',
    ...details.map(d => `- ${d}`),
    '',
    current,
    '',
    'The budget only stops the file getting worse, so whoever touches it next pays the cost.',
    'Refactor it below its recorded numbers (extract functions, split the file), then regenerate',
    'the baseline so the ratchet locks in the gain:',
    '',
    '- TypeScript: `node lib/eslint-rules/generate-complexity-baseline.mjs --root <app>/src`',
    '- PowerShell: `Update-ComplexityBaseline`',
    '',
    `Later hits are added as comments. The weekly \`${REPORT_LABEL}\` job closes this issue`,
    'once the file is gone or is shown to be at or under the threshold.',
  ].join('\n')
}

/**
 * One record per PR: every CI run of a PR that still trips the budget would otherwise
 * add a comment. Pushes to main carry no PR number and are always recorded.
 */
export function alreadyRecorded(texts, ctx) {
  if (!ctx.pr) return false
  const marker = new RegExp(`\\bPR #${ctx.pr}\\b`)
  return texts.some(t => marker.test(t))
}

export function repeatComment({ details }, ctx) {
  return [`Hit the budget again in ${trigger(ctx)}:`, '', ...details.map(d => `- ${d}`)].join('\n')
}

/** t/892: two report bodies are the same when they differ only in the `Updated <date>.` stamp. */
export function sameReport(a, b) {
  const norm = s => String(s ?? '').replace(/Updated \d{4}-\d{2}-\d{2}\./, 'Updated <date>.').replace(/\r\n/g, '\n').trim()
  return norm(a) === norm(b)
}

export function reportBody(rows, { top, refactorIssues, date }) {
  const issueFor = new Map(refactorIssues.map(i => [pathFromTitle(i.title), i.number]))
  const byArea = new Map()
  for (const r of rows) {
    const area = r.path.split('/')[0]
    byArea.set(area, (byArea.get(area) ?? 0) + 1)
  }
  // One table per language: PowerShell maxima run an order of magnitude above
  // TypeScript's, so a single ranking would never surface a TypeScript file.
  const tables = [...new Set(rows.map(r => r.lang))].sort().flatMap(lang => {
    const ranked = rankOffenders(rows.filter(r => r.lang === lang))
    return [
      `### ${lang}: top ${Math.min(top, ranked.length)} of ${ranked.length} by worst function`,
      '',
      '| # | File | Max | Fns over 15 | Refactor issue |',
      '|---|---|---|---|---|',
      ...ranked.slice(0, top).map((r, i) =>
        `| ${i + 1} | \`${r.path}\` | ${r.max} | ${r.countOver} | ${issueFor.has(r.path) ? `#${issueFor.get(r.path)}` : '—'} |`),
      '',
    ]
  })
  const lines = [
    `Weekly snapshot of every file over the complexity threshold (15), from the baselines on main. Updated ${date}.`,
    '',
    `**${rows.length}** files over threshold: ${[...byArea].map(([a, n]) => `${a} ${n}`).join(', ')}.`,
    '',
    ...tables,
    `Pick from the top. Open \`${REFACTOR_LABEL}\` issues (filed when a PR trips the budget) are linked;`,
    'the job edits this issue in place each week rather than opening a new one.',
  ]
  return lines.join('\n')
}

// ── gh plumbing ──────────────────────────────────────────────────────────────

// t/675: every call is REST through `gh api`. The `gh issue` / `gh pr` subcommands are
// GraphQL-backed and spent the shared GITHUB_TOKEN GraphQL pool on every CI run (t/563#16);
// `gh api repos/...` spends REST core only. `{owner}/{repo}` is filled in by gh from GH_REPO
// or the checkout. The dry-run lines still read `gh issue ...`: they describe the write and
// are kept as they were.
const REPO = 'repos/{owner}/{repo}'
const ghCli = args => execFileSync('gh', args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] })

/** `run(args)` runs gh and returns its stdout; injectable so tests can record the calls. */
export function makeGh(dryRun, run = ghCli) {
  // A write: the JSON payload goes through a file (--input), so no body text reaches argv.
  const send = (method, path, payload, jq) => {
    const dir = mkdtempSync(join(tmpdir(), 'cx-'))
    const file = join(dir, 'payload.json')
    try {
      writeFileSync(file, JSON.stringify(payload), 'utf-8')
      return run(['api', '-X', method, `${REPO}/${path}`, '--input', file, ...(jq ? ['--jq', jq] : [])])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
  // A paged read: --jq prints one JSON value per line across every page.
  const readLines = (path, fields, jq) => String(run(['api', '-X', 'GET', '--paginate', `${REPO}/${path}`, ...fields.flatMap(f => ['-f', f]), '--jq', jq]))
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  const withBody = (shown, body, write) => {
    if (dryRun) { console.log(`[dry-run] gh ${shown.join(' ')}\n${body}\n`); return '' }
    return write()
  }
  return {
    /** Open issues with the label, newest first (the issues endpoint also returns PRs; they are dropped). `withBody` adds each body (already in the same response, no extra call). */
    list(label, withBody = false) {
      try {
        return readLines('issues', ['state=open', `labels=${label}`, 'per_page=100'], `.[] | select(.pull_request == null) | {number, title${withBody ? ', body' : ''}} | @json`)
      } catch (err) {
        if (!dryRun) throw err
        console.warn(`WARN complexity-tickets: gh issue list failed in dry-run, treating as no open issues: ${err.message}`)
        return []
      }
    },
    ensureLabel(label, color, description) {
      if (dryRun) return
      try { send('POST', 'labels', { name: label, color, description }) }
      catch (err) {
        // gh api prints the 422 body ("code":"already_exists") on stdout.
        const msg = `${err.stdout ?? ''}${err.stderr ?? ''}${err.message}`
        if (!/already.exists/i.test(msg)) console.warn(`WARN complexity-tickets: could not create label ${label}; issue writes may fail: ${msg.trim()}`)
      }
    },
    create: (title, label, body) => withBody(['issue', 'create', '--title', title, '--label', label], body,
      () => send('POST', 'issues', { title, labels: [label], body }, '.html_url')).trim(),
    comment: (n, body) => withBody(['issue', 'comment', String(n)], body, () => send('POST', `issues/${n}/comments`, { body })),
    edit: (n, body) => withBody(['issue', 'edit', String(n)], body, () => send('PATCH', `issues/${n}`, { body })),
    /** Comment, then close as completed (what `gh issue close --reason completed --comment` did). */
    close(n, text) {
      if (dryRun) { console.log(`[dry-run] gh issue close ${n}: ${text}`); return }
      send('POST', `issues/${n}/comments`, { body: text })
      send('PATCH', `issues/${n}`, { state: 'closed', state_reason: 'completed' })
    },
    /** t/892: the files a PR changes (one call per 100 files), so a PR run touches only the issues of its own files. */
    prFiles: n => readLines(`pulls/${n}/files`, ['per_page=100'], '.[] | .filename | @json'),
    /** Issue body + all comment bodies, for "already recorded?" checks. */
    texts(n) {
      try {
        const body = JSON.parse(run(['api', '-X', 'GET', `${REPO}/issues/${n}`, '--jq', '.body | @json']))
        const comments = readLines(`issues/${n}/comments`, ['per_page=100'], '.[] | .body | @json')
        return [body ?? '', ...comments.map(c => c ?? '')]
      } catch (err) {
        console.warn(`WARN complexity-tickets: could not read #${n}; commenting without the duplicate check: ${err.message}`)
        return []
      }
    },
  }
}

/**
 * t/892: on a PR run, keep only the violations in files the PR changed. The reports can list every over-budget file
 * the job saw, and each one cost ~2 issue reads (body + comments) per run: median 458 GITHUB_TOKEN calls a run, 16 runs
 * in one hour (t/788#12). Push to main, the nightly schedule and dispatch carry no PR number and still file for every
 * violation (the full sync). If the PR's file list cannot be read, fall back to the full set with a WARN.
 */
export function scopeToPr(files, gh, ctx) {
  if (!ctx.pr) return files
  let changed
  try { changed = new Set(gh.prFiles(ctx.pr)) }
  catch (err) {
    console.warn(`WARN complexity-tickets: could not read the changed files of PR #${ctx.pr}; filing for every reported violation instead: ${err.message}`)
    return files
  }
  const kept = files.filter(f => changed.has(f.path))
  console.log(`PR #${ctx.pr}: ${kept.length} of ${files.length} reported file(s) are in the PR's changed files; the rest are left to the push and nightly sync.`)
  return kept
}

export function fileViolations({ dir, repoRoot, dryRun, run }) {
  const all = groupByPath(readReports(dir, repoRoot))
  if (all.length === 0) { console.log('No complexity-budget violations reported; nothing to file.'); return }
  const gh = makeGh(dryRun, run)
  const ctx = context()
  const files = scopeToPr(all, gh, ctx)
  if (files.length === 0) { console.log('No violation is in a file this PR changed; no issue calls made.'); return }
  gh.ensureLabel(REFACTOR_LABEL, 'D93F0B', 'File is over its complexity budget; refactor it below baseline')
  const open = new Map(gh.list(REFACTOR_LABEL).map(i => [i.title, i.number]))
  const baseline = new Map(loadOffenders(repoRoot).map(r => [r.path, r]))
  for (const f of files) {
    const title = issueTitle(f.path)
    const existing = open.get(title)
    if (existing) {
      // t/965 B: on push to main the open issue is the signal; no read and no per-commit comment (PR and nightly runs still comment).
      if (ctx.push) { console.log(`${f.path}: #${existing} is open; push to main does not comment`); continue }
      // t/965 A: alreadyRecorded is only ever true with a PR number, so the (expensive, paged) comment read happens only then.
      if (ctx.pr && alreadyRecorded(gh.texts(existing), ctx)) {
        console.log(`${f.path}: #${existing} already records PR #${ctx.pr}; not commenting again`)
        continue
      }
      gh.comment(existing, repeatComment(f, ctx))
      console.log(`${f.path}: commented on #${existing}`)
    } else {
      const url = gh.create(title, REFACTOR_LABEL, newIssueBody(f, baseline.get(f.path), ctx))
      console.log(`${f.path}: opened ${url || '(dry-run)'}`)
    }
  }
}

export function report({ repoRoot, top, dryRun, run, dir = join(repoRoot, 'complexity-reports') }) {
  // t/2214 (PI, D-167): the report lists every language, PowerShell included (t/1570 had left it out).
  const rows = loadOffenders(repoRoot)
  const gh = makeGh(dryRun, run)
  gh.ensureLabel(REPORT_LABEL, '5319E7', 'Weekly complexity-budget offender report')
  gh.ensureLabel(REFACTOR_LABEL, 'D93F0B', 'File is over its complexity budget; refactor it below baseline')

  const offenderPaths = new Set(rows.map(r => r.path))
  const refactorIssues = gh.list(REFACTOR_LABEL, true)
  const scan = readPsScan(dir)
  // Say what was read: the scan step may fail without reddening the run.
  for (const root of new Set(BASELINES.filter(b => b.lang === 'PowerShell').map(b => b.root))) {
    if (scan.roots.has(root)) console.log(`PowerShell scan: read ${root}, ${[...scan.over].filter(p => p.startsWith(`${root}/`)).length} file(s) over budget`)
    else console.warn(`WARN complexity-tickets: no PowerShell scan of ${root} in ${dir}; its new over-threshold files cannot be shown fixed, so their issues stay open`)
  }
  for (const i of refactorIssues) {
    const path = pathFromTitle(i.title)
    if (!path || offenderPaths.has(path)) continue
    const why = resolution(path, i.body, { repoRoot, scan })
    if (!why) continue
    gh.close(i.number, `\`${path}\` ${why}. Closing.`)
    console.log(`${path}: closed #${i.number}`)
  }
  const stillOpen = refactorIssues.filter(i => offenderPaths.has(pathFromTitle(i.title)))

  const body = reportBody(rows, { top, refactorIssues: stillOpen, date: new Date().toISOString().slice(0, 10) })
  const [existing] = gh.list(REPORT_LABEL, true)
  // t/892: skip the PATCH when nothing but the date line changed
  if (existing && sameReport(existing.body, body)) console.log(`Report: #${existing.number} already current; not rewriting`)
  else if (existing) { gh.edit(existing.number, body); console.log(`Report: updated #${existing.number}`) }
  else { console.log(`Report: opened ${gh.create(REPORT_TITLE, REPORT_LABEL, body) || '(dry-run)'}`) }
}

function parseArgs(argv) {
  const [mode, ...rest] = argv
  const opts = { mode, dryRun: false, top: 25, dir: 'complexity-reports' }
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--dry-run') opts.dryRun = true
    else if (rest[i] === '--top') opts.top = Number(rest[++i])
    else if (rest[i] === '--dir') opts.dir = rest[++i]
    else throw new Error(`unknown argument: ${rest[i]}`)
  }
  return opts
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const opts = parseArgs(process.argv.slice(2))
  const repoRoot = process.env.GITHUB_WORKSPACE || process.cwd()
  if (opts.mode === 'report') report({ repoRoot, top: opts.top, dryRun: opts.dryRun, dir: opts.dir })
  else if (opts.mode === 'file-violations') fileViolations({ dir: opts.dir, repoRoot, dryRun: opts.dryRun })
  else {
    console.error('usage: complexity-tickets.mjs <report|file-violations> [--dir D] [--top N] [--dry-run]')
    process.exit(2)
  }
}
