// t/2210: the PowerShell 7.4 floor leg is a standalone, NON-required workflow that installs a pinned, sha256-verified 7.4.x and proves it is 7.4 before testing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const rd = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8').replace(/\r\n/g, '\n');
const WF = rd('.github', 'workflows', 'powershell-74.yml');
const CI = rd('.github', 'workflows', 'ci.yml');

test('t/2210: PWSH_VERSION is a 7.4.x release and PWSH_SHA256 is a 64-hex digest; the download URL and the verification use them', () => {
  assert.match(WF, /^ {2}PWSH_VERSION: '7\.4\.\d+'$/m);
  assert.match(WF, /^ {2}PWSH_SHA256: '[0-9a-f]{64}'$/m);
  assert.match(WF, /releases\/download\/v\$\{PWSH_VERSION\}\/powershell-\$\{PWSH_VERSION\}-linux-x64\.tar\.gz/);
  const dl = WF.indexOf('curl -fsSL'), sum = WF.indexOf('sha256sum -c -'), ex = WF.indexOf('tar -xzf');
  assert.ok(dl > 0 && dl < sum && sum < ex, 'download, then verify, then extract');
  assert.match(WF, /echo "\$\{PWSH_SHA256\}  \$RUNNER_TEMP\/pwsh74\.tar\.gz" \| sha256sum -c -/);
});

test('t/2210: the leg proves it runs 7.4 (a step and the Pester step both refuse any other version) and runs exactly the four named suites', () => {
  assert.match(WF, /case "\$v" in 7\.4\.\*\) ;; \*\) echo "::error::expected PowerShell 7\.4\.x/);
  assert.match(WF, /\$PSVersionTable\.PSVersion\.Major -ne 7 -or \$PSVersionTable\.PSVersion\.Minor -ne 4\) \{ throw/);
  for (const s of ['RosettaStone.TopicManifest', 'TopicManifest', 'RosettaStone.Skeleton', 'ModuleSurface']) assert.ok(WF.includes(`"${s}"`), s);
  assert.match(WF, /\$r\.FailedCount -gt 0 -or \$r\.TotalCount -eq 0\) \{ exit 1 \}/, 'failed or zero tests fails the job');
  assert.match(WF, /if \(-not \(Test-Path -LiteralPath \$p\)\) \{ throw "missing suite/);
});

test('t/2210: NOT required: a separate workflow, no schedule, read-only permissions, not named in ci.yml (so not in ci-gate\'s needs)', () => {
  assert.match(WF, /^permissions:\n {2}contents: read\n/m);
  assert.ok(!/^\s*schedule:/m.test(WF), 'no schedule (a schedule would need scheduled-workflows.json)');
  assert.ok(!/powershell-74|pester-74/.test(CI), 'ci.yml does not reference the leg');
  assert.match(WF, /\n {2}pester-74:\n {4}name: pester \(PowerShell 7\.4 floor\)\n/);
  assert.match(WF, /# NOT REQUIRED/);
});

test('t/2210: every action is pinned to a full commit sha and Pester is the repo-pinned version', () => {
  for (const m of WF.matchAll(/uses: (\S+)/g)) assert.ok(/^\.\//.test(m[1]) || /@[0-9a-f]{40}$/.test(m[1]), `unpinned: ${m[1]}`);
  assert.match(WF, /PESTER_VERSION: '5\.7\.1'/);
  assert.match(CI, /PESTER_VERSION: '5\.7\.1'/, 'the same pin as ci.yml');
});
