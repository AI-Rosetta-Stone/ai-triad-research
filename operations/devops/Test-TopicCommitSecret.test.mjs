// t/3519: Test-TopicCommitSecret.ps1 on made-up topics. The fake key is generated here and is not real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';

const script = fileURLToPath(new URL('./Test-TopicCommitSecret.ps1', import.meta.url));
const fakeKey = () => 'ghp_' + randomBytes(18).toString('hex');

// GIT_* from a calling hook would point git at the wrong repository.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));

function topic(t) {
  const dir = mkdtempSync(join(tmpdir(), 'made-up-topic-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false',
      '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8', env });
    assert.equal(r.status, 0, `git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  const save = (name, text, message = `save ${name}`) => {
    writeFileSync(join(dir, name), text);
    git('add', '--', name);
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const start = save('notes.md', 'Made-up topic: lighthouse policy.\n');
  return { dir, git, save, start };
}

// The same environment with every folder that holds rg taken off PATH, so the scanner takes its built-in arm.
const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
const envWithoutRg = {
  ...env,
  [pathKey]: env[pathKey].split(delimiter).filter((d) => !['rg', 'rg.exe'].some((n) => existsSync(join(d, n)))).join(delimiter),
};

function scan(path, ...args) {
  return scanWith(env, path, ...args);
}

function scanWith(environment, path, ...args) {
  const r = spawnSync('pwsh', ['-NoProfile', '-File', script, '-Path', path, ...args], { encoding: 'utf8', env: environment, timeout: 120_000 });
  assert.equal(r.error, undefined, `pwsh did not run: ${r.error?.message}`);
  return { status: r.status, out: r.stdout + r.stderr };
}

test('a clean history passes', (t) => {
  const { dir } = topic(t);
  const r = scan(dir);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /PASS: no keys or passwords found/);
});

test('a key added and then removed fails, on a first push and on a later one, without printing it', (t) => {
  const { dir, save, start } = topic(t);
  const key = fakeKey();
  const added = save('sources.json', `{ "note": "${key}" }`);
  save('sources.json', '{ "note": "removed" }');
  for (const args of [[], ['-Base', start]]) {
    const r = scan(dir, ...args);
    assert.equal(r.status, 1, r.out);
    assert.ok(r.out.includes(`FINDING secret_token: commit ${added.slice(0, 9)} sources.json, line 1`), r.out);
    assert.ok(!r.out.includes(key), 'the key value must never be printed');
  }
});

test('a key in a small file of an unlisted type fails when rg is not on PATH', (t) => {
  const { dir, save } = topic(t);
  save('rows.jsonl', `{ "note": "${fakeKey()}" }\n`);
  const r = scanWith(envWithoutRg, dir);
  assert.match(r.out, /rg was not found/, 'the built-in arm must be the one under test');
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FINDING secret_token: commit [0-9a-f]{9} rows\.jsonl, line 1/);
});

// A made-up debate of about `megabytes` MB, one turn to a line.
const debate = (megabytes, lastTurn = 'Made-up last turn.') => {
  const turn = '{ "speaker": "keeper", "text": "Made-up turn about lighthouses." },\n';
  return `[\n${turn.repeat(Math.ceil((megabytes * 1024 * 1024) / turn.length))}{ "speaker": "keeper", "text": "${lastTurn}" }\n]\n`;
};

test('an 11 MB debate with no key passes (real debates are often over 10 MB)', (t) => {
  const { dir, save } = topic(t);
  save('debate.json', debate(11));
  for (const environment of [env, envWithoutRg]) {
    const r = scanWith(environment, dir);
    assert.equal(r.status, 0, r.out);
  }
});

test('a key at the end of an 11 MB debate fails', (t) => {
  const { dir, save } = topic(t);
  save('debate.json', debate(11, fakeKey()));
  const r = scan(dir);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FINDING secret_token: commit [0-9a-f]{9} debate\.json, line \d+/);
});

test('a file of an unlisted type too large to scan (over 100 MB) fails, with and without rg', (t) => {
  const { dir, save } = topic(t);
  save('rows.jsonl', `{ "note": "${fakeKey()}" }\n${'{ "row": "lighthouse" }\n'.repeat(4_500_000)}`);
  for (const environment of [env, envWithoutRg]) {
    const r = scanWith(environment, dir);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FINDING secret_scan_file_too_large: commit [0-9a-f]{9} rows\.jsonl/);
  }
});

test('a key only in a commit message fails', (t) => {
  const { dir, save, start } = topic(t);
  save('extra.md', 'more\n', `note ${fakeKey()}`);
  const r = scan(dir, '-Base', start);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FINDING secret_token: commit [0-9a-f]{9} message/);
});

test('a key brought in by a merge commit itself fails', (t) => {
  const { dir, git, save, start } = topic(t);
  git('switch', '-q', '-c', 'side');
  save('side.md', 'side\n');
  git('switch', '-q', 'main');
  save('main.md', 'main\n');
  git('merge', '-q', '--no-ff', '--no-commit', 'side');
  writeFileSync(join(dir, 'side.md'), `${fakeKey()}\n`);
  git('add', '--', 'side.md');
  git('commit', '-q', '-m', 'merge side');
  save('side.md', 'side\n');
  const r = scan(dir, '-Base', start);
  assert.equal(r.status, 1, r.out);
});

test('-AllHistory also reads other branches and annotated tag messages', (t) => {
  const { dir, git, save } = topic(t);
  git('switch', '-q', '-c', 'draft');
  save('draft.md', `${fakeKey()}\n`);
  git('switch', '-q', 'main');
  git('tag', '-a', 'v1', '-m', `release ${fakeKey()}`);
  assert.equal(scan(dir).status, 0, 'main alone is clean');
  const r = scan(dir, '-AllHistory');
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /draft\.md/);
  assert.match(r.out, /tag refs\/tags\/v1 message/);

  // The documented use before going public: a mirror clone, which is bare.
  const mirror = mkdtempSync(join(tmpdir(), 'made-up-mirror-'));
  t.after(() => rmSync(mirror, { recursive: true, force: true }));
  const c = spawnSync('git', ['clone', '-q', '--mirror', dir, mirror], { encoding: 'utf8', env });
  assert.equal(c.status, 0, c.stderr);
  const m = scan(mirror, '-AllHistory');
  assert.equal(m.status, 1, m.out);
  assert.match(m.out, /draft\.md/);
});

test('a range that cannot be read is "could not run" (2), never a pass', (t) => {
  const { dir } = topic(t);
  const r = scan(dir, '-Base', '0000000000000000000000000000000000000001');
  assert.equal(r.status, 2, r.out);
  assert.doesNotMatch(r.out, /PASS/);
});

test('a shallow clone is refused', (t) => {
  const { dir, save } = topic(t);
  save('extra.md', 'more\n');
  const clone = mkdtempSync(join(tmpdir(), 'made-up-clone-'));
  t.after(() => rmSync(clone, { recursive: true, force: true }));
  const c = spawnSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(dir).href, clone], { encoding: 'utf8', env });
  assert.equal(c.status, 0, c.stderr);
  const r = scan(clone, '-AllHistory');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /shallow clone/);
});
