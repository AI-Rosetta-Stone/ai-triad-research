// .github/scripts/complexity-tickets.test.mjs
// Author-run: `node --test .github/scripts/complexity-tickets.test.mjs`
// (matches the check-lockfile-overrides.test.mjs convention: node:test, not CI-wired.)

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import {
  issueTitle, pathFromTitle, offendersFromBaseline, rankOffenders, violationsFromEslint,
  violationsFromPs, groupByPath, readReports, reportBody, newIssueBody, BASELINES, loadOffenders,
  alreadyRecorded, fileViolations, sameReport, report, REFACTOR_LABEL, REPORT_TITLE,
} from './complexity-tickets.mjs'

const ROOT = '/repo'

test('issue title round-trips to the file path', () => {
  const p = 'taxonomy-editor/src/server/routes/ai.ts'
  assert.equal(pathFromTitle(issueTitle(p)), p)
  assert.equal(pathFromTitle('Some other issue'), null)
})

test('baseline rows are prefixed with their root and skip __meta__', () => {
  const rows = offendersFromBaseline(
    { __meta__: { threshold: 15 }, 'src/a.ts': { max: 20, countOver: 2 } },
    { root: 'taxonomy-editor', lang: 'TypeScript' })
  assert.deepEqual(rows, [{ path: 'taxonomy-editor/src/a.ts', lang: 'TypeScript', max: 20, countOver: 2 }])
})

test('ranking: max desc, then countOver desc', () => {
  const ranked = rankOffenders([
    { path: 'a', max: 20, countOver: 1 }, { path: 'b', max: 30, countOver: 1 }, { path: 'c', max: 20, countOver: 3 },
  ])
  assert.deepEqual(ranked.map(r => r.path), ['b', 'c', 'a'])
})

test('ESLint: only budget BREACHES become violations, never config errors or other rules', () => {
  const results = [{
    filePath: '/repo/taxonomy-editor/src/server/routes/diagnostics.ts',
    messages: [
      { ruleId: 'local/complexity-budget', messageId: 'maxExceeded', message: 'File complexity max 20 exceeds baseline max 16.' },
      { ruleId: 'local/complexity-budget', messageId: 'baselineLoadError', message: 'Could not load baseline' },
      { ruleId: 'complexity', messageId: 'complex', message: 'Arrow function has a complexity of 20.' },
    ],
  }]
  assert.deepEqual(violationsFromEslint(results, ROOT), [
    { path: 'taxonomy-editor/src/server/routes/diagnostics.ts', detail: 'File complexity max 20 exceeds baseline max 16.' },
  ])
})

test('PS: regression and new-offender rows map to repo-relative paths', () => {
  const v = violationsFromPs({ root: 'scripts', violations: [
    { File: 'AITriad\\Public\\X.ps1', Reason: 'regression', Observed: { max: 30, countOver: 2 }, Baseline: { max: 25, countOver: 2 } },
    { File: 'New.ps1', Reason: 'new-offender', Observed: { max: 18, countOver: 1 }, Baseline: null },
  ] })
  assert.equal(v[0].path, 'scripts/AITriad/Public/X.ps1')
  assert.match(v[0].detail, /max 30 .* exceeds baseline max 25/)
  assert.match(v[1].detail, /not in baseline/)
})

test('two messages for one file collapse into one issue with both details', () => {
  const grouped = groupByPath([
    { path: 'f.ts', detail: 'max' }, { path: 'f.ts', detail: 'countOver' }, { path: 'f.ts', detail: 'max' },
  ])
  assert.deepEqual(grouped, [{ path: 'f.ts', details: ['max', 'countOver'] }])
})

test('readReports reads both report shapes and skips junk', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cxt-'))
  try {
    writeFileSync(join(dir, 'eslint-summary-viewer.json'), JSON.stringify([{ filePath: '/repo/summary-viewer/src/a.ts', messages: [
      { ruleId: 'local/complexity-budget', messageId: 'overThreshold', message: 'over' }] }]))
    writeFileSync(join(dir, 'ps-scripts.json'), JSON.stringify({ root: 'scripts', violations: [
      { File: 'b.ps1', Reason: 'new-offender', Observed: { max: 16, countOver: 1 } }] }))
    writeFileSync(join(dir, 'broken.json'), '{not json')
    const paths = readReports(dir, ROOT).map(v => v.path).sort()
    assert.deepEqual(paths, ['scripts/b.ps1', 'summary-viewer/src/a.ts'])
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('report: per-language tables capped at top N, linking open refactor issues', () => {
  const rows = [
    { path: 'taxonomy-editor/src/a.ts', lang: 'TypeScript', max: 18, countOver: 2 },
    { path: 'scripts/b.ps1', lang: 'PowerShell', max: 90, countOver: 1 },
    { path: 'scripts/c.ps1', lang: 'PowerShell', max: 80, countOver: 1 },
  ]
  const body = reportBody(rows, { top: 1, date: '2026-10-06',
    refactorIssues: [{ number: 7, title: issueTitle('scripts/b.ps1') }] })
  assert.match(body, /\*\*3\*\* files over threshold: taxonomy-editor 1, scripts 2/)
  assert.match(body, /### PowerShell: top 1 of 2/)
  assert.match(body, /`scripts\/b\.ps1` \| 90 \| 1 \| #7 \|/)
  assert.doesNotMatch(body, /c\.ps1/)
  // A low-max TypeScript file still surfaces despite much larger PowerShell maxima.
  assert.match(body, /### TypeScript: top 1 of 1[\s\S]*`taxonomy-editor\/src\/a\.ts`/)
})

test('new issue body says whether the file is already baselined', () => {
  const ctx = { pr: '2847', runUrl: 'https://x/run', sha: 'abc' }
  assert.match(newIssueBody({ path: 'f.ts', details: ['d'] }, { max: 16, countOver: 1 }, ctx), /Recorded on main: max \*\*16\*\*/)
  assert.match(newIssueBody({ path: 'f.ts', details: ['d'] }, undefined, ctx), /new over-threshold file/)
  assert.match(newIssueBody({ path: 'f.ts', details: ['d'] }, undefined, ctx), /PR #2847 \(\[run\]\(https:\/\/x\/run\)\)/)
})

test('a PR already named on the issue is not recorded twice; other PRs and pushes are', () => {
  const texts = ['`f.ts` hit the complexity budget in PR #2847 ([run](u)):', 'Hit the budget again in PR #2900:']
  assert.equal(alreadyRecorded(texts, { pr: '2847' }), true)
  assert.equal(alreadyRecorded(texts, { pr: '2900' }), true)
  assert.equal(alreadyRecorded(texts, { pr: '284' }), false, 'PR #284 must not match PR #2847')
  assert.equal(alreadyRecorded(texts, { pr: '' }), false, 'pushes to main are always recorded')
})

test('every configured baseline exists in this checkout (catches a moved baseline)', () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
  const rows = loadOffenders(repoRoot, BASELINES)
  assert.ok(rows.length > 0)
  for (const b of BASELINES) assert.ok(rows.some(r => r.path.startsWith(`${b.root}/`)) || b.root === 'operations',
    `${b.baseline} produced no rows`)
})

// t/2227: lib-complexity-baseline.json was added on 10-08 and never put in BASELINES, so the weekly report never listed a lib/ file.
// Guard: every tracked *complexity-baseline*.json is in BASELINES or on this named exclusion list (empty today; add a path WITH a reason).
const BASELINE_EXCLUSIONS = {}
test('t/2227: every tracked *complexity-baseline*.json is in BASELINES or on a named exclusion', () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
  const tracked = execFileSync('git', ['ls-files', '--', '*complexity-baseline*.json'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true })
    .split('\n').map(s => s.trim()).filter(Boolean)
  assert.ok(tracked.length >= 6, `expected at least the six known baselines, got ${tracked.join(', ')}`)
  const known = new Set([...BASELINES.map(b => b.baseline), ...Object.keys(BASELINE_EXCLUSIONS)])
  for (const f of tracked) assert.ok(known.has(f), `${f} is a complexity baseline that the weekly report does not read: add it to BASELINES in complexity-tickets.mjs, or to BASELINE_EXCLUSIONS with a reason`)
  for (const [f, why] of Object.entries(BASELINE_EXCLUSIONS)) assert.ok(why && tracked.includes(f), `exclusion ${f} needs a reason and a tracked file`)
})

test('t/2227: a lib/ baseline row is reported with its lib/ path and the lib file in the report body', () => {
  const rows = offendersFromBaseline({ __meta__: {}, 'debate/turnPipeline/runTurn.ts': { max: 418, countOver: 9 } }, BASELINES.find(b => b.root === 'lib'))
  assert.deepEqual(rows.map(r => r.path), ['lib/debate/turnPipeline/runTurn.ts'])
  const body = reportBody(rows, { top: 5, refactorIssues: [], date: '2026-12-15' })
  assert.match(body, /`lib\/debate\/turnPipeline\/runTurn\.ts` \| 418 \| 9 \|/)
  assert.match(body, /lib 1/)
})

test('t/2227: the real lib baseline is read by loadOffenders (at least one lib/ row)', () => {
  const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
  const rows = loadOffenders(repoRoot, BASELINES)
  assert.ok(rows.some(x => x.path.startsWith('lib/')), 'the lib baseline contributes at least one lib/ row')
})

// ── t/892: a PR run touches only the issues of the files the PR changed ──
function fakeRun({ open = [], prFiles = [], comments = {} } = {}) {
  const calls = []
  const run = args => {
    calls.push(args.join(' '))
    const path = args.find(a => a.startsWith('repos/')) ?? ''
    if (/\/pulls\/\d+\/files/.test(path)) return prFiles.map(f => JSON.stringify(f)).join('\n')
    if (/\/issues\/\d+\/comments/.test(path) && !args.includes('POST')) return (comments[path.match(/issues\/(\d+)/)[1]] ?? []).map(c => JSON.stringify(c)).join('\n')
    if (/\/issues\/\d+$/.test(path) && args.includes('GET')) return JSON.stringify('')
    if (/\/issues$/.test(path) && args.includes('GET')) return open.map(i => JSON.stringify(i)).join('\n')
    return ''
  }
  return { calls, run }
}
const issueCalls = calls => calls.filter(c => /issues/.test(c))
function withReports(files, env, body) {
  const dir = mkdtempSync(join(tmpdir(), 'cxt-'))
  const saved = { ...process.env }
  const origLog = console.log
  console.log = () => {}
  try {
    writeFileSync(join(dir, 'ps.json'), JSON.stringify({ root: 'scripts', violations: files.map(File => ({ File, Reason: 'new-offender', Observed: { max: 16, countOver: 1 } })) }))
    for (const k of ['PR_NUMBER', 'RUN_URL', 'COMMIT_SHA', 'GITHUB_EVENT_NAME']) delete process.env[k]
    Object.assign(process.env, env)
    return body(dir)
  } finally { console.log = origLog; process.env = saved; rmSync(dir, { recursive: true, force: true }) }
}

test('t/892: a PR that changes file A reads and writes only the issue of A, even when the reports list 100 other files', () => {
  const others = Array.from({ length: 100 }, (_, i) => `other${i}.ps1`)
  const open = [{ number: 11, title: 'Complexity: refactor scripts/a.ps1' }, ...others.map((o, i) => ({ number: 100 + i, title: `Complexity: refactor scripts/${o}` }))]
  const { calls, run } = fakeRun({ open, prFiles: ['scripts/a.ps1', 'README.md'] })
  withReports(['a.ps1', ...others], { PR_NUMBER: '5' }, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run }))
  const reads = calls.filter(c => /issues\/\d+(\/comments)?( |$)/.test(c) && !c.includes('POST') && !c.includes('PATCH'))
  assert.ok(reads.length > 0 && reads.every(c => /issues\/11(\/|\b)/.test(c)), 'only issue 11 is read: ' + reads.join(' | '))
  assert.ok(calls.some(c => c.includes('POST') && /issues\/11\/comments/.test(c)), 'the issue of A gets the comment')
  assert.ok(calls.every(c => !/issues\/1\d\d\b/.test(c)), 'no other issue is touched')
  assert.ok(calls.length < 12, `a handful of calls, not ~2 per reported file: ${calls.length}`)
})

test('t/892: a PR that changes no file with a violation makes NO issue call at all (not even the label or the list)', () => {
  const { calls, run } = fakeRun({ prFiles: ['docs/x.md'] })
  withReports(['a.ps1', 'b.ps1'], { PR_NUMBER: '5' }, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run }))
  assert.deepEqual(issueCalls(calls), [], 'zero issue calls')
  assert.equal(calls.length, 1, 'only the PR file list was read')
})

test('t/892: a run with no PR number and no push event (the nightly schedule) still files for every violation: the full sync', () => {
  const { calls, run } = fakeRun({ open: [{ number: 7, title: 'Complexity: refactor scripts/a.ps1' }] })
  withReports(['a.ps1', 'b.ps1'], { GITHUB_EVENT_NAME: 'schedule' }, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run }))
  assert.ok(calls.every(c => !/pulls\//.test(c)), 'no PR file list read')
  assert.ok(calls.some(c => /issues\/7\/comments/.test(c) && c.includes('POST')), 'a: comment on the open issue')
  assert.ok(calls.some(c => c.includes('POST') && /\/issues( |$)/.test(c)), 'b: new issue')
})

test('t/892: an unreadable PR file list falls back to the full set with a WARN, never silently drops violations', () => {
  const warns = []
  const orig = console.warn
  console.warn = m => warns.push(String(m))
  try {
    const run = args => { if (args.some(a => /pulls\/\d+\/files/.test(a))) throw new Error('boom'); return '' }
    withReports(['a.ps1'], { PR_NUMBER: '9' }, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run }))
  } finally { console.warn = orig }
  assert.ok(warns.some(w => /could not read the changed files of PR #9; filing for every reported violation/.test(w)), warns.join('\n'))
})

test('t/892: no-op writes are skipped: a report whose only difference is the date is the same; a changed one is not', () => {
  const body = d => `Weekly snapshot of every file over the complexity threshold (15), from the baselines on main. Updated ${d}.\n\nrows`
  assert.equal(sameReport(body('2026-11-01'), body('2026-12-01')), true)
  assert.equal(sameReport(body('2026-11-01'), body('2026-12-01').replace('rows', 'more rows')), false)
  assert.equal(sameReport(undefined, body('2026-12-01')), false)
})

test('t/892: the complexity-tickets job also runs on the nightly schedule (the full sync), and its step passes the PR number', () => {
  const yml = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const job = /^ {2}complexity-tickets:\n([\s\S]*?)^ {2}ci-gate:/m.exec(yml)[1]
  assert.match(job, /github\.event_name == 'push' \|\| github\.event_name == 'schedule' \|\|/)
  assert.match(job, /PR_NUMBER: \$\{\{ github\.event\.pull_request\.number \}\}/)
})

// ── t/965: push to main creates missing issues only; the nightly keeps its comment without the wasted read ──
const openA = [{ number: 7, title: 'Complexity: refactor scripts/a.ps1' }]
const isRead = c => /issues\/\d+(\/comments)?( |$)/.test(c) && !c.includes('POST') && !c.includes('PATCH')
const runFile = (env, fake) => withReports(['a.ps1', 'b.ps1'], env, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run: fake.run }))

test('t/965 B: push to main on a file with an open issue makes NO issue GET, NO comments GET and NO comment', () => {
  const fake = fakeRun({ open: openA })
  runFile({ GITHUB_EVENT_NAME: 'push' }, fake)
  assert.deepEqual(fake.calls.filter(isRead).filter(c => /issues\/7/.test(c)), [], 'no read of issue 7')
  assert.ok(fake.calls.every(c => !/issues\/7\/comments/.test(c)), 'no comment call on issue 7: ' + fake.calls.join(' | '))
})

test('t/965 B: push to main on a file with no issue opens exactly one issue (the repair is kept)', () => {
  const fake = fakeRun({ open: openA })
  runFile({ GITHUB_EVENT_NAME: 'push' }, fake)
  const creates = fake.calls.filter(c => c.includes('POST') && /\/issues( |$)/.test(c))
  assert.equal(creates.length, 1, creates.join(' | '))
})

test('t/965 B: push to main with every issue already open makes only the label call and one list read', () => {
  const open = [{ number: 7, title: 'Complexity: refactor scripts/a.ps1' }, { number: 8, title: 'Complexity: refactor scripts/b.ps1' }]
  const fake = fakeRun({ open })
  runFile({ GITHUB_EVENT_NAME: 'push' }, fake)
  assert.ok(fake.calls.length <= 2, 'label + list only: ' + fake.calls.join(' | '))
})

test('t/965 A: the nightly schedule comments once per open issue and makes NO texts read (no issue GET, no comments GET)', () => {
  const fake = fakeRun({ open: openA })
  runFile({ GITHUB_EVENT_NAME: 'schedule' }, fake)
  assert.deepEqual(fake.calls.filter(isRead).filter(c => /issues\/7/.test(c)), [], 'no read of issue 7')
  assert.equal(fake.calls.filter(c => c.includes('POST') && /issues\/7\/comments/.test(c)).length, 1, 'one comment on #7')
})

test('t/965: a PR run is unchanged: it reads the texts and a PR already recorded on the issue is not commented again', () => {
  const fake = fakeRun({ open: openA, prFiles: ['scripts/a.ps1'], comments: { 7: ['Hit the budget again in PR #5:'] } })
  withReports(['a.ps1'], { PR_NUMBER: '5', GITHUB_EVENT_NAME: 'pull_request' }, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run: fake.run }))
  assert.ok(fake.calls.some(c => /issues\/7\/comments/.test(c) && !c.includes('POST')), 'comments were read')
  assert.ok(fake.calls.every(c => !(c.includes('POST') && /issues\/7\/comments/.test(c))), 'no repeat comment')
})

test('t/965: a PR run on a different PR still reads and comments; a PR number beats a push event name', () => {
  const fake = fakeRun({ open: openA, prFiles: ['scripts/a.ps1'] })
  withReports(['a.ps1'], { PR_NUMBER: '6', GITHUB_EVENT_NAME: 'push' }, dir => fileViolations({ dir, repoRoot: '/repo', dryRun: false, run: fake.run }))
  assert.ok(fake.calls.some(c => /issues\/7\/comments/.test(c) && !c.includes('POST')), 'texts read')
  assert.ok(fake.calls.some(c => c.includes('POST') && /issues\/7\/comments/.test(c)), 'comment posted')
})

test('t/965: the job step passes no event override: the script reads the runner-provided GITHUB_EVENT_NAME (no ci.yml change needed)', () => {
  const script = readFileSync(new URL('./complexity-tickets.mjs', import.meta.url), 'utf8')
  assert.match(script, /env.GITHUB_EVENT_NAME === 'push'/)
})

// ── t/2214 (D-167): the weekly report includes PowerShell, and must not close open PowerShell issues ──
function runReport(open) {
  const repo = mkdtempSync(join(tmpdir(), 'cxr-'))
  const put = (rel, obj) => { const f = join(repo, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(obj)) }
  put('lib/eslint-rules/complexity-baseline.json', { __meta__: {}, 'src/a.ts': { max: 30, countOver: 2 }, 'src/b.ts': { max: 20, countOver: 1 } })
  put('scripts/complexity-baseline.json', { __meta__: {}, 'x.ps1': { max: 99, countOver: 4 }, 'm.psm1': { max: 50, countOver: 1 } })
  const writes = []
  const run = args => {
    const i = args.indexOf('--input')
    if (i >= 0) writes.push({ method: args[args.indexOf('-X') + 1], path: args.find(a => a.startsWith('repos/')), payload: JSON.parse(readFileSync(args[i + 1], 'utf-8')) })
    if (args.includes(`labels=${REFACTOR_LABEL}`)) return open.map(x => JSON.stringify(x)).join('\n')
    return ''
  }
  const origLog = console.log
  console.log = () => {}
  try { report({ repoRoot: repo, top: 1, dryRun: false, run }) } finally { console.log = origLog; rmSync(repo, { recursive: true, force: true }) }
  return writes
}

test('t/2214: the report body lists .ps1 and .psm1 rows in a PowerShell table, says nothing about excluding them, and keeps the TypeScript table', () => {
  const writes = runReport([])
  const created = writes.find(w => w.method === 'POST' && /\/issues$/.test(w.path) && w.payload.title === REPORT_TITLE)
  assert.ok(created, 'the report issue is created')
  const body = created.payload.body
  assert.match(body, /### PowerShell: top 1 of 2[\s\S]*`scripts\/x\.ps1`/)
  assert.match(body, /\*\*4\*\* files over threshold: taxonomy-editor 2, scripts 2./)
  assert.doesNotMatch(body, /PowerShell excluded/)
  assert.match(body, /### TypeScript: top 1 of 2[\s\S]*`taxonomy-editor\/src\/a\.ts`/)
  assert.doesNotMatch(body, /b\.ts/)
})

test('t/2215: end to end, the PowerShell row links its open refactor issue, a TypeScript row links its own, and the tables run PowerShell then TypeScript', () => {
  const writes = runReport([
    { number: 11, title: issueTitle('scripts/x.ps1') },
    { number: 12, title: issueTitle('taxonomy-editor/src/a.ts') },
  ])
  const body = writes.find(w => w.method === 'POST' && w.payload.title === REPORT_TITLE).payload.body
  assert.match(body, /`scripts\/x\.ps1` \| 99 \| 4 \| #11 \|/)
  assert.match(body, /`taxonomy-editor\/src\/a\.ts` \| 30 \| 2 \| #12 \|/)
  assert.ok(body.indexOf('### PowerShell:') >= 0 && body.indexOf('### PowerShell:') < body.indexOf('### TypeScript:'), 'languages are listed in alphabetical order')
})

test('t/2214: a .psm1 row is listed too when the PowerShell table shows more rows', () => {
  const repo = mkdtempSync(join(tmpdir(), 'cxr-'))
  const put = (rel, obj) => { const f = join(repo, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, JSON.stringify(obj)) }
  put('scripts/complexity-baseline.json', { __meta__: {}, 'x.ps1': { max: 99, countOver: 4 }, 'm.psm1': { max: 50, countOver: 1 } })
  const writes = []
  const run = args => {
    const i = args.indexOf('--input')
    if (i >= 0) writes.push({ method: args[args.indexOf('-X') + 1], path: args.find(a => a.startsWith('repos/')), payload: JSON.parse(readFileSync(args[i + 1], 'utf-8')) })
    return ''
  }
  const origLog = console.log
  console.log = () => {}
  try { report({ repoRoot: repo, top: 5, dryRun: false, run }) } finally { console.log = origLog; rmSync(repo, { recursive: true, force: true }) }
  const body = writes.find(w => w.method === 'POST' && w.payload.title === REPORT_TITLE).payload.body
  assert.match(body, /`scripts\/x\.ps1`/)
  assert.match(body, /`scripts\/m\.psm1`/)
})

test('t/2214: an open PowerShell refactor issue stays open while its file is baselined; resolved files still close', () => {
  const writes = runReport([
    { number: 1, title: issueTitle('scripts/x.ps1') },
    { number: 2, title: issueTitle('scripts/m.psm1') },
    { number: 3, title: issueTitle('taxonomy-editor/src/gone.ts') },
    { number: 4, title: issueTitle('scripts/resolved.ps1') },
    { number: 5, title: issueTitle('taxonomy-editor/src/a.ts') },
  ])
  const closed = writes.filter(w => w.method === 'PATCH' && w.payload.state === 'closed').map(w => Number(w.path.match(/issues\/(\d+)/)[1]))
  assert.deepEqual(closed.sort(), [3, 4], 'baselined PS issues (1, 2) and the still-offending TS issue (5) stay open; files that left every baseline close')
})

// ── t/3639: being in no baseline is not evidence that a file was fixed ──
function runClose({ files = [], scans = {}, open }) {
  const repo = mkdtempSync(join(tmpdir(), 'cxc-'))
  const put = (rel, text) => { const f = join(repo, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text) }
  for (const f of files) put(f, '')
  for (const [root, over] of Object.entries(scans)) {
    // A BOM, as Windows PowerShell writes it.
    put(`complexity-reports/ps-${root}.json`, '\uFEFF' + JSON.stringify({ root, violations: over.map(File => ({ File, Reason: 'new-offender', Observed: { max: 40 } })) }))
  }
  const closed = []
  const run = args => {
    if (args.includes(`labels=${REFACTOR_LABEL}`)) return open.map(([path, body], n) => JSON.stringify({ number: n + 1, title: issueTitle(path), body })).join('\n')
    const i = args.indexOf('--input')
    if (i >= 0 && JSON.parse(readFileSync(args[i + 1], 'utf-8')).state === 'closed') closed.push(Number(args.find(a => a.startsWith('repos/')).split('/').pop()))
    return ''
  }
  const saved = [console.log, console.warn]
  console.log = console.warn = () => {}
  try { report({ repoRoot: repo, top: 1, dryRun: false, run }) } finally { [console.log, console.warn] = saved; rmSync(repo, { recursive: true, force: true }) }
  return closed.map(n => open[n - 1][0])
}
const asNew = newIssueBody({ path: 'x', details: [] }, undefined, { sha: '', pr: '', runUrl: '' })
const asBaselined = newIssueBody({ path: 'x', details: [] }, { max: 30, countOver: 1 }, { sha: '', pr: '', runUrl: '' })

test('t/3639: a new over-threshold PowerShell file is in no baseline but its issue stays open', () => {
  const path = 'operations/devops/A.ps1'
  assert.deepEqual(runClose({ files: [path], scans: { operations: ['devops/A.ps1'] }, open: [[path, asNew]] }), [])
})

test('t/3639: it closes once the scan finds it under the threshold, or the file is gone', () => {
  const kept = 'scripts/AITriad/Private/Fixed.ps1'
  const gone = 'scripts/Gone.ps1'
  assert.deepEqual(runClose({ files: [kept], scans: { scripts: [] }, open: [[kept, asNew], [gone, asNew]] }), [kept, gone])
})

test('t/3639: with no scan, a new file stays open and a once-baselined one still closes', () => {
  const ps = 'scripts/New.ps1'
  const ts = 'taxonomy-editor/src/new.ts'
  const was = 'taxonomy-editor/src/was.ts'
  assert.deepEqual(runClose({ files: [ps, ts, was], open: [[ps, asNew], [ts, asNew], [was, asBaselined]] }), [was])
})

test('t/3639: a scan of one tree says nothing about the other', () => {
  const path = 'operations/B.psm1'
  assert.deepEqual(runClose({ files: [path], scans: { scripts: [] }, open: [[path, asNew]] }), [])
})

test('t/3639: the weekly workflow measures both PowerShell trees before the report runs', () => {
  const yml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'workflows', 'complexity-report.yml'), 'utf-8')
  assert.match(yml, /foreach \(\$root in 'scripts', 'operations'\)/)
  assert.ok(yml.indexOf('Test-ComplexityBudget -Path') < yml.indexOf('complexity-tickets.mjs report'))
})

test('t/3639: the run log says which PowerShell trees were read and warns for a missing one', () => {
  const lines = []
  const repo = mkdtempSync(join(tmpdir(), 'cxl-'))
  mkdirSync(join(repo, 'complexity-reports'))
  writeFileSync(join(repo, 'complexity-reports', 'ps-scripts.json'), JSON.stringify({ root: 'scripts', violations: [{ File: 'a.ps1', Observed: { max: 40 } }] }))
  const saved = [console.log, console.warn]
  console.log = console.warn = m => lines.push(m)
  try { report({ repoRoot: repo, top: 1, dryRun: false, run: () => '' }) } finally { [console.log, console.warn] = saved; rmSync(repo, { recursive: true, force: true }) }
  assert.ok(lines.includes('PowerShell scan: read scripts, 1 file(s) over budget'))
  assert.ok(lines.some(l => /^WARN .*no PowerShell scan of operations/.test(l)))
})
