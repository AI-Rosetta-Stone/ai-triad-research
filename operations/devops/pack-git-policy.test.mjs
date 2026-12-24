// t/3159: the pack git policy and its shared cases are consistent with each other and with real git.
// The checker below is a TEST reference, not a reader the platform uses: C1 (PowerShell) and S2a (desktop) write their own and run the same cases.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const load = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));
const policy = load('lib/topic/pack-git-policy.json');
const { cases } = load('lib/topic/__fixtures__/pack-git-policy-cases.json');

/** An environment with no inherited GIT_* and none of this machine's git settings. */
const cleanEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.toUpperCase().startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: join(tmpdir(), 'no-such-gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
});
const temp = (t, name) => {
  const dir = mkdtempSync(join(tmpdir(), `pack-git-${name}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
/** Builds a case's folder. Returns false when this machine cannot create one of its links. */
function build(root, c) {
  for (const args of c.setup ?? []) execFileSync('git', ['-c', 'user.name=x', '-c', 'user.email=x@example.invalid', ...args], { cwd: root, env: cleanEnv(), stdio: 'pipe' });
  for (const [path, text] of Object.entries(c.files)) put(root, path, text);
  for (const l of c.links ?? []) {
    mkdirSync(dirname(join(root, l.path)), { recursive: true });
    try {
      symlinkSync(resolve(root, l.target), join(root, l.path), l.kind === 'dir' ? 'junction' : 'file');
    } catch (err) {
      if (err.code === 'EPERM') return false;
      throw err;
    }
  }
  return true;
}

const lower = (s) => s.toLowerCase();
const statOf = (p) => { try { return lstatSync(p); } catch { return null; } };
/** `section.variable` or `section.*.variable` of a listed key, with its subsection. */
function shape(key) {
  const first = key.indexOf('.');
  const last = key.lastIndexOf('.');
  const section = lower(key.slice(0, first));
  const variable = lower(key.slice(last + 1));
  return first === last ? { name: `${section}.${variable}`, sub: null } : { name: `${section}.*.${variable}`, sub: key.slice(first + 1, last) };
}
function walk(dir, skip, rel = '') {
  return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (lower(path) === '.git') return [];
    return [{ path, name: lower(e.name), link: e.isSymbolicLink() }, ...(e.isDirectory() && !skip(path) ? walk(dir, skip, path) : [])];
  });
}
/** `layout.walk`: the folders a reader may skip. Only after the config check. Never the root. */
function skippable(pack) {
  const fixed = policy.git.args.map((a) => a.replace('{pack}', pack).replace('{emptyDir}', join(tmpdir(), 'no-such-hooks')));
  const git = (args) => spawnSync('git', [...fixed, ...args], { cwd: pack, env: cleanEnv(), encoding: 'utf8' });
  const list = git(['worktree', 'list', '--porcelain']);
  if (list.status !== 0) return () => false;
  const root = realpathSync.native(pack);
  const listed = new Set(list.stdout.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
    .filter((p) => existsSync(p)).map((p) => relative(root, realpathSync.native(p)).replaceAll('\\', '/')));
  return (rel) => {
    if (!rel || !listed.has(rel)) return false;
    const r = git(['ls-files', '-z', '--', `:(icase,literal)${rel}`]);
    return r.status === 0 && r.stdout === '';
  };
}
const badAttributes = (text) => text.split(/\r?\n/).filter((l) => !/^\s*(#|$)/.test(l))
  .some((l) => l.trim().split(/\s+/).some((tok) => policy.layout.forbiddenAttributes.some((a) => lower(tok).startsWith(`${a}=`))));

function check(pack) {
  const no = (reason, key) => ({ verdict: 'refuse', reason, ...(key ? { key } : {}) });
  const { layout, config } = policy;
  const git = statOf(join(pack, layout.gitDirectory));
  if (!git) return no('git_missing');
  if (git.isSymbolicLink()) return no('link');
  if (!git.isDirectory()) return no('git_not_directory');
  if (layout.mustNotBeLink.some((p) => statOf(join(pack, p))?.isSymbolicLink())) return no('link');
  if (layout.forbidden.some((p) => statOf(join(pack, p)))) return no('forbidden_file');
  const holds = (p) => { const s = statOf(join(pack, p)); return s !== null && (!s.isDirectory() || readdirSync(join(pack, p)).length > 0); };
  if (layout.mustBeEmptyIfPresent.some(holds)) return no('forbidden_file');
  const entries = [];
  for (const file of config.files.filter((f) => existsSync(join(pack, f)))) {
    const args = policy.git.readConfigArgs.map((a) => a.replace('{file}', join(pack, file)));
    const r = spawnSync('git', args, { cwd: tmpdir(), env: cleanEnv(), encoding: 'utf8' });
    if (r.status !== 0) return no('config_unreadable');
    for (const item of r.stdout.split('\0').filter(Boolean)) {
      const at = item.indexOf('\n');
      entries.push(at < 0 ? { key: item, value: null } : { key: item.slice(0, at), value: item.slice(at + 1) });
    }
  }
  const remotes = new Set(entries.map((e) => ({ ...shape(e.key) })).filter((s) => s.name === 'remote.*.url').map((s) => s.sub));
  for (const { key, value } of entries) {
    const { name, sub } = shape(key);
    if (name.startsWith('remote.*.') && sub.startsWith('-')) return no('key', key);
    if (config.overridden.includes(name)) continue;
    if (!config.allowed.includes(name)) return no('key', key);
    const rule = config.values[name];
    if (!rule) continue;
    if (value === null || [...value].some((ch) => ch < ' ' || ch === '\x7f')) return no('value', key);
    if (rule.kind === 'url' && !config.valueKinds.url.patterns.some((p) => new RegExp(p).test(value))) return no('value', key);
    if (rule.kind === 'listedRemoteOrDot' && value !== '.' && !remotes.has(value)) return no('value', key);
  }
  const tree = walk(pack, skippable(pack));
  if (tree.some((e) => layout.mustNotBeLinkAnywhere.includes(e.name) && e.link)) return no('link');
  if (tree.some((e) => layout.forbiddenAnywhere.includes(e.name))) return no('forbidden_file');
  const attributeFiles = [...tree.filter((e) => layout.attributeFilesAnywhere.includes(e.name)).map((e) => e.path), ...layout.attributeFiles];
  if (attributeFiles.some((p) => existsSync(join(pack, p)) && badAttributes(readFileSync(join(pack, p), 'utf8')))) return no('attribute');
  return { verdict: 'allow' };
}

for (const c of cases) {
  test(`t/3159 case ${c.id}: ${c.name}`, (t) => {
    const pack = temp(t, c.id);
    if (!build(pack, c)) { t.skip('this machine cannot create a file link'); return; }
    assert.deepEqual(check(pack), c.expect);
  });
}

test('t/3159: every reason and every value rule has a case', () => {
  const reasons = new Set(cases.map((c) => c.expect.reason).filter(Boolean));
  assert.deepEqual(policy.reasons.filter((r) => !reasons.has(r)), []);
  const keys = cases.map((c) => c.expect.key).filter(Boolean).map((k) => shape(k).name);
  assert.deepEqual(Object.keys(policy.config.values).filter((k) => !keys.includes(k)), []);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
});

test('t/3159: a real git clone, pointed at an https, ssh and scp address, passes', (t) => {
  const origin = temp(t, 'origin');
  const env = cleanEnv();
  execFileSync('git', ['init', '-q', '--bare', origin], { env });
  const pack = join(temp(t, 'clone'), 'pack');
  execFileSync('git', ['clone', '-q', origin, pack], { env, stdio: 'pipe' });
  for (const url of ['https://github.com/example/pack.git', 'ssh://git@github.com/example/pack.git', 'git@github.com:example/pack.git']) {
    execFileSync('git', ['-C', pack, 'remote', 'set-url', 'origin', url], { env });
    assert.deepEqual(check(pack), { verdict: 'allow' }, url);
  }
});

// Security t/3156#4: the run-a-program cases are proven against real git. Each row: the case it backs, the config that runs `mark`, and the git command.
const PROOFS = [
  { id: 'override-fsmonitor', config: (m) => `[core]\n\tfsmonitor = "${m}; false"\n`, run: ['status'], stopped: true },
  { id: 'override-hookspath', config: () => '[core]\n\thooksPath = hooks\n', hook: 'hooks/pre-commit', run: ['commit', '-q', '--allow-empty', '-m', 'x'], stopped: true },
  { id: 'filter-clean', config: (m) => `[filter "x"]\n\tclean = "${m}; cat"\n`, attributes: '* filter=x\n', run: ['add', 'f.txt'] },
  { id: 'diff-textconv', config: (m) => `[diff "x"]\n\ttextconv = "${m}; cat"\n`, attributes: '* diff=x\n', run: ['log', '-p', '-1'] },
  { id: 'diff-external', config: (m) => `[diff]\n\texternal = "${m}; true"\n`, run: ['diff'] },
  { id: 'ssh-command', config: (m) => `[core]\n\tsshCommand = "${m}; false"\n`, run: ['ls-remote', 'ssh://git@host.invalid/x'] },
  { id: 'credential-helper', config: (m) => `[credential]\n\thelper = "!${m}; true"\n`, run: ['credential', 'fill'], input: 'protocol=https\nhost=host.invalid\n\n' },
  { id: 'alias', config: (m) => `[alias]\n\tmarkit = "!${m}"\n`, run: ['markit'] },
  { id: 'include', config: () => '[include]\n\tpath = extra.config\n', extra: (m) => `[core]\n\tfsmonitor = "${m}; false"\n`, run: ['status'] },
  { id: 'url-ext', config: (m) => `[protocol "ext"]\n\tallow = always\n[remote "evil"]\n\turl = "ext::sh -c ${m.replaceAll(' ', '% ')}"\n`, run: ['ls-remote', 'evil'], stopped: true },
];

for (const p of PROOFS) {
  test(`t/3159 real git: ${p.id} runs a program${p.stopped ? ', and the fixed arguments stop it' : ''}`, (t) => {
    assert.ok(cases.some((c) => c.id === p.id), 'the proof backs a case');
    const attempt = (fixed) => {
      const pack = temp(t, p.id);
      const env = cleanEnv();
      const git = (args, input) => spawnSync('git', args, { cwd: pack, env, input, encoding: 'utf8' });
      git(['init', '-q']);
      git(['config', 'user.name', 'x']);
      git(['config', 'user.email', 'x@example.invalid']);
      put(pack, 'f.txt', 'one\n');
      git(['add', 'f.txt']);
      git(['commit', '-q', '-m', 'first']);
      put(pack, 'f.txt', 'two\n');
      const marker = join(pack, 'ran.marker').replaceAll('\\', '/');
      const mark = `echo ran > '${marker}'`;
      writeFileSync(join(pack, '.git/config'), readFileSync(join(pack, '.git/config'), 'utf8') + p.config(mark));
      if (p.attributes) put(pack, '.gitattributes', p.attributes);
      if (p.extra) put(pack, '.git/extra.config', p.extra(mark));
      if (p.hook) { put(pack, p.hook, `#!/bin/sh\n${mark}\n`); execFileSync('git', ['update-index', '--add', '--chmod=+x', p.hook], { cwd: pack, env }); if (process.platform !== 'win32') execFileSync('chmod', ['+x', join(pack, p.hook)]); }
      rmSync(marker, { force: true });
      const args = fixed ? policy.git.args.map((a) => a.replace('{pack}', pack.replaceAll('\\', '/')).replace('{emptyDir}', temp(t, 'empty').replaceAll('\\', '/'))) : [];
      git([...args, ...p.run], p.input);
      return existsSync(join(pack, 'ran.marker'));
    };
    assert.equal(attempt(false), true, 'without the protections git runs the program');
    if (p.stopped) assert.equal(attempt(true), false, 'with the fixed arguments it does not');
  });
}

// Security t/3159#4: the two routes the config check cannot see.
const fixedArgs = (t, pack) => policy.git.args.map((a) => a.replace('{pack}', pack.replaceAll('\\', '/')).replace('{emptyDir}', temp(t, 'empty').replaceAll('\\', '/')));

test('t/3159 real git: a legacy remote file gives a remote the config never lists', (t) => {
  const pack = temp(t, 'legacy');
  const env = cleanEnv();
  execFileSync('git', ['init', '-q', pack], { env });
  put(pack, '.git/remotes/upstream', 'URL: ../elsewhere\n');
  const r = spawnSync('git', [...fixedArgs(t, pack), 'ls-remote', '--get-url', 'upstream'], { cwd: pack, env, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), '../elsewhere');
  assert.deepEqual(check(pack), { verdict: 'refuse', reason: 'forbidden_file' });
});

test('t/3159 real git: the fixed arguments stop a machine-wide LFS filter that an attribute from the index selects', (t) => {
  const attempt = (fixed) => {
    const pack = temp(t, 'lfs');
    const env = cleanEnv();
    const marker = join(pack, 'ran.marker').replaceAll('\\', '/');
    execFileSync('git', ['init', '-q', pack], { env });
    const global = join(temp(t, 'global'), 'gitconfig');
    writeFileSync(global, `[filter "lfs"]\n\tclean = "echo ran > '${marker}'; cat"\n\trequired = true\n`);
    env.GIT_CONFIG_GLOBAL = global;
    const git = (args) => execFileSync('git', args, { cwd: pack, env, stdio: 'pipe' });
    put(pack, '.gitattributes', '* filter=lfs\n');
    git([...fixedArgs(t, pack), 'add', '.gitattributes']);
    rmSync(join(pack, '.gitattributes')); // only the index holds the attribute now: a working-folder check does not see it
    rmSync(marker, { force: true });
    put(pack, 'f.txt', 'one\n');
    git([...(fixed ? fixedArgs(t, pack) : []), 'add', 'f.txt']);
    return existsSync(marker);
  };
  assert.equal(attempt(false), true, 'without the protections git runs the filter');
  assert.equal(attempt(true), false, 'with the fixed arguments it does not');
});

test('t/3159 real git: the outer repository reads attributes under a nested folder that has its own .git', (t) => {
  const pack = temp(t, 'nested');
  const env = cleanEnv();
  execFileSync('git', ['init', '-q', pack], { env });
  put(pack, 'sub/f.txt', 'one\n');
  execFileSync('git', ['add', 'sub/f.txt'], { cwd: pack, env, stdio: 'pipe' });
  execFileSync('git', ['init', '-q', join(pack, 'sub')], { env });
  put(pack, 'sub/.gitattributes', '* filter=x\n');
  const out = execFileSync('git', ['check-attr', 'filter', '--', 'sub/f.txt'], { cwd: pack, env, encoding: 'utf8' });
  assert.equal(out.trim(), 'sub/f.txt: filter: x');
});
