// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1095 part 3: `verify.mjs --mutation`. Does the packet's testCommand DEFEND the function it asks a model to refactor?
//
// Spec: Quality's, t/1067#23 (the harness rules, the fault set and the bar), with the DevOps Lead's mechanics, t/1095#3. Taken as written:
//  - runs on the ORIGINAL code (the packet file must equal HEAD), never on a refactor; mutates only lines inside the packet function's
//    HEAD range startLine..endLine; never touches a test file; one mutant per run, one test-command run each;
//  - restores the file byte-for-byte after every mutant and checks the bytes (sha256), not just the text;
//  - a mutant that does not parse is INVALID (reported, never counted as killed); KILLED = the command fails or errors for any reason but a
//    harness error (a command that cannot start is an error, not a kill); SURVIVED = the whole command passes; a timeout is KILLED only
//    because the unmutated run finished inside the same timeout (checked first);
//  - the fault set: S1 string literal, S2 level/enum literal, C1 condition negate, C2 guard drop, B1 branch collapse, T1 throw/catch,
//    R1 return value, E1 effect drop, O1 order/arith; every applicable site, deterministic order by line, cap 20; operators with no site
//    are listed as skipped. Over the cap (t/1144) the 20 are STRATIFIED: the function's lines are split into 4 equal bands and the sample is
//    drawn round-robin from them in a seeded, reproducible order (a long function is judged on its whole extent, not its first 20 sites);
//    the gate line reports `bands=covered/4`; a function with 20 sites or fewer keeps all of them;
//  - bar: kill rate >= 80% over the valid mutants AND at least 5 valid mutants (fewer: too small to judge by this method).
//    For pure-delegation wrappers and equivalent-by-evidence, see GATE.md (t/1643#18).
// Where this file differs from Quality's text: (1) the run is capped (default 10 minutes, --mutation-cap-min): past it the answer is
// UNKNOWN (exit 2), never a guessed percentage (Lead, t/1095#3); (2) the minimum is Quality's 5, not the 3 in the Lead's note (Quality's wins);
// (3) a packet whose characterizationTest does not exist yet has no defending test by definition: `mutation=n/a`, FAIL (the driver says
// UNDEFENDED); it gets past by the owner or TL writing the test and regenerating the packet, never by the model judging its own test.
// t/1304: a .ps1 packet gets the same nine operators, with sites and the INVALID (does not parse) check taken from PowerShell's own parser (mutation-ps.mjs,
// ps-mutants.ps1); `&&` and `||` are never sites there. Everything after site generation (sampling, scoring, restore) is shared and unchanged.
// Read-only otherwise: it writes only the packet file in the packet's own worktree, and puts it back.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { actionableError, isPsFile, isTsFile, parseTs } from './measure.mjs';
import { psSites, psParseErrorCounts } from './mutation-ps.mjs';
import { assertSafeTarget, withMutant } from './safe-mutant-write.mjs';
import { journalDirOf, recoverMutants } from './mutant-journal.mjs';   // t/2362: EVERY write of a mutant and its restore goes through this module (t/2355: a mutant script overwrote the user-scope Pester.ps1)

export const MIN_VALID_MUTANTS = 5;
export const KILL_BAR = 0.8;
export const MAX_MUTANTS = 20;
export const DEFAULT_CAP_MIN = 10;
export const DEFAULT_PS_CAP_MIN = 15;   // t/1304 (TL p/9#1413): a Pester file runs a whole file per mutant; the one real run took 386 s of 600
export const EXHAUSTIVE_MAX = 150;   // t/2078 (TL p/374#156): a range with this many mutable sites or fewer runs EVERY site (no sample), so its verdict moves only with code or tests
export const BANDS = 4;   // t/1144: the line bands a capped sample is stratified over
export const OPERATORS = Object.freeze(['S1', 'S2', 'C1', 'C2', 'B1', 'T1', 'R1', 'E1', 'O1']);

const LEVEL_SWAP = { warn: 'error', info: 'error', error: 'warn' };
const ENUM_KEYS = new Set(['type', 'component', 'location', 'goal']);
const BINARY_SWAP = { '<': '<=', '<=': '<', '>': '>=', '>=': '>', '+': '-', '-': '+', '===': '!==', '!==': '===', '==': '!=', '!=': '==' };
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const clip = (s, n = 70) => { const t = oneLine(s); return t.length > n ? `${t.slice(0, n - 3)}...` : t; };

/** Every direct child node of a node, with the child's parent set (the parser leaves no parent links). */
function childNodes(n) {
  const out = [];
  for (const [k, v] of Object.entries(n)) {
    if (k === 'parent' || k === 'loc' || k === 'range' || k === 'tokens' || k === 'comments') continue;
    for (const c of Array.isArray(v) ? v : [v]) if (c && typeof c.type === 'string') out.push(c);
  }
  return out;
}

/**
 * PURE (given an AST). Every applicable mutant site inside [startLine, endLine] (the node must lie entirely inside), as
 * { op, start, end, replacement, line }, sorted by line then offset, capped at MAX_MUTANTS. `skipped`: operators with no site at all.
 */
export function generateMutants(ast, source, { startLine, endLine, mutation }, cap = MAX_MUTANTS, exhaustiveMax = EXHAUSTIVE_MAX) {
  const all = [];
  const add = (op, node, replacement, range = node.range) => all.push({ op, start: range[0], end: range[1], replacement, line: node.loc.start.line });
  const text = (n) => source.slice(n.range[0], n.range[1]);
  const jumps = (s) => s && (s.type === 'ReturnStatement' || s.type === 'ThrowStatement');
  const visit = (n, parent) => {
    const inside = n.loc && n.loc.start.line >= startLine && n.loc.end.line <= endLine;
    if (inside) {
      switch (n.type) {
        case 'Literal':
          if (typeof n.value === 'string' && n.value.length >= 1 && !/^(ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration)$/.test(parent?.type ?? '')
            && !(parent?.type === 'Property' && parent.key === n) && !(parent?.type === 'MemberExpression' && parent.property === n)) {
            const q = n.raw[0];
            if (parent?.type === 'Property' && parent.value === n && parent.key?.type === 'Identifier' && ENUM_KEYS.has(parent.key.name)) {
              add('S2', n, `${n.raw.slice(0, -1)}X${q}`);
            } else if (LEVEL_SWAP[n.value]) {
              add('S2', n, `${q}${LEVEL_SWAP[n.value]}${q}`);
            } else if (n.value.length >= 4 && n.raw.length === n.value.length + 2) {
              add('S1', n, `${q}zzz${n.raw.slice(2)}`);
            }
          }
          break;
        case 'TemplateElement': {
          const s = n.range[0] + 1;
          if (n.value.cooked && parent?.parent?.type !== 'TaggedTemplateExpression' && source[s] === n.value.cooked[0] && !n.value.raw.includes('\\')) {
            all.push({ op: 'S1', start: s, end: s + 1, replacement: 'zzz', line: n.loc.start.line });
          }
          break;
        }
        case 'IfStatement':
          add('C1', n.test, `!(${text(n.test)})`);
          if (!n.alternate && (jumps(n.consequent) || (n.consequent.type === 'BlockStatement' && n.consequent.body.length === 1 && jumps(n.consequent.body[0])))) add('C2', n, ';');
          break;
        case 'LogicalExpression': {
          if (n.operator === '&&' || n.operator === '||') {
            const between = source.slice(n.left.range[1], n.right.range[0]);
            const at = between.indexOf(n.operator);
            if (at >= 0) all.push({ op: 'C1', start: n.left.range[1] + at, end: n.left.range[1] + at + 2, replacement: n.operator === '&&' ? '||' : '&&', line: n.loc.start.line });
          }
          break;
        }
        case 'ConditionalExpression':
          add('B1', n, `(${text(n.consequent)})`);
          add('B1', n, `(${text(n.alternate)})`);
          break;
        case 'ThrowStatement':
          if (n.argument?.type === 'Identifier') add('T1', n, ';');
          break;
        case 'CatchClause':
          if (n.param?.type === 'Identifier') {
            for (const st of n.body.body) {
              if (st.type !== 'ExpressionStatement') continue;
              if (st.expression.type === 'AssignmentExpression') add('T1', st, ';');
              add('T1', st, `throw ${n.param.name};`);
            }
          }
          break;
        case 'ReturnStatement':
          if (n.argument && !(n.argument.type === 'Identifier' && n.argument.name === 'undefined')) add('R1', n.argument, 'undefined');
          break;
        case 'ExpressionStatement': {
          const e = n.expression.type === 'AwaitExpression' ? n.expression.argument : n.expression;
          if (e.type === 'CallExpression' && !n.directive && parent?.type !== 'CatchClause') add('E1', n, ';');
          break;
        }
        case 'BinaryExpression': {
          const swap = BINARY_SWAP[n.operator];
          if (swap) {
            const between = source.slice(n.left.range[1], n.right.range[0]);
            const at = between.indexOf(n.operator);
            if (at >= 0) all.push({ op: 'O1', start: n.left.range[1] + at, end: n.left.range[1] + at + n.operator.length, replacement: swap, line: n.loc.start.line });
          }
          break;
        }
        default:
      }
    }
    for (const c of childNodes(n)) { c.parent = n; visit(c, n); }
  };
  visit(ast, null);
  return finishSites(all, source, { startLine, endLine, mutation }, cap, exhaustiveMax);
}

/**
 * PURE. The language-independent tail of site generation (t/1304: shared by the TS and PowerShell generators): sort by line, drop duplicate
 * sites, draw the stratified sample, number the mutants, and list the operators that had no site.
 */
export function finishSites(all, source, { startLine, endLine, mutation }, cap = MAX_MUTANTS, exhaustiveMax = EXHAUSTIVE_MAX) {
  all.sort((a, b) => a.line - b.line || a.start - b.start || a.op.localeCompare(b.op) || a.replacement.localeCompare(b.replacement));
  const seen = new Set();
  const unique = all.filter((m) => { const k = `${m.start}:${m.end}:${m.replacement}`; if (seen.has(k)) return false; seen.add(k); return true; });
  // t/2078 (TL p/374#156): the draw is seeded by the SITES, not the range's raw text: each site's operator, its original code (whitespace collapsed)
  // and its replacement. Comments make no sites and whitespace is collapsed, so a comment-only or formatting commit draws the same set; a code edit
  // changes the sites and so the draw.
  const seedText = sampleSeed(unique, source);
  // t/2078: exhaustive at or under exhaustiveMax sites, or when the packet says `mutation: "all"`; a sample of `cap` otherwise.
  const exhaustive = mutation === 'all' || unique.length <= exhaustiveMax;
  const { picked, bands } = stratifiedSample(unique, { startLine, endLine, cap: exhaustive ? Math.max(unique.length, 1) : cap, seedText });
  const mutants = picked.map((m, i) => ({ ...m, id: i + 1, before: clip(source.slice(m.start, m.end)), after: clip(m.replacement) }));
  const used = new Set(unique.map((m) => m.op));
  return { mutants, totalSites: unique.length, skipped: OPERATORS.filter((o) => !used.has(o)), bands, exhaustive };
}

/** PURE (t/2078). The sample's seed: each site's operator, its original code and its replacement (whitespace collapsed), one site per line, in site order. */
export function sampleSeed(sites, source) {
  return sites.map((m) => `${m.op}|${oneLine(source.slice(m.start, m.end))}|${oneLine(m.replacement)}`).join(String.fromCharCode(10));
}

/** mulberry32: a small seeded PRNG, so the same input always draws the same sample (no Math.random). */
function seededRandom(seedText) {
  let a = crypto.createHash('sha256').update(seedText).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * PURE (t/1144). At most `cap` of the sites, STRATIFIED over the function: [startLine, endLine] is split into N = min(cap, BANDS) equal line
 * bands (t/2078: equal runs of the distinct lines that hold sites, so comment and blank lines move no boundary), and the sample is drawn round-robin from the bands (each band's sites in a seeded, reproducible order), so a long function is
 * judged on its whole extent, not on its first `cap` sites in source order. A function with `cap` sites or fewer keeps ALL of them. The
 * result is sorted by line (then offset) again. The draw WEIGHTS by band: bands are equal in site lines, not in sites, so a band with few sites is
 * fully sampled while a dense one is thinned; `bands` says how many bands were covered, not how evenly. The seed is the function's whole text (t/2078: the sites' operator, code and replacement, whitespace collapsed; see finishSites). `bands`: { covered, of } = bands that contributed a mutant, of N.
 */
export function stratifiedSample(sites, { cap = MAX_MUTANTS, seedText = '' } = {}) {
  const n = Math.max(1, Math.min(cap, BANDS));
  // t/2078: the bands split the DISTINCT LINES THAT HOLD SITES into n equal runs (in line order), so a comment or blank line added inside the range
  // shifts no boundary; they still span the whole function, front to back.
  const siteLines = [...new Set(sites.map((m) => m.line))].sort((a, b) => a - b);
  const rank = new Map(siteLines.map((l, i) => [l, i]));
  const bandOf = (m) => Math.min(n - 1, Math.floor((rank.get(m.line) * n) / Math.max(1, siteLines.length)));
  const order = (a, b) => a.line - b.line || a.start - b.start || a.op.localeCompare(b.op) || a.replacement.localeCompare(b.replacement);
  let picked = sites;
  if (sites.length > cap) {
    const rnd = seededRandom(seedText);
    const lists = Array.from({ length: n }, () => []);
    for (const m of sites) lists[bandOf(m)].push(m);
    for (const l of lists) for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
    picked = [];
    for (let round = 0; picked.length < cap; round++) {
      let took = false;
      for (const l of lists) if (round < l.length && picked.length < cap) { picked.push(l[round]); took = true; }
      if (!took) break;
    }
  }
  picked = [...picked].sort(order);
  return { picked, bands: { covered: new Set(picked.map(bandOf)).size, of: n } };
}

/** PURE. The mutated source. */
export const applyMutant = (source, m) => source.slice(0, m.start) + m.replacement + source.slice(m.end);

/** PURE. The kill rate over the valid mutants and the verdict against the bar. */
export function scoreMutants(results) {
  const killed = results.filter((r) => r.status === 'KILLED').length;
  const survived = results.filter((r) => r.status === 'SURVIVED').length;
  const invalid = results.filter((r) => r.status === 'INVALID').length;
  const valid = killed + survived;
  const rate = valid ? killed / valid : 0;
  const tooFew = valid < MIN_VALID_MUTANTS;
  return { killed, survived, invalid, valid, rate, tooFew, pass: !tooFew && rate >= KILL_BAR };
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The first failing test's name from a test run's output, best effort. */
export function firstFailingTest(out) {
  const text = String(out).replace(/\x1b\[[0-9;]*m/g, '');
  const m = /^\s*(?:FAIL|×|✗)\s+(.+?)\s*$/m.exec(text) ?? /^\s*\[-\]\s+(.+?)\s*$/m.exec(text);
  return m ? clip(m[1], 110) : null;
}

/** t/2282. The last `lines` lines of a command's combined output, capped at `maxChars` (the END is kept: the failing test file is named at the bottom). '' when there is none. */
export function outputTail(out, lines = 40, maxChars = 4000) {
  const text = String(out ?? '').replace(/\r\n/g, '\n').trimEnd();
  if (!text) return '';
  let tail = text.split('\n').slice(-lines).join('\n');
  if (tail.length > maxChars) tail = `...${tail.slice(-maxChars)}`;
  return tail;
}

/**
 * Runs the mutation check on one packet in `repoRoot`. `run(command, { cwd, timeoutMs })` is verify's runShell. Returns
 * { pass, unknown, line, detail[] }: pass false with unknown false is UNDEFENDED; unknown true means the run ran out of time (no percentage guessed).
 * Throws an actionable error when the check cannot run at all (the file differs from HEAD, the unmutated tests fail, the command cannot start).
 */
export async function runMutation(packet, { repoRoot, run, timeoutMs, capMs, measureOpts = {}, assertFits = () => {}, now = Date.now, exhaustiveMax = EXHAUSTIVE_MAX, safeWrite = {}, log = () => {} }) {
  // t/2362: `safeWrite` is passed to safe-mutant-write.mjs ({ assertWorktree, env }; tests inject a stand-in for the linked-worktree guard because their scratch repos are main working trees).
  // The default is the real guard: the root must be a linked worktree, and the packet's file must resolve (links followed) INSIDE it, outside every PSModulePath entry and any node_modules.
  const here = `Run the mutation check for packet ${packet.id}`;
  if (packet.mutation !== undefined && packet.mutation !== 'all') {
    throw actionableError({ goal: here, problem: `the packet's "mutation" field is ${JSON.stringify(packet.mutation)}; the only value is "all" (run every site of a range over ${EXHAUSTIVE_MAX} sites)`, location: packet.file, nextSteps: ['Remove the field (default: exhaustive up to 150 sites, a sample of 20 above), or set it to "all"'] });
  }
  const ps = isPsFile(packet.file);
  capMs ??= (ps ? DEFAULT_PS_CAP_MIN : DEFAULT_CAP_MIN) * 60000;   // an explicit --mutation-cap-min wins for both languages   // t/1304: PowerShell packets get the same operators from the PowerShell parser (mutation-ps.mjs)
  if (!ps && !isTsFile(packet.file)) {
    throw actionableError({ goal: here, problem: `${packet.file} is not a TS/JS or PowerShell file; the fault set is for TS/JS and PowerShell`, location: packet.file, nextSteps: ['Mutation checks apply to TypeScript/JavaScript and PowerShell packets only'] });
  }
  if (!Number.isInteger(packet.startLine) || !Number.isInteger(packet.endLine)) {
    throw actionableError({ goal: here, problem: 'the packet has no integer startLine and endLine', location: packet.id, nextSteps: ['Regenerate the packet with packets.mjs'] });
  }
  const abs = path.resolve(repoRoot, packet.file);
  const rel = packet.file.split(path.sep).join('/');
  const guarded = assertSafeTarget(repoRoot, packet.file, safeWrite);   // refuse an out-of-tree, PSModulePath, node_modules or hard-linked target BEFORE any test or write runs
  // t/2406: FIRST restore what a killed earlier run left in this worktree (its journal is in the git dir), BEFORE the dirty check below: a leftover mutant would read as a dirty file and refuse this run.
  const jdir = safeWrite.journalDir === undefined ? journalDirOf(guarded.root) : safeWrite.journalDir;
  if (jdir) recoverMutants(jdir, guarded.root, { warn: safeWrite.warn ?? ((l) => console.warn(l)) });
  const ct = packet.characterizationTest;
  if (ct && !fs.existsSync(path.resolve(repoRoot, ct.path))) {
    return { pass: false, unknown: false, line: 'FAIL mutation=n/a (the packet\'s characterization test does not exist yet: the original code has no defending test)',
      detail: [`${ct.path} must exist and pass on the ORIGINAL code before this packet can be judged.`, 'The owner or the Tech Lead writes it and regenerates the packet; the model does not judge its own test.'] };
  }
  const dirty = spawnSync('git', ['-C', repoRoot, 'diff', '--quiet', 'HEAD', '--', rel]);
  if (dirty.status !== 0) {
    throw actionableError({ goal: here, problem: `${packet.file} differs from HEAD (or git could not tell); the mutation check runs on the ORIGINAL code`, location: abs, nextSteps: ['Run it in the packet worktree before the model session, with the file as committed'] });
  }
  const original = fs.readFileSync(abs);
  const originalHash = sha(original);
  const source = original.toString('utf8');
  assertFits(packet.testCommand);
  const t0 = now();
  const base = await run(packet.testCommand, { cwd: repoRoot, timeoutMs });
  const baseMs = now() - t0;
  if (base.timedOut || base.spawnError || base.status !== 0) {
    const tail = outputTail(base.out);   // t/2282: CI showed only 'exit 1'; the tail names the failing test file
    throw actionableError({ goal: here, problem: `the packet's tests do not pass on the unmutated original (${base.timedOut ? 'timeout' : base.spawnError ? `cannot start: ${base.spawnError.message}` : `exit ${base.status}`}), so a kill rate would mean nothing${tail ? `\nLast lines of that run:\n${tail}` : '\n(that run printed no output)'}`, location: packet.testCommand, nextSteps: ['Fix the environment or the failing test first (verify --baseline)'] });
  }
  const psScratch = { ...measureOpts, scratchDir: repoRoot, safeWrite };   // t/2362: the PowerShell parser's scratch files live inside the worktree and are written through safe-mutant-write
  const { mutants, totalSites, skipped, bands, exhaustive } = ps
    ? finishSites(psSites(source, packet, psScratch), source, packet, MAX_MUTANTS, exhaustiveMax)
    : generateMutants(await parseTs(repoRoot, packet.file, source, measureOpts), source, packet, MAX_MUTANTS, exhaustiveMax);
  // PowerShell: ONE pwsh run judges every mutant with the real parser (a pwsh start per mutant would dominate the run); TS parses per mutant below.
  const psErrors = ps ? psParseErrorCounts(mutants.map((m) => applyMutant(source, m)), psScratch) : null;
  const results = [];
  // t/2416: the cap counts the BASE run too (it is wall time the caller waits), so the budget the caller reads is the budget it gets.
  const started = t0;
  log(`mutation: ${mutants.length} mutants of ${totalSites} sites, base run ${Math.round(baseMs / 1000)} s, cap ${Math.round(capMs / 1000)} s from the start of the base run (expected end at most ${new Date(started + capMs).toISOString()} plus one in-flight mutant of up to ${Math.round(timeoutMs / 1000)} s)`);
  let unknownAfter = null;
  for (const [mi, m] of mutants.entries()) {
    if (now() - started > capMs) { unknownAfter = results.length; break; }
    const mutantStart = now();
    const noteMutant = () => { const r = results[results.length - 1]; log(`mutant ${mi + 1}/${mutants.length} #${m.id} ${m.op} line ${m.line}: ${r.status} in ${Math.round((now() - mutantStart) / 1000)} s (elapsed ${Math.round((now() - started) / 1000)} s of ${Math.round(capMs / 1000)} s cap)`); };
    const mutated = applyMutant(source, m);
    let parses = true;
    if (ps) parses = psErrors[mi] === 0;
    else { try { await parseTs(repoRoot, packet.file, mutated, measureOpts); } catch { parses = false; } }
    if (!parses) { results.push({ ...m, status: 'INVALID', first: null }); noteMutant(); continue; }
    let r;
    try {
      // withMutant reads the original bytes, writes the mutant, awaits the run, and ALWAYS restores those bytes to the SAME real path (a restore to another path refuses).
      r = await withMutant(repoRoot, packet.file, () => mutated, () => run(packet.testCommand, { cwd: repoRoot, timeoutMs }), safeWrite);
    } finally {
      if (sha(fs.readFileSync(abs)) !== originalHash) {
        throw actionableError({ goal: here, problem: `${packet.file} was not restored byte-for-byte after mutant #${m.id}`, location: abs, nextSteps: [`git -C ${repoRoot} checkout -- ${rel}`] });
      }
    }
    if (r.spawnError) {
      throw actionableError({ goal: here, problem: `the test command could not start for mutant #${m.id} (${r.spawnError.message}); a harness error is not a kill`, location: packet.testCommand, nextSteps: ['Fix the command, then run again'] });
    }
    if (r.timedOut) results.push({ ...m, status: 'KILLED', first: 'timeout (the unmutated run finished inside the same timeout)' });
    else if (r.status === 0) results.push({ ...m, status: 'SURVIVED', first: null });
    else results.push({ ...m, status: 'KILLED', first: firstFailingTest(r.out) });
    noteMutant();
  }
  const detail = results.map((r) => `  #${r.id} ${r.op} line ${r.line} ${r.status}${r.first ? ` (${r.first})` : ''}`);
  if (unknownAfter !== null) {
    if (ps) return { pass: false, unknown: true, line: `TIMEOUT after ${Math.round((now() - started) / 1000)} s: mutation=timeout (${unknownAfter} of ${mutants.length} mutants run inside the ${Math.round(capMs / 1000)} s cap; the Pester run is slow, this says nothing about the mutation score; no percentage is guessed)`, detail };
    return { pass: false, unknown: true, line: `UNKNOWN mutation=timeout (${unknownAfter} of ${mutants.length} mutants run inside the ${Math.round(capMs / 60000)} minute cap; no percentage is guessed)`, detail };
  }
  const s = scoreMutants(results);
  const pct = s.valid ? Math.round(s.rate * 100) : 0;
  const survivors = results.filter((r) => r.status === 'SURVIVED').map((r) => `SURVIVED #${r.id} ${r.op} line ${r.line}: \`${r.before}\` -> \`${r.after}\``);
  const why = s.tooFew ? ` too few valid mutants (${s.valid} < ${MIN_VALID_MUTANTS}): the function is too small to judge by this method; add a characterization test or read it by hand` : '';
  const line = `${s.pass ? 'PASS' : 'FAIL'} mutation=${s.killed}/${s.valid} (${pct}%) valid=${s.valid} invalid=${s.invalid} bar=${Math.round(KILL_BAR * 100)}% min=${MIN_VALID_MUTANTS} base=${Math.round(baseMs / 1000)}s bands=${bands.covered}/${bands.of}${why}`;
  return { pass: s.pass, unknown: false, line, detail: [...detail, ...survivors, `mutants: ${mutants.length} run of ${totalSites} sites (${exhaustive ? `exhaustive: ${packet.mutation === 'all' ? 'mutation: all' : `≤${EXHAUSTIVE_MAX} sites`}` : `sample, cap ${MAX_MUTANTS}`}); skipped operators (no site): ${skipped.join(', ') || 'none'}`] };
}
