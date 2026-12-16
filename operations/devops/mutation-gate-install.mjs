// t/2267 (TL p/9#1945; plan DevOps Lead t/2267#2): which workspace packages the mutation-gate's mutate job must install for ONE packet.
// The job used to run `pnpm install --frozen-lockfile --filter taxonomy-editor` for every packet, so a packet whose tests run from another package (summary-viewer's own vitest, #7474) could not run: NOT RUN.
// This script derives the pnpm filters from the PACKET: the workspace package that owns packet.file (the longest prefix), and the package named by a leading `cd <dir> &&` of packet.testCommand; both must
// be workspace packages (read from pnpm-workspace.yaml, never hard-coded). A packet outside every package but under a known non-package root (scripts, tests, operations, .github) installs taxonomy-editor as before.
// A path that is neither is an ERROR naming it, never a silent default. `check` is the other half: it fails (exit 1) when a package the packet needs has no node_modules, so a NOT RUN is a red job, not a quiet skip.
//
// PURE helpers + a small CLI:  node mutation-gate-install.mjs filters <packet.json>   -> prints `--filter ./a --filter ./b` (one line), exit 0; exit 2 on an unusable packet
//                              node mutation-gate-install.mjs check   <packet.json>   -> exit 0 when every package the packet needs is installed; exit 1 (::error:: lines) when not; exit 2 on an unusable packet
// An empty or missing packet path is not an error here: `filters` prints today's default and `check` has nothing to check (the gate step reports "no packet to run").
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The gate's OWN tooling (verify.mjs, refactorer/measure.mjs) loads eslint from taxonomy-editor/node_modules, whatever package the packet's tests run from (run 49671782120 on #7496: a summary-viewer-only install was
// NOT RUN). So every packet that names a workspace package gets TOOLING_PACKAGE installed first AND required. A scripts/ or tests/ packet that names no package keeps today's behaviour: install it, require nothing.
export const TOOLING_PACKAGE = 'taxonomy-editor';
export const DEFAULT_PACKAGE = TOOLING_PACKAGE;
export const SHARED_PACKAGES = Object.freeze(['lib']);
export const KNOWN_NON_PACKAGE_ROOTS = Object.freeze(['scripts', 'tests', 'operations', '.github']);
const SAFE_DIR = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;   // what may be put on a command line as `./<dir>`: no space, quote, $, backslash, leading dash or ..

const actionable = (goal, problem, steps) => new Error(`Goal: ${goal}\nProblem: ${problem}\nLocation: operations/devops/mutation-gate-install.mjs (t/2267)\nNext Steps: ${steps}`);

/** PURE. The workspace package directories listed under `packages:` in pnpm-workspace.yaml text (comments, blank lines and quotes ignored; globs are not supported and are an error). */
export function workspacesOf(yamlText) {
  const dirs = [];
  let inPackages = false;
  for (const raw of String(yamlText ?? '').replace(/\r\n/g, '\n').split('\n')) {
    if (/^packages:\s*$/.test(raw)) { inPackages = true; continue; }
    if (inPackages && /^\S/.test(raw) && !/^\s*#/.test(raw)) break;   // the next top-level key
    if (!inPackages) continue;
    const m = /^\s+-\s+['"]?([^'"#\s]+)['"]?\s*(?:#.*)?$/.exec(raw);
    if (!m) continue;
    const dir = m[1].replace(/^\.\//, '').replace(/\/+$/, '');
    if (/[*!]/.test(dir) || !SAFE_DIR.test(dir) || dir.split('/').includes('..')) throw actionable('read the workspace packages', `pnpm-workspace.yaml lists "${m[1].slice(0, 60)}", which is a glob or not a plain relative directory`, 'list plain directories (the gate does not expand globs).');
    dirs.push(dir);
  }
  if (!dirs.length) throw actionable('read the workspace packages', 'pnpm-workspace.yaml lists no package under `packages:`', 'check the file; the gate will not guess a package list.');
  return dirs;
}

/** PURE. The workspace package that owns `file`: the LONGEST listed directory that is the file's prefix (lib/debate/x.ts -> lib/debate, not lib), or null. */
export function packageOfFile(file, workspaces) {
  let best = null;
  for (const w of workspaces) if ((file === w || file.startsWith(`${w}/`)) && (best === null || w.length > best.length)) best = w;
  return best;
}

/** PURE. The directory of a LEADING `cd <dir> &&` in a test command (relative, tidied), or null. */
export function cdDirOf(testCommand) {
  const m = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s&;|]+))\s*&&/.exec(String(testCommand ?? ''));
  if (!m) return null;
  return (m[1] ?? m[2] ?? m[3]).replace(/^\.\//, '').replace(/\/+$/, '');
}

/** PURE. Directories a test command names as `<dir>/node_modules/` (not preceded by a `cd` base; a bare `node_modules/` belongs to the cd dir). */
export function nodeModulesDirsOf(testCommand) {
  const out = [];
  for (const m of String(testCommand ?? '').matchAll(/(?:^|[\s"'=])((?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+)\/node_modules\//g)) {
    const d = m[1].replace(/^\.\//, '');
    if (!out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * PURE. The install plan for one packet (the parsed JSON): { dirs, filters, required }. `dirs` are the packages to install, `filters` the pnpm arguments, `required` the package directories that MUST have a node_modules
 * afterwards: the dirs the test command EXECUTES from (the cd dir and any `<dir>/node_modules/` it names), never merely the owning package and never the taxonomy-editor DEFAULT used for a scripts/ or tests/ packet.
 * Throws an actionable error for an unusable packet.
 */
export function installPlan(packet, workspaces) {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw actionable('derive the install filters', 'the packet is not a JSON object', 'check the packet file.');
  const file = packet.file;
  if (typeof file !== 'string' || !file || file.startsWith('/') || file.includes('\\') || file.split('/').some((s) => s === '' || s === '.' || s === '..')) {
    throw actionable('derive the install filters', `the packet has no usable "file" (got ${JSON.stringify(typeof file === 'string' ? file.slice(0, 80) : file)}); it must be a plain repo-relative path`, 'fix the packet.');
  }
  const owner = packageOfFile(file, workspaces);
  let defaulted = false;
  const cd = cdDirOf(packet.testCommand);
  const dirs = [];
  if (owner) dirs.push(owner);
  if (cd !== null) {
    if (!SAFE_DIR.test(cd) || cd.split('/').includes('..') || !workspaces.includes(cd)) {
      throw actionable('derive the install filters', `the test command starts "cd ${cd.slice(0, 60)}", which is not a workspace package (${workspaces.join(', ')})`, 'run the packet from a workspace package, or list the directory in pnpm-workspace.yaml.');
    }
    if (!dirs.includes(cd)) dirs.push(cd);
  }
  const named = nodeModulesDirsOf(packet.testCommand).filter((d) => !(cd !== null && d === cd));
  for (const d of named) {
    if (!SAFE_DIR.test(d) || !workspaces.includes(d)) throw actionable('derive the install filters', `the test command uses ${d.slice(0, 60)}/node_modules, but ${d.slice(0, 60)} is not a workspace package (${workspaces.join(', ')})`, 'run the packet from a workspace package.');
    if (!dirs.includes(d)) dirs.push(d);
  }
  // `required` is what the tests really EXECUTE from: the cd dir plus every `<dir>/node_modules/` the command names. The owning package is INSTALLED (it is in `dirs`) but required only when it is also one of
  // those: a package with no dependencies of its own gets no node_modules from pnpm, and demanding one would turn a perfectly running job red (a false failure is as bad as a quiet NOT RUN; Lead p/233#1478).
  const required = [...(cd !== null ? [cd] : []), ...named.filter((d) => d !== cd)];
  if (!owner) {
    const root = file.split('/')[0];
    if (!file.includes('/') || !KNOWN_NON_PACKAGE_ROOTS.includes(root)) {
      throw actionable('derive the install filters', `${file} is not inside any workspace package (${workspaces.join(', ')}) or a known root (${KNOWN_NON_PACKAGE_ROOTS.join(', ')})`, 'put the packet next to a workspace package, or add the directory to pnpm-workspace.yaml.');
    }
    if (!dirs.length) { dirs.push(DEFAULT_PACKAGE); defaulted = true; }   // a scripts/ or tests/ packet with no cd of its own: install what the job always installed, and nothing more
  }
  const namesOther = dirs.some((d) => d !== TOOLING_PACKAGE);
  // SHARED_PACKAGES: installed for every packet that runs a package's tests (not the PowerShell default). taxonomy-editor tests import `lib/...` by RELATIVE path, and Node resolves lib's own dependencies
  // (decode-named-character-reference, #7493) from lib/node_modules, which a taxonomy-editor-only install does not create. Installed, never required (a package with no dependencies has no node_modules).
  const shared = defaulted ? [] : SHARED_PACKAGES.filter((d) => workspaces.includes(d));
  const installed = [...new Set([TOOLING_PACKAGE, ...shared, ...dirs])];
  const needed = namesOther ? [TOOLING_PACKAGE, ...required.filter((d) => d !== TOOLING_PACKAGE)] : required;
  return { dirs: installed, filters: installed.flatMap((d) => ['--filter', `./${d}`]), required: needed };
}

/** PURE. The missing node_modules of a plan: `exists(dir)` says whether `<dir>/node_modules` is there. */
export function missingInstalls(plan, exists) {
  return plan.required.filter((d) => !exists(d));
}

function main(argv, { cwd = process.cwd(), out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s) } = {}) {
  const [cmd, packetPath] = argv;
  if (cmd !== 'filters' && cmd !== 'check') { err('usage: mutation-gate-install.mjs filters|check <packet.json>\n'); return 2; }
  if (!packetPath || !fs.existsSync(path.resolve(cwd, packetPath))) {
    if (cmd === 'filters') { out(`--filter ./${DEFAULT_PACKAGE}\n`); return 0; }
    return 0;   // check: no packet, nothing to check (the gate step says "no packet to run")
  }
  try {
    const workspaces = workspacesOf(fs.readFileSync(path.resolve(cwd, 'pnpm-workspace.yaml'), 'utf8'));
    const packet = JSON.parse(fs.readFileSync(path.resolve(cwd, packetPath), 'utf8'));
    const plan = installPlan(packet, workspaces);
    if (cmd === 'filters') { out(`${plan.filters.join(' ')}\n`); return 0; }
    const missing = missingInstalls(plan, (d) => fs.existsSync(path.join(cwd, d, 'node_modules')));
    for (const d of missing) err(`::error title=mutation-gate: ${d} is not installed::the packet ${packetPath} needs ${d}/node_modules and it does not exist, so its tests cannot run (NOT RUN). The install step covers: ${plan.dirs.join(', ')}.\n`);
    return missing.length ? 1 : 0;
  } catch (e) {
    err(`::error title=mutation-gate: unusable packet::${String(e?.message ?? e).split('\n').join(' | ').slice(0, 600)}\n`);
    return 2;
  }
}

const isCli = process.argv[1] && path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
if (isCli) process.exit(main(process.argv.slice(2)));
export { main };
