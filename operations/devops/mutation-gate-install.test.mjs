// t/2267: the mutation-gate's install plan is derived from the PACKET (which workspace packages its tests need), and the job FAILS (not skips) when a needed package is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHARED_PACKAGES, TOOLING_PACKAGE, DEFAULT_PACKAGE, cdDirOf, installPlan, main, missingInstalls, nodeModulesDirsOf, packageOfFile, workspacesOf } from './mutation-gate-install.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WS_TEXT = fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8');
const WS = ['taxonomy-editor', 'lib', 'lib/debate', 'summary-viewer', 'workflow-app'];
const pk = (file, testCommand) => ({ file, testCommand });
const plan = (file, testCommand) => installPlan(pk(file, testCommand), WS);
const dirs = (p) => p.dirs;

test('workspacesOf reads the REAL pnpm-workspace.yaml (never a hard-coded list) and ignores overrides, comments and blank lines', () => {
  assert.deepEqual(workspacesOf(WS_TEXT), WS);
  assert.deepEqual(workspacesOf("packages:\n  - 'a'\n  # c\n\n  - ./b/c/\noverrides:\n  x: 1\n"), ['a', 'b/c']);
  assert.throws(() => workspacesOf('packages:\n  - "pkgs/*"\n'), /glob or not a plain relative directory/);
  assert.throws(() => workspacesOf('overrides:\n  x: 1\n'), /lists no package/);
});

test('packageOfFile: the LONGEST workspace prefix wins (lib/debate over lib); a lookalike prefix is not a package', () => {
  assert.equal(packageOfFile('lib/debate/x.ts', WS), 'lib/debate');
  assert.equal(packageOfFile('lib/topic/documentCheck.ts', WS), 'lib');
  assert.equal(packageOfFile('summary-viewer/src/main/fileIO.ts', WS), 'summary-viewer');
  assert.equal(packageOfFile('summary-viewer-extra/x.ts', WS), null);
  assert.equal(packageOfFile('scripts/AITriad/x.ps1', WS), null);
});

test('t/2267 (1): the summary-viewer packet (#7474: cd summary-viewer) installs taxonomy-editor (the gate tooling) FIRST and ./summary-viewer, and requires both', () => {
  const p = plan('summary-viewer/src/main/fileIO.ts', 'cd summary-viewer && node node_modules/vitest/vitest.mjs run src/main/fileIO.test.ts');
  assert.deepEqual(dirs(p), ['taxonomy-editor', 'lib', 'summary-viewer']);
  assert.deepEqual(p.filters, ['--filter', './taxonomy-editor', '--filter', './lib', '--filter', './summary-viewer']);
  assert.deepEqual(p.required, ['taxonomy-editor', 'summary-viewer']);
  assert.equal(TOOLING_PACKAGE, 'taxonomy-editor');
});

test('t/2267 (2): a workflow-app packet that runs from its own package installs ./workflow-app; the existing one (cd taxonomy-editor) installs both', () => {
  assert.deepEqual(dirs(plan('workflow-app/src/main/pipeline.ts', 'cd workflow-app && node node_modules/vitest/vitest.mjs run x')), ['taxonomy-editor', 'lib', 'workflow-app']);
  assert.deepEqual(dirs(plan('workflow-app/src/main/pipeline.ts', 'cd taxonomy-editor && node node_modules/vitest/vitest.mjs run --root .. workflow-app/x.test.ts')), ['taxonomy-editor', 'lib', 'workflow-app']);
});

test('t/2267 (3): lib and lib/debate packets: the longest prefix wins, and a `cd taxonomy-editor` adds taxonomy-editor (both required)', () => {
  assert.deepEqual(dirs(plan('lib/topic/documentCheck.ts', 'cd taxonomy-editor && node node_modules/vitest/vitest.mjs run --root .. lib/topic/documentCheck.test.ts')), ['taxonomy-editor', 'lib']);
  assert.deepEqual(dirs(plan('lib/debate/x.ts', 'cd lib/debate && node node_modules/vitest/vitest.mjs run')), ['taxonomy-editor', 'lib', 'lib/debate']);
  assert.deepEqual(plan('lib/debate/x.ts', 'cd taxonomy-editor && x').filters, ['--filter', './taxonomy-editor', '--filter', './lib', '--filter', './lib/debate']);
});

test('t/2267 (4): a taxonomy-editor packet is unchanged: --filter ./taxonomy-editor', () => {
  const p = plan('taxonomy-editor/src/server/routes/attributionCamp.ts', 'cd taxonomy-editor && node node_modules/vitest/vitest.mjs run x');
  assert.deepEqual(p.filters, ['--filter', './taxonomy-editor', '--filter', './lib']);
  assert.deepEqual(p.required, ['taxonomy-editor']);
});

test('t/2267 (5): a scripts/ or tests/ (PowerShell) packet with no cd installs the DEFAULT taxonomy-editor exactly as before, but does not REQUIRE it', () => {
  for (const f of ['scripts/AITriad/Foo.ps1', 'scripts/AIEnrich.psm1', 'tests/helper.ps1', 'operations/devops/x.mjs', '.github/scripts/x.mjs']) {
    const p = plan(f, 'pwsh -NoProfile -File x');
    assert.deepEqual(p.filters, ['--filter', `./${DEFAULT_PACKAGE}`], f);
    assert.deepEqual(p.required, [], f);
  }
  assert.deepEqual(dirs(plan('scripts/AITriad/Foo.ps1', undefined)), [DEFAULT_PACKAGE]);
});

test('t/2267 (6): a file outside every package and every known root is an ERROR naming the path (never a silent default); so is a root-level file', () => {
  assert.throws(() => plan('docs/guide.md', 'x'), /docs\/guide\.md is not inside any workspace package/);
  assert.throws(() => plan('README.md', 'x'), /README\.md is not inside any workspace package/);
});

test('t/2267 (7): a `cd` dir that is not a workspace package is an error; a `cd` dir that disagrees with the file\'s package installs BOTH; a command naming <dir>/node_modules adds it', () => {
  assert.throws(() => plan('summary-viewer/x.ts', 'cd docs && node x'), /"cd docs", which is not a workspace package/);
  assert.throws(() => plan('summary-viewer/x.ts', 'cd ../etc && node x'), /not a workspace package/);
  assert.deepEqual(dirs(plan('summary-viewer/x.ts', 'cd taxonomy-editor && node x')), ['taxonomy-editor', 'lib', 'summary-viewer']);
  assert.deepEqual(dirs(plan('lib/x.ts', 'node summary-viewer/node_modules/vitest/vitest.mjs run')), ['taxonomy-editor', 'lib', 'summary-viewer']);
  assert.throws(() => plan('lib/x.ts', 'node docs/node_modules/x'), /docs\/node_modules, but docs is not a workspace package/);
});

test('t/2267 (8): a packet with no "file", a non-plain file path or a non-object is an error', () => {
  for (const bad of [null, [], 'x', {}, { file: '' }, { file: '/abs/x.ts' }, { file: '../x.ts' }, { file: 'a\\b.ts' }, { file: 'a//b.ts' }, { file: 5 }]) assert.throws(() => installPlan(bad, WS), /derive the install filters/, JSON.stringify(bad));
});

test('the helpers: cdDirOf and nodeModulesDirsOf', () => {
  assert.equal(cdDirOf('cd summary-viewer && node x'), 'summary-viewer');
  assert.equal(cdDirOf('  cd ./lib/debate/ && x'), 'lib/debate');
  assert.equal(cdDirOf('cd "taxonomy-editor" && x'), 'taxonomy-editor');
  assert.equal(cdDirOf('node x && cd y'), null);
  assert.equal(cdDirOf(undefined), null);
  assert.deepEqual(nodeModulesDirsOf('node taxonomy-editor/node_modules/vitest/vitest.mjs run'), ['taxonomy-editor']);
  assert.deepEqual(nodeModulesDirsOf('cd a && node node_modules/vitest/vitest.mjs'), [], 'a bare node_modules belongs to the cd dir');
});

test('missingInstalls: the dirs whose node_modules is absent', () => {
  const p = plan('lib/topic/documentCheck.ts', 'cd taxonomy-editor && x');
  assert.deepEqual(missingInstalls(p, () => true), []);
  assert.deepEqual(missingInstalls(p, (d) => d === 'lib'), ['taxonomy-editor']);
  assert.deepEqual(missingInstalls(p, () => false), ['taxonomy-editor'], 'the owning package (lib) is installed but NOT required: the tests run from taxonomy-editor');
});

test('t/2267 (Lead p/233#1478): `required` is what the tests EXECUTE from (the cd dir + named <dir>/node_modules), not the owning package; the owner is INSTALLED but required only when it is also one of those', () => {
  const lib = plan('lib/topic/documentCheck.ts', 'cd taxonomy-editor && node node_modules/vitest/vitest.mjs run --root .. lib/topic/documentCheck.test.ts');
  assert.deepEqual(lib.dirs, ['taxonomy-editor', 'lib']); assert.deepEqual(lib.required, ['taxonomy-editor']);
  const wf = plan('workflow-app/src/main/pipeline.ts', 'cd taxonomy-editor && node node_modules/vitest/vitest.mjs run');
  assert.deepEqual(wf.dirs, ['taxonomy-editor', 'lib', 'workflow-app']); assert.deepEqual(wf.required, ['taxonomy-editor']);
  const own = plan('lib/debate/x.ts', 'cd lib/debate && node node_modules/vitest/vitest.mjs run');
  assert.deepEqual(own.required, ['taxonomy-editor', 'lib/debate'], 'the owner IS the cd dir: required, after the tooling package');
  const nomod = plan('lib/x.ts', 'node some/script.mjs');
  assert.deepEqual(nomod.dirs, ['taxonomy-editor', 'lib']); assert.deepEqual(nomod.required, ['taxonomy-editor'], 'no cd and no node_modules named: only the gate tooling is required, not the owning package');
  assert.deepEqual(plan('lib/x.ts', 'node summary-viewer/node_modules/vitest/vitest.mjs run').required, ['taxonomy-editor', 'summary-viewer']);
  // a package with no node_modules of its own is NOT a failure when the tests run from elsewhere
  assert.deepEqual(missingInstalls(lib, (d) => d === 'taxonomy-editor'), []);
});

// ---- the CLI, against a throwaway repo ----
function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't2267-'));
  fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), WS_TEXT);
  for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); }
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const run = (argv, cwd) => { let o = ''; let e = ''; const code = main(argv, { cwd, out: (s) => { o += s; }, err: (s) => { e += s; } }); return { code, o, e }; };
const PACKET = JSON.stringify({ file: 'summary-viewer/src/main/fileIO.ts', testCommand: 'cd summary-viewer && node node_modules/vitest/vitest.mjs run x' });

test('CLI filters: prints the pnpm filters on one line; no packet path or a missing file prints today\'s default; an unusable packet exits 2 with ::error::', () => {
  const f = fixture({ 'p.json': PACKET, 'bad.json': '{not json', 'docs.json': JSON.stringify({ file: 'docs/a.md' }) });
  try {
    assert.deepEqual(run(['filters', 'p.json'], f.dir), { code: 0, o: '--filter ./taxonomy-editor --filter ./lib --filter ./summary-viewer\n', e: '' });
    assert.equal(run(['filters', ''], f.dir).o, '--filter ./taxonomy-editor\n');
    assert.equal(run(['filters', 'absent.json'], f.dir).o, '--filter ./taxonomy-editor\n');
    const bad = run(['filters', 'bad.json'], f.dir); assert.equal(bad.code, 2); assert.match(bad.e, /^::error title=mutation-gate: unusable packet::/);
    const docs = run(['filters', 'docs.json'], f.dir); assert.equal(docs.code, 2); assert.match(docs.e, /docs\/a\.md is not inside any workspace package/);
    assert.equal(run(['nope', 'p.json'], f.dir).code, 2);
  } finally { f.done(); }
});

test('t/2267 CLI check: FAILS (exit 1, an ::error:: line naming the dir and the packet) when the needed package has no node_modules; passes once it does; nothing to check with no packet', () => {
  const f = fixture({ 'p.json': PACKET });
  try {
    const miss = run(['check', 'p.json'], f.dir);
    assert.equal(miss.code, 1);
    assert.match(miss.e, /::error title=mutation-gate: summary-viewer is not installed::the packet p\.json needs summary-viewer\/node_modules and it does not exist/);
    assert.match(miss.e, /::error title=mutation-gate: taxonomy-editor is not installed::/, 'the gate tooling package is required too');
    fs.mkdirSync(path.join(f.dir, 'summary-viewer', 'node_modules'), { recursive: true });
    assert.equal(run(['check', 'p.json'], f.dir).code, 1, 'the packet package alone is not enough: taxonomy-editor (eslint) is missing');
    fs.mkdirSync(path.join(f.dir, 'taxonomy-editor', 'node_modules'), { recursive: true });
    assert.deepEqual(run(['check', 'p.json'], f.dir), { code: 0, o: '', e: '' });
    assert.equal(run(['check', ''], f.dir).code, 0);
    assert.equal(run(['check', 'absent.json'], f.dir).code, 0);
  } finally { f.done(); }
});

test('CLI check: a PowerShell packet (default taxonomy-editor, nothing required) passes even with no node_modules at all', () => {
  const f = fixture({ 'ps.json': JSON.stringify({ file: 'scripts/AITriad/Foo.ps1', testCommand: 'pwsh -File x' }) });
  try { assert.equal(run(['check', 'ps.json'], f.dir).code, 0); } finally { f.done(); }
});

test('every packet in the repo yields a plan (no existing packet is an error), and the summary-viewer/workflow-app/lib ones are covered', () => {
  const files = fs.readdirSync(ROOT, { recursive: true }).filter((n) => String(n).endsWith('.mutation-packet.json') && !String(n).includes('node_modules')).map(String);
  assert.ok(files.length > 20, `found ${files.length} packets`);
  const seen = new Set();
  for (const rel of files) {
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const pl = installPlan(p, workspacesOf(WS_TEXT));
    for (const d of pl.dirs) seen.add(d);
  }
  assert.ok(seen.has('taxonomy-editor') && seen.has('lib'), [...seen].join(','));
});

// ---- the workflow uses the script and has the fail step ----
const WF = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'mutation-gate.yml'), 'utf8').replace(/\r\n/g, '\n');
const mutateJob = WF.slice(WF.indexOf('\n  mutate:\n'), WF.indexOf('\n  report:\n'));

test('t/2267 pin: the mutate job derives its install filters with the script (no hard-coded `--filter taxonomy-editor`) and keeps the install.exit handling', () => {
  assert.match(mutateJob, /filters=\$\(node operations\/devops\/mutation-gate-install\.mjs filters "\$PACKET"/);
  assert.match(mutateJob, /pnpm install --frozen-lockfile \$filters/);
  assert.ok(!/--filter taxonomy-editor/.test(mutateJob), 'the old hard-coded filter is gone');
  assert.match(mutateJob, /echo \$\? > "\$RUNNER_TEMP\/raw\/install\.exit"/);
  assert.match(mutateJob, /- name: Install dependencies[\s\S]*?env:\n\s+PACKET: \$\{\{ needs\.resolve\.outputs\.packet \}\}/, 'the packet reaches the step through env, never interpolated into the script');
});

test('t/2267 pin: a LAST step fails the mutate job red when the packet\'s package is not installed, after the raw account is uploaded (so the report job still posts its check)', () => {
  const upload = mutateJob.indexOf('Upload the raw account for the report job');
  const fail = mutateJob.indexOf('  node operations/devops/mutation-gate-install.mjs check "$PACKET"');
  assert.ok(upload > 0 && fail > upload, 'the check runs after the upload');
  const stepStart = mutateJob.lastIndexOf('      - name:', fail);
  assert.match(mutateJob.slice(stepStart, fail), /if: always\(\)/);
  assert.ok(!/exit 0\s*$/.test(mutateJob.slice(fail).trim()), 'the fail step does not end in exit 0');
  assert.match(WF, /if: always\(\) && needs\.resolve\.result == 'success'/, 'the report job still runs when the mutate job is red');
});

test('t/2267 pin: a PR head that predates the script keeps today\'s behaviour (taxonomy-editor only, with a ::warning::), in the install step and in the check step: never a crash', () => {
  assert.match(mutateJob, /if \[ -f operations\/devops\/mutation-gate-install\.mjs \]; then\n\s+filters=\$\(node/);
  assert.match(mutateJob, /filters="--filter \.\/taxonomy-editor"; frc=0/);
  assert.match(mutateJob, /::warning::operations\/devops\/mutation-gate-install\.mjs is not in this PR head \(it predates t\/2267\): the installed-package check was not run/);
});

// ---- measured with REAL installs (t/2267, Lead p/233#1478): `pnpm install --frozen-lockfile --filter ./<dir>` on a clean worktree of this repo, 2026-12-15, pnpm 11.20.0 ----
// Each install created node_modules in EXACTLY that package (plus the root's), never in another workspace package. This table pins it: for every packet in the repo, every dir the check REQUIRES must be one the
// planned installs really create. (If a package ever stops getting a node_modules of its own, the real-install run is the one to repeat and this table the one to update.)
const REAL_INSTALL_CREATES = {
  'summary-viewer': ['summary-viewer'],
  'workflow-app': ['workflow-app'],
  lib: ['lib'],
  'lib/debate': ['lib/debate'],
  'taxonomy-editor': ['taxonomy-editor'],
};

test('t/2267 (real installs): for EVERY packet in the repo, each directory `check` requires is one the planned `pnpm install --filter ./<dir>` runs really create; the five package kinds were measured', () => {
  assert.deepEqual(Object.keys(REAL_INSTALL_CREATES).sort(), [...WS].sort(), 'the table covers every workspace package');
  const files = fs.readdirSync(ROOT, { recursive: true }).filter((n) => String(n).endsWith('.mutation-packet.json') && !String(n).includes('node_modules')).map(String);
  assert.ok(files.length > 20);
  for (const rel of files) {
    const pl = installPlan(JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8')), workspacesOf(WS_TEXT));
    const made = new Set(pl.dirs.flatMap((d) => REAL_INSTALL_CREATES[d] ?? []));
    for (const r of pl.required) assert.ok(made.has(r), `${rel}: requires ${r}/node_modules but the install of [${pl.dirs.join(', ')}] creates only [${[...made].join(', ')}]`);
  }
});

test('t/2267 follow-up (Lead p/233#1497): TOOLING_PACKAGE is first in dirs and required for EVERY packet that names a workspace package; a scripts/tests packet naming none keeps the old plan', () => {
  const files = fs.readdirSync(ROOT, { recursive: true }).filter((n) => String(n).endsWith('.mutation-packet.json') && !String(n).includes('node_modules')).map(String);
  let withPackage = 0; let withoutPackage = 0;
  for (const rel of files) {
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const pl = installPlan(p, workspacesOf(WS_TEXT));
    assert.equal(pl.dirs[0], TOOLING_PACKAGE, rel + ': the tooling package is installed first');
    if (pl.dirs.some((d) => d !== TOOLING_PACKAGE)) { withPackage++; assert.ok(pl.required.includes(TOOLING_PACKAGE), rel + ': another package is named, so the tooling is required'); }
    else { withoutPackage++; assert.ok(!pl.required.includes(TOOLING_PACKAGE) || /cd taxonomy-editor/.test(String(p.testCommand)), rel + ': a packet naming only the default requires nothing for it unless its tests cd there'); }
  }
  assert.ok(withPackage > 5 && withoutPackage > 5, withPackage + ' with a package, ' + withoutPackage + ' without');
  // a PowerShell packet: install taxonomy-editor, require NOTHING (the tooling is node and runs from the repo; unchanged from before #7480's follow-up)
  assert.deepEqual(plan('scripts/AITriad/Foo.ps1', 'pwsh -File x').required, []);
  assert.deepEqual(plan('tests/helper.ps1', 'pwsh -File x').dirs, ['taxonomy-editor']);
});

test('t/2295 (Lead p/233#1507): ./lib is ALWAYS installed next to taxonomy-editor and the packet package (taxonomy-editor tests import lib/ relatively); no duplicate for a lib packet; a PowerShell packet is unchanged; lib is installed, never required', () => {
  assert.deepEqual([...SHARED_PACKAGES], ['lib']);
  const te = plan('taxonomy-editor/src/server/routes/attributionCamp.ts', 'cd taxonomy-editor && node node_modules/vitest/vitest.mjs run x');
  assert.ok(te.dirs.includes('lib'), 'a taxonomy-editor packet installs ./lib');
  assert.deepEqual(te.filters, ['--filter', './taxonomy-editor', '--filter', './lib']);
  assert.ok(!te.required.includes('lib'), 'installed, not required');
  const inLib = plan('lib/topic/documentCheck.ts', 'cd lib && node node_modules/vitest/vitest.mjs run x');
  assert.equal(inLib.dirs.filter((d) => d === 'lib').length, 1, 'no duplicate when the packet is itself in lib');
  assert.deepEqual(inLib.filters, ['--filter', './taxonomy-editor', '--filter', './lib']);
  for (const f of ['scripts/AITriad/Foo.ps1', 'tests/helper.ps1']) assert.deepEqual(plan(f, 'pwsh -File x').filters, ['--filter', './taxonomy-editor'], f);
  // the workflow's check step uses `check`, which reads `required`: a packet running from lib still requires lib's node_modules and accepts it
  assert.deepEqual(plan('lib/debate/x.ts', 'cd lib && x').required, ['taxonomy-editor', 'lib']);
  // every packet in the repo that runs a package's tests installs lib
  const files = fs.readdirSync(ROOT, { recursive: true }).filter((n) => String(n).endsWith('.mutation-packet.json') && !String(n).includes('node_modules')).map(String);
  let n = 0;
  for (const rel of files) {
    const p = JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const pl = installPlan(p, workspacesOf(WS_TEXT));
    if (pl.filters.join(' ') !== '--filter ./taxonomy-editor') { n++; assert.ok(pl.dirs.includes('lib'), rel); }
  }
  assert.ok(n > 10, `${n} packets checked`);
});

test('t/2295: a shared package that is not a workspace package of the repo is not installed (the list is checked against pnpm-workspace.yaml, never trusted)', () => {
  const pl = installPlan(pk('taxonomy-editor/src/x.ts', 'cd taxonomy-editor && x'), ['taxonomy-editor', 'summary-viewer']);
  assert.deepEqual(pl.dirs, ['taxonomy-editor']);
  assert.deepEqual(pl.filters, ['--filter', './taxonomy-editor']);
});
