# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

<#
.SYNOPSIS
    t/1070: operations/devops/refactorer/drive.ps1 against scratch git repos, a stub model and a stub verify script.

.DESCRIPTION
    Nothing here touches the real repo or a real model. Each test builds a scratch repo (a `main` commit holding one fixture file),
    writes a packet for it, and runs the REAL drive.ps1 as a child `pwsh -File` with:
      - a stub model command (what the model "does" to the file),
      - a stub verify script (PASS when the file still says OK, FAIL otherwise).
    Covered: PASS (one commit, pathspec only, branch moved, results line, other changes left alone), FAIL (tree restored, no commit),
    TIMEOUT (process killed), a missing model command, a wrong worktree path, a branch checked out elsewhere, a dirty reused
    worktree, a branch that moved during the run, a second packet that builds on the first.
#>

BeforeDiscovery {
    # Evaluated at discovery, before BeforeAll runs: decides which tests are skipped (the stub verify script runs under node).
    $hasNode = [bool](Get-Command node -ErrorAction SilentlyContinue)
}

Describe 'drive.ps1 (t/1070)' -Tag 'devops' {

    BeforeAll {
        $script:Src = (Resolve-Path (Join-Path $PSScriptRoot '..')).ProviderPath
        $script:Drive = Join-Path $script:Src 'operations/devops/refactorer/drive.ps1'
        $script:Pwsh = (Get-Process -Id $PID).Path
        $script:Node = (Get-Command node -ErrorAction SilentlyContinue)
        $script:Temps = [System.Collections.Generic.List[string]]::new()
        # t/1896: verify.mjs's CLI takes the machine-wide heavy-run lock. A test must NEVER queue behind a real run on a shared machine (on 2026-12-11 the t/1081 test waited the full 1200 s behind another
        # agent's hand-held lock and failed): point the lock at a private temp directory for these tests.
        $script:PrevLockDir = $env:HEAVY_LOCK_DIR
        $env:HEAVY_LOCK_DIR = Join-Path ([IO.Path]::GetTempPath()) ('heavy-lock-test-' + [guid]::NewGuid().ToString('N').Substring(0, 8) + '/heavy-run')

        function New-Temp([string]$Prefix) {
            $d = Join-Path ([IO.Path]::GetTempPath()) "$Prefix-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
            New-Item -ItemType Directory -Path $d | Out-Null
            $script:Temps.Add($d)
            $d
        }
        function ConvertTo-FlatText([string]$Text) {
            # PowerShell's error renderer decorates and line-wraps a message (ANSI colour, a ` | ` gutter, a width that differs between a
            # Windows terminal and a Linux runner), so an assertion on a phrase breaks when the wrap falls inside it. Match on flat text.
            $t = $Text -replace "`e\[[0-9;]*m", ''
            $t = $t -replace '(?m)^[ \t]*\|[ \t]?', ''
            ($t -replace '\s+', ' ').Trim()
        }
        function Invoke-TestGit([string]$Dir, [string[]]$GitArgs) {
            $env:GIT_CONFIG_GLOBAL = $null
            $out = & git -C $Dir -c user.email=t@example.invalid -c user.name=t -c core.autocrlf=false @GitArgs 2>&1
            [pscustomobject]@{ Out = (@($out) -join "`n").Trim(); Code = $LASTEXITCODE }
        }

        # Stub verify: PASS when the packet's file says OK, FAIL when not. Prints the same first-line shape as verify.mjs.
        $script:StubVerify = Join-Path (New-Temp 't1070-stub') 'verify-stub.mjs'
        Set-Content -LiteralPath $script:StubVerify -Value @'
import fs from 'node:fs';
import path from 'node:path';
const [packetPath, , repo] = process.argv.slice(2);
if (process.argv.includes('--mutation')) {   // t/1095 part 3: the pre-session mutation gate
  if (process.env.STUB_MUTLOG) fs.appendFileSync(process.env.STUB_MUTLOG, process.argv.slice(2).join(' ') + '\n');
  const t = fs.readFileSync(path.join(repo, JSON.parse(fs.readFileSync(packetPath, 'utf8')).file), 'utf8');
  const packetFile = path.join(repo, JSON.parse(fs.readFileSync(packetPath, 'utf8')).file);
  if (t.includes('MUTLEFT')) { fs.appendFileSync(packetFile, '\n// MUTATED'); console.log('PASS mutation=6/6 (100%) valid=6 invalid=0 bar=80% min=5'); process.exit(0); }   // a leftover mutation, a clean verdict
  if (t.includes('MUTUNKNOWN')) { fs.appendFileSync(packetFile, '\n// MUTATED'); console.log('UNKNOWN mutation=timeout (2 of 6 mutants run inside the 10 minute cap; no percentage is guessed)'); process.exit(2); }
  if (t.includes('MUTSTRAY')) { fs.writeFileSync(path.join(repo, 'leftover.tmp'), 'x'); console.log('PASS mutation=6/6 (100%) valid=6 invalid=0 bar=80% min=5'); process.exit(0); }
  if (t.includes('MUTUNDEFLEFT')) { fs.appendFileSync(packetFile, '\n// MUTATED'); console.log('FAIL mutation=1/6 (17%) valid=6 invalid=0 bar=80% min=5'); process.exit(1); }
  if (t.includes('MUTCRASH')) { console.error('ERROR: the mutation check could not run'); process.exit(2); }
  if (t.includes('UNDEF')) { console.log('FAIL mutation=1/6 (17%) valid=6 invalid=0 bar=80% min=5'); console.log('SURVIVED #2 C1 line 3: `if (x)` -> `if (!(x))`'); process.exit(1); }
  console.log('PASS mutation=6/6 (100%) valid=6 invalid=0 bar=80% min=5'); process.exit(0);
}
if (process.argv.includes('--baseline')) {   // t/1081: the pre-session baseline of the untouched worktree
  if (process.env.STUB_BASELOG) fs.appendFileSync(process.env.STUB_BASELOG, 'baseline\n');
  const t = fs.readFileSync(path.join(repo, JSON.parse(fs.readFileSync(packetPath, 'utf8')).file), 'utf8');
  if (t.includes('BASETESTS')) { console.log('FAIL baseline tests=3 failed lint=ok'); console.log('detail: 3 suites cannot load'); process.exit(1); }
  if (t.includes('BASELINT')) { console.log('FAIL baseline tests=ok lint=failed'); process.exit(1); }
  console.log('PASS baseline tests=ok lint=ok'); process.exit(0);
}
if (process.env.STUB_ARGLOG) fs.appendFileSync(process.env.STUB_ARGLOG, packetPath + '\n');   // which packet file verify was handed
const p = JSON.parse(fs.readFileSync(packetPath, 'utf8'));
if (!fs.existsSync(path.join(repo, p.file))) { console.log('FAIL file not found: ' + p.file); process.exit(1); }   // as verify.mjs: a deleted packet file is a FAIL verdict
const text = fs.readFileSync(path.join(repo, p.file), 'utf8');
if (text.includes('CRASH')) { console.error('ERROR: verify could not run'); process.exit(2); }   // verify.mjs's own crash shape (t/1078 item 4)
if (text.includes('GOOD')) { console.log('PASS cc=7/10 tests=ok lint=ok'); process.exit(0); }
console.log('FAIL cc=13/10 tests=2 failed lint=ok');
console.log('detail line');
process.exit(1);
'@

        # A scratch repo: branch main with one commit holding taxonomy-editor/src/a.ts, plus a packet for it.
        function New-Scratch {
            param([string]$Original = '// ORIGINAL')
            $r = New-Temp 't1070-repo'
            & git -C $r init -q -b main
            # A repo-local identity (shared by its worktrees), so drive.ps1's own commit works on a runner with no global git identity.
            & git -C $r config user.email 't@example.invalid'
            & git -C $r config user.name 't'
            New-Item -ItemType Directory -Path (Join-Path $r 'taxonomy-editor/src') -Force | Out-Null
            Set-Content -LiteralPath (Join-Path $r 'taxonomy-editor/src/a.ts') -Value $Original
            Set-Content -LiteralPath (Join-Path $r 'other.txt') -Value 'untouched'
            Set-Content -LiteralPath (Join-Path $r '.gitignore') -Value 'node_modules/'   # as the real repo: an installed node_modules is not "dirty"
            $null = Invoke-TestGit $r @('add', '-A')
            $null = Invoke-TestGit $r @('commit', '-q', '-m', 'base')
            $packet = Join-Path $r 'p1.json'
            [ordered]@{
                id = '9b18718e5d4b'; file = 'taxonomy-editor/src/a.ts'; function = 'big'; startLine = 1; endLine = 30; cc = 20; targetCc = 10
                testCommand = 'x'; characterizationTest = $null; ticket = 't/1032'; issue = 5065
            } | ConvertTo-Json | Set-Content -LiteralPath $packet
            [pscustomobject]@{ Repo = $r; Packet = $packet; Wt = (Join-Path $r '.worktrees/refactor-9b18718e5d4b') }
        }

        # Runs drive.ps1 as a child process. Returns Code, Out (stdout + stderr) and the parsed results lines.
        function Invoke-Drive($S, [string]$Model, [hashtable]$Extra = @{}, [string]$PacketPath = $null, [switch]$WithInstall, [switch]$RealVerify, [switch]$NoSh, [switch]$WithMutation, [string]$VerifyOverride = $null) {
            $argsList = @('-NoProfile', '-NonInteractive', '-File', $script:Drive, $(if ($PacketPath) { $PacketPath } else { $S.Packet }),
                '-RepoRoot', $S.Repo, '-VerifyScript', $(if ($VerifyOverride) { $VerifyOverride } elseif ($RealVerify) { Join-Path $script:Src 'operations/devops/refactorer/verify.mjs' } else { $script:StubVerify }), '-ToolsRoot', $(if ($RealVerify) { $script:Src } else { $S.Repo }), '-BaseRef', 'main')
            if (-not $WithInstall) { $argsList += '-SkipInstall' }
            if (-not $WithMutation) { $argsList += '-SkipMutation' }   # the mutation gate has its own tests; the stub verify only answers it when asked   # the install step has its own tests; the real pnpm never runs here
            if ($Model) { $argsList += @('-ModelCommand', $Model) }
            if (-not $Extra.ContainsKey('LocalMaxCc')) { $argsList += @('-LocalMaxCc', '99') }   # t/1125: the scratch packet has cc 20; the routing tests set their own limits
            foreach ($k in $Extra.Keys) { $argsList += @("-$k", [string]$Extra[$k]) }
            $saved = $env:REFACTOR_MODEL_COMMAND; $env:REFACTOR_MODEL_COMMAND = $null
            $savedPath = $env:PATH
            if ($NoSh -and $IsWindows) {   # t/1081 change 5: the pilot's pwsh child had no sh on PATH. Windows only: on POSIX /bin and /usr/bin hold sh AND node/git, and Node's shell is /bin/sh by absolute path anyway.
                $sep = [IO.Path]::PathSeparator
                $env:PATH = (($env:PATH -split [regex]::Escape($sep)) | Where-Object { $_ -and -not (Test-Path -LiteralPath (Join-Path $_ 'sh')) -and -not (Test-Path -LiteralPath (Join-Path $_ 'sh.exe')) }) -join $sep
            }
            $env:STUB_ARGLOG = Join-Path $S.Repo 'verify.args'; $env:STUB_MUTLOG = Join-Path $S.Repo 'mutation.args'
            try { $out = & $script:Pwsh @argsList 2>&1; $code = $LASTEXITCODE } finally { $env:REFACTOR_MODEL_COMMAND = $saved; $env:STUB_ARGLOG = $null; $env:STUB_MUTLOG = $null; $env:PATH = $savedPath }
            $rp = Join-Path $S.Repo '.refactor-queue/results.jsonl'
            $results = if (Test-Path -LiteralPath $rp) { @(Get-Content -LiteralPath $rp | Where-Object { $_ } | ForEach-Object { try { $o = $_ | ConvertFrom-Json -ErrorAction Stop; if ($o -is [pscustomobject] -and $o.PSObject.Properties['id'] -and $o.PSObject.Properties['result'] -and $o.PSObject.Properties['route']) { $o } } catch { $null } }) } else { @() }   # tolerant: the routing tests plant junk lines; only the driver's own lines (with route) count
            [pscustomobject]@{ Code = $code; Out = (ConvertTo-FlatText (@($out) -join "`n")); Results = $results }
        }
    }

    AfterAll {
        if ($null -eq $script:PrevLockDir) { Remove-Item Env:HEAVY_LOCK_DIR -ErrorAction SilentlyContinue } else { $env:HEAVY_LOCK_DIR = $script:PrevLockDir }
        foreach ($d in @($script:Temps)) {
            if ($d) {
                & git -C $d worktree prune 2>$null
                Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }

    It 'PASS: one commit on the branch with a pathspec, the branch moved, one results line' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Code | Should -Be 0 -Because $r.Out
        $r.Results.Count | Should -Be 1
        $r.Results[0].id | Should -Be '9b18718e5d4b'
        $r.Results[0].result | Should -Be 'PASS'
        $r.Results[0].ccBefore | Should -Be 20
        $r.Results[0].ccAfter | Should -Be 7
        $r.Results[0].verify | Should -Be 'PASS cc=7/10 tests=ok lint=ok'
        $r.Results[0].minutes | Should -BeOfType ([double])
        # The branch (default feat/t1031) was created from main and moved by exactly one commit that touches ONLY the packet's file.
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '1'
        (Invoke-TestGit $s.Repo @('log', '-1', '--format=%s', 'feat/t1031')).Out | Should -Be 't/1032: big CC 20->7'
        (Invoke-TestGit $s.Repo @('show', '--name-only', '--format=', 'feat/t1031')).Out | Should -Be 'taxonomy-editor/src/a.ts'
        # S4 (t/1074): no -CoAuthor means NO trailer (the model is the local one, not Claude).
        (Invoke-TestGit $s.Repo @('log', '-1', '--format=%B', 'feat/t1031')).Out | Should -Be 't/1032: big CC 20->7'
        (Invoke-TestGit $s.Repo @('log', '-1', '--format=%B', 'feat/t1031')).Out | Should -Not -Match 'Co-Authored-By'
        (Invoke-TestGit $s.Wt @('status', '--porcelain')).Out | Should -BeNullOrEmpty -Because 'the worktree is clean after the commit'
        # Nothing was pushed, and the shared checkout (the scratch repo root) stayed on main with its file untouched.
        (Invoke-TestGit $s.Repo @('branch', '--show-current')).Out | Should -Be 'main'
        (Get-Content (Join-Path $s.Repo 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL'
        (Invoke-TestGit $s.Repo @('remote')).Out | Should -BeNullOrEmpty
    }

    It 'B2: ANY change outside the packet''s paths is a FAIL with no commit, even when verify passes; only the packet paths are discarded, the stray work is left and named' -Skip:(-not $hasNode) {
        # An untracked stray file next to a GOOD packet file.
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'; Set-Content stray.txt 'not mine'"
        $r.Code | Should -Be 1 -Because $r.Out
        $r.Results[0].result | Should -Be 'FAIL'
        $r.Results[0].verify | Should -Be 'stray changes outside the packet''s paths: stray.txt (verify said: PASS cc=7/10 tests=ok lint=ok)'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0' -Because 'verify PASS is not enough when the session touched other paths'
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL' -Because 'the packet path is discarded'
        Test-Path (Join-Path $s.Wt 'stray.txt') | Should -BeTrue -Because 'what the model made elsewhere is never deleted'
        $r.Out | Should -Match 'changed paths outside the packet''s \(left in the worktree, not committed, not discarded\): stray\.txt'
        # A TRACKED file outside the packet's paths, edited by the model, is a FAIL too, and is not reverted.
        $s2 = New-Scratch
        $r2 = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// GOOD'; Set-Content other.txt 'tracked but not the packet''s'"
        $r2.Results[0].result | Should -Be 'FAIL'
        $r2.Results[0].verify | Should -Match 'stray changes outside the packet''s paths: other.txt'
        (Get-Content (Join-Path $s2.Wt 'other.txt')) | Should -Be 'tracked but not the packet''s'
        (Invoke-TestGit $s2.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        # A stray file in a NEW directory is found too (status lists files, not the folder), and a rename of a tracked file counts.
        $s3 = New-Scratch
        $r3 = Invoke-Drive $s3 "Set-Content taxonomy-editor/src/a.ts '// GOOD'; New-Item -ItemType Directory newdir | Out-Null; Set-Content newdir/x.txt 'x'; git mv other.txt renamed.txt"
        $r3.Results[0].result | Should -Be 'FAIL'
        $r3.Results[0].verify | Should -Match 'newdir/x.txt'
        $r3.Results[0].verify | Should -Match 'other.txt'
        $r3.Results[0].verify | Should -Match 'renamed.txt'
        # A TIMEOUT stays a TIMEOUT even with a stray file; a packet path plus its characterization test is NOT stray.
        $s4 = New-Scratch
        $p4 = Get-Content $s4.Packet -Raw | ConvertFrom-Json
        $p4.characterizationTest = [pscustomobject]@{ path = 'taxonomy-editor/src/a.characterization.test.ts'; note = 'write first' }
        $p4 | ConvertTo-Json | Set-Content $s4.Packet
        $ok = Invoke-Drive $s4 "Set-Content taxonomy-editor/src/a.ts '// GOOD'; Set-Content taxonomy-editor/src/a.characterization.test.ts 'it()'"
        $ok.Results[0].result | Should -Be 'PASS' -Because $ok.Out
        $s5 = New-Scratch
        $to = Invoke-Drive $s5 "Set-Content stray.txt 'x'; Start-Sleep -Seconds 60" @{ CapMinutes = 0.04 }
        $to.Results[0].result | Should -Be 'TIMEOUT' -Because 'a killed session is a TIMEOUT, not a stray-file FAIL'
    }

    It 'B3: a characterization test the model STAGED is unstaged and removed too; a packet file the model DELETED is restored' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $p = Get-Content $s.Packet -Raw | ConvertFrom-Json
        $p.characterizationTest = [pscustomobject]@{ path = 'taxonomy-editor/src/a.characterization.test.ts'; note = 'write first' }
        $p | ConvertTo-Json | Set-Content $s.Packet
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.characterization.test.ts 'it()'; git add taxonomy-editor/src/a.characterization.test.ts; Remove-Item taxonomy-editor/src/a.ts"
        $r.Results[0].result | Should -Be 'FAIL' -Because $r.Out
        Test-Path (Join-Path $s.Wt 'taxonomy-editor/src/a.characterization.test.ts') | Should -BeFalse
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL' -Because 'a deleted packet file is restored'
        (Invoke-TestGit $s.Wt @('status', '--porcelain')).Out | Should -BeNullOrEmpty -Because 'nothing staged or modified is left behind'
    }

    It 'B3: a discard that git refuses is an ERROR naming the command and git''s message, never a quiet leftover' -Skip:(-not $hasNode) {
        $s = New-Scratch
        # The model leaves index.lock behind, so the driver''s `git restore` cannot run.
        $model = "Set-Content taxonomy-editor/src/a.ts '// BROKEN'; New-Item -ItemType File (Join-Path (git rev-parse --absolute-git-dir) 'index.lock') | Out-Null"
        $r = Invoke-Drive $s $model
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match '^git restore --source=HEAD --staged --worktree -- taxonomy-editor/src/a\.ts exited \d+: .*\(verify said: FAIL cc=13/10'
        $r.Results[0].verify | Should -Match 'index.lock'
        $r.Out | Should -Match 'Goal:\s+Run git restore in the worktree'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
    }

    It 'S4: -CoAuthor adds exactly the trailer the caller names; blank adds none' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ CoAuthor = 'Qwen Local <qwen@example.invalid>' }
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        (Invoke-TestGit $s.Repo @('log', '-1', '--format=%B', 'feat/t1031')).Out | Should -Be "t/1032: big CC 20->7`n`nCo-Authored-By: Qwen Local <qwen@example.invalid>"
        $s2 = New-Scratch
        $r2 = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ CoAuthor = '   ' }
        (Invoke-TestGit $s2.Repo @('log', '-1', '--format=%B', 'feat/t1031')).Out | Should -Be 't/1032: big CC 20->7'
    }

    It 'B3: a `git add` that git refuses is an ERROR naming that command (not a later commit failure), and nothing moves' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $model = "Set-Content taxonomy-editor/src/a.ts '// GOOD'; New-Item -ItemType File (Join-Path (git rev-parse --absolute-git-dir) 'index.lock') | Out-Null"
        $r = Invoke-Drive $s $model
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match '^git add -- taxonomy-editor/src/a\.ts exited \d+: .*\(verify said: PASS cc=7/10'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
    }

    It 'B1: verify is handed a PRIVATE COPY of the packet, not the live file the model can edit' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        $handed = @(Get-Content (Join-Path $s.Repo 'verify.args'))[0]
        [IO.Path]::GetFullPath($handed) | Should -Not -Be ([IO.Path]::GetFullPath($s.Packet))
        $handed | Should -Match 'refactor-packet-9b18718e5d4b-[0-9a-f]{32}.json$'
        Test-Path -LiteralPath $handed | Should -BeFalse -Because 'the private copy is removed afterwards'
    }

    It 'B1: a model that gets past the read-only mark and edits its packet copy (targetCc, file, testCommand) cannot change the verdict: the run is an ERROR, nothing is committed' -Skip:(-not $hasNode) {
        $s = New-Scratch
        # The packet copy is made writable and rewritten to point at other.txt, which says GOOD; the real file is left broken. Judged by the live packet this would PASS.
        $model = "Set-ItemProperty `$env:REFACTOR_PACKET -Name IsReadOnly -Value `$false; `$p = Get-Content `$env:REFACTOR_PACKET -Raw | ConvertFrom-Json; `$p.file = 'other.txt'; `$p.targetCc = 99; `$p.testCommand = 'true'; `$p | ConvertTo-Json | Set-Content `$env:REFACTOR_PACKET; Set-Content other.txt 'GOOD'; Set-Content taxonomy-editor/src/a.ts '// BROKEN'"
        $r = Invoke-Drive $s $model
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Be 'the model changed or removed the packet file; its work was not verified or committed'
        $r.Out | Should -Match 'changed during the model session'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        Test-Path (Join-Path $s.Repo 'verify.args') | Should -BeFalse -Because 'verify never ran on a tampered packet'
        # A packet the model DELETED counts as changed too.
        $s2 = New-Scratch
        $r2 = Invoke-Drive $s2 "Set-ItemProperty `$env:REFACTOR_PACKET -Name IsReadOnly -Value `$false; Remove-Item `$env:REFACTOR_PACKET; Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        # Windows lets the owner delete a file in a directory (the hash check then gives ERROR); a POSIX 0500 directory refuses the delete (copy intact, PASS).
        $r2.Results[0].result | Should -Be $(if ($IsWindows) { 'ERROR' } else { 'PASS' })
        (Invoke-TestGit $s2.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be $(if ($IsWindows) { '0' } else { '1' })
    }

    It 't/1095 (1): the session gets a read-only private COPY, never the queue path; a model that writes REFACTOR_PACKET cannot touch the queue file, and the copy is removed afterwards' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $before = (Get-FileHash -LiteralPath $s.Packet -Algorithm SHA256).Hash
        $envFile = ($s.Repo -replace '\\', '/') + '/session.env'
        # The model records what it was handed, tries to overwrite it and to append to it, and does the real edit.
        $model = "`$env:REFACTOR_PACKET | Set-Content '$envFile'; try { Set-Content `$env:REFACTOR_PACKET 'CLOBBERED' -ErrorAction Stop; 'wrote' | Add-Content '$envFile' } catch { 'write-refused' | Add-Content '$envFile' }; Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r = Invoke-Drive $s $model
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        $seen = @(Get-Content $envFile)
        [IO.Path]::GetFullPath($seen[0]) | Should -Not -Be ([IO.Path]::GetFullPath($s.Packet)) -Because 'REFACTOR_PACKET is never the queue path'
        $seen[0] | Should -Match 'refactor-session-9b18718e5d4b-[0-9a-f]{32}'
        $seen[1] | Should -Be 'write-refused' -Because 'the copy is read-only'
        (Get-FileHash -LiteralPath $s.Packet -Algorithm SHA256).Hash | Should -Be $before -Because 'the queue file is byte-identical after the run'
        Test-Path -LiteralPath (Split-Path -Parent $seen[0]) | Should -BeFalse -Because 'the private copy directory is removed afterwards'
    }

    It 't/1095 (3): a packet whose tests do not defend the function is UNDEFENDED: no model session, no commit, the survivors saved; exit 1' -Skip:(-not $hasNode) {
        $s = New-Scratch -Original '// UNDEF'
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'" -WithMutation
        $r.Code | Should -Be 1 -Because $r.Out
        $r.Results[0].result | Should -Be 'UNDEFENDED'
        $r.Results[0].verify | Should -Be 'FAIL mutation=1/6 (17%) valid=6 invalid=0 bar=80% min=5'
        Test-Path $ran | Should -BeFalse -Because 'the model session never started'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// UNDEF' -Because 'nothing was touched'
        Get-Content (Join-Path $s.Repo '.refactor-queue/logs/9b18718e5d4b.mutation.log') -Raw | Should -Match 'SURVIVED #2 C1'
        (Invoke-TestGit $s.Repo @('branch', '--list', 'refactor/*')).Out | Should -BeNullOrEmpty
        $r.Out | Should -Not -Match 'Exception|Error:' -Because 'UNDEFENDED is a verdict, not a crash'
    }

    It 't/1095 (TL gate read): a worktree left modified by the mutation run is ERROR mutation-dirty whatever verify said: no session, no commit, the mutated file and worktree LEFT as they are' -Skip:(-not $hasNode) {
        foreach ($case in @(
            @{ Name = 'a clean PASS verdict over a leftover mutation'; Text = '// MUTLEFT' },
            @{ Name = 'UNKNOWN (exit 2) with a modified file'; Text = '// MUTUNKNOWN' },
            @{ Name = 'an UNDEFENDED verdict with a modified file'; Text = '// MUTUNDEFLEFT' },
            @{ Name = 'a stray untracked file'; Text = '// MUTSTRAY' })) {
            $s = New-Scratch -Original $case.Text
            $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
            $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'" -WithMutation
            $r.Code | Should -Be 2 -Because "$($case.Name): $($r.Out)"
            $r.Results[0].result | Should -Be 'ERROR' -Because $case.Name
            $r.Results[0].verify | Should -Match '^mutation-dirty: mutation left the worktree modified: ' -Because $case.Name
            Test-Path $ran | Should -BeFalse -Because "no session: $($case.Name)"
            (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0' -Because "no commit: $($case.Name)"
            if ($case.Text -ne '// MUTSTRAY') {
                $r.Results[0].verify | Should -Match 'taxonomy-editor/src/a\.ts'
                (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts') -Raw) | Should -Match '// MUTATED' -Because 'the mutated file is left for a person to see, not restored'
            } else {
                Test-Path (Join-Path $s.Wt 'leftover.tmp') | Should -BeTrue -Because 'not cleaned up either'
                $r.Results[0].verify | Should -Match 'leftover\.tmp'
            }
            (Invoke-TestGit $s.Wt @('status', '--porcelain')).Out | Should -Not -BeNullOrEmpty -Because "left as found: $($case.Name)"
        }
    }

    It 't/1110 tripwire: a session that deletes a sibling worktree folder, or edits a tracked file in the shared checkout, is ERROR outside-touch (report only); a new sibling worktree is not a touch' -Skip:(-not $hasNode) {
        foreach ($case in @(
            @{ Name = 'deletes a sibling worktree folder'; Touch = { param($r) "Remove-Item -Recurse -Force '$r/.worktrees/sib'" }; Error = $true; Match = 'folder \.worktrees/sib' },
            @{ Name = 'edits a tracked file in the shared checkout'; Touch = { param($r) "Add-Content '$r/other.txt' 'edited'" }; Error = $true; Match = 'shared checkout''s status changed' },
            @{ Name = 'fast-forwards the shared HEAD'; Touch = { param($r) "git -C '$r' commit -q --allow-empty -m ff" }; Error = $false; Match = '' },
            @{ Name = 'moves the shared HEAD to a non-descendant'; Touch = { param($r) "git -C '$r' commit -q --amend --allow-empty -m amended" }; Error = $true; Match = 'not a fast-forward' },
            @{ Name = 'creates a NEW sibling worktree'; Touch = { param($r) "git -C '$r' worktree add -q --detach '$r/.worktrees/newsib' HEAD" }; Error = $false; Match = '' },
            @{ Name = 'a commit in a sibling worktree (its HEAD moves)'; Touch = { param($r) "git -C '$r/.worktrees/sib' commit -q --allow-empty -m sibling-work" }; Error = $false; Match = '' },
            @{ Name = 'touches nothing'; Touch = { param($r) '$null = 1' }; Error = $false; Match = '' })) {
            $s = New-Scratch
            $repo = $s.Repo -replace '\\', '/'
            $null = Invoke-TestGit $s.Repo @('worktree', 'add', '-q', '--detach', "$repo/.worktrees/sib", 'HEAD')
            $r = Invoke-Drive $s "$(& $case.Touch $repo); Set-Content taxonomy-editor/src/a.ts '// GOOD'"
            if ($case.Error) {
                $r.Code | Should -Be 2 -Because "$($case.Name): $($r.Out)"
                $r.Results[0].result | Should -Be 'ERROR' -Because $case.Name
                $r.Results[0].verify | Should -Match '^outside-touch: session touched paths outside its worktree: ' -Because $case.Name
                $r.Results[0].verify | Should -Match $case.Match -Because $case.Name
                # (main itself was rewritten in the amend case, so count the driver's commit by its subject, not by main..branch)
                (Invoke-TestGit $s.Repo @('log', '--format=%s', 'feat/t1031')).Out | Should -Not -Match 't/1032' -Because "no commit: $($case.Name)"
            }
            else {
                $r.Code | Should -Be 0 -Because "$($case.Name): $($r.Out)"
                $r.Results[0].result | Should -Be 'PASS' -Because $case.Name
            }
        }
    }

    It 't/1125 routing: a packet within every limit routes local and runs the session; every results line carries route and routeReason' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ LocalMaxCc = 20 }
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        $r.Results[0].route | Should -Be 'local'
        $r.Results[0].routeReason | Should -Match 'cc 20 <= 20'
        # A run that ends before the routing step still has both fields.
        $s2 = New-Scratch -Original '// BASETESTS'
        $r2 = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r2.Results[0].result | Should -Be 'ERROR'
        $r2.Results[0].PSObject.Properties.Name | Should -Contain 'route'
        $r2.Results[0].route | Should -BeNullOrEmpty
        $r2.Results[0].routeReason | Should -Match 'not reached'
    }

    It 't/1125 routing: each rule routes to complex with no session, ROUTED, exit 0, no commit, nothing touched' -Skip:(-not $hasNode) {
        foreach ($case in @(
            @{ Name = 'cc over the limit'; Original = '// ORIGINAL'; Extra = @{ LocalMaxCc = 19 }; Prior = $null; Reason = 'cc 20 is over the local limit 19' },
            @{ Name = 'file over the line limit'; Original = ((1..40 | ForEach-Object { "// line $_" }) -join "`n"); Extra = @{ LocalMaxLines = 30; LocalMaxCc = 99 }; Prior = $null; Reason = 'the file has 40 lines, over the local limit 30' },
            @{ Name = 'an earlier TIMEOUT'; Original = '// ORIGINAL'; Extra = @{ LocalMaxCc = 99 }; Prior = 'TIMEOUT'; Reason = 'an earlier local run of this packet ended TIMEOUT' },
            @{ Name = 'an earlier FAIL'; Original = '// ORIGINAL'; Extra = @{ LocalMaxCc = 99 }; Prior = 'FAIL'; Reason = 'an earlier local run of this packet ended FAIL' })) {
            $s = New-Scratch -Original $case.Original
            if ($case.Prior) {
                New-Item -ItemType Directory -Force -Path (Join-Path $s.Repo '.refactor-queue') | Out-Null
                Set-Content -LiteralPath (Join-Path $s.Repo '.refactor-queue/results.jsonl') -Value (@{ id = '9b18718e5d4b'; result = $case.Prior } | ConvertTo-Json -Compress)
            }
            $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
            $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'" $case.Extra
            $r.Code | Should -Be 0 -Because "$($case.Name): $($r.Out)"
            $last = $r.Results[-1]
            $last.result | Should -Be 'ROUTED' -Because $case.Name
            $last.route | Should -Be 'complex' -Because $case.Name
            $last.routeReason | Should -BeLike "$($case.Reason)*" -Because $case.Name
            $last.verify | Should -Match 'RefactorerComplex \(74fecdc3-2583-4d60-8a58-1fa7c5599cd7\)' -Because $case.Name
            Test-Path $ran | Should -BeFalse -Because "no local session: $($case.Name)"
            (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0' -Because "no commit: $($case.Name)"
            (Invoke-TestGit $s.Wt @('status', '--porcelain')).Out | Should -BeNullOrEmpty -Because "worktree untouched: $($case.Name)"
        }
    }

    It 't/1125 routing: only an earlier TIMEOUT or FAIL of THIS packet id counts (another id, UNDEFENDED, ERROR and ROUTED lines do not)' -Skip:(-not $hasNode) {
        $s = New-Scratch
        New-Item -ItemType Directory -Force -Path (Join-Path $s.Repo '.refactor-queue') | Out-Null
        $lines = @(
            @{ id = 'aaaaaaaaaaaa'; result = 'FAIL' }, @{ id = '9b18718e5d4b'; result = 'UNDEFENDED' }, @{ id = '9b18718e5d4b'; result = 'ERROR' }, @{ id = '9b18718e5d4b'; result = 'ROUTED' }) | ForEach-Object { $_ | ConvertTo-Json -Compress }
        Set-Content -LiteralPath (Join-Path $s.Repo '.refactor-queue/results.jsonl') -Value $lines
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ LocalMaxCc = 99 }
        $r.Results[-1].result | Should -Be 'PASS' -Because $r.Out
        $r.Results[-1].route | Should -Be 'local'
    }

    It 't/1125 routing: a packet file that cannot be read routes complex (reason: could not read the file), never local on a line count of 0' -Skip:(-not $hasNode) {
        $s = New-Scratch
        # The packet's file is a DIRECTORY at HEAD: it exists, but ReadAllLines throws. An always-PASS verify stub lets the run reach the routing step.
        $passVerify = Join-Path (New-Temp 't1125-pass') 'verify-pass.mjs'
        Set-Content -LiteralPath $passVerify -Value "console.log('PASS baseline tests=ok lint=ok'); process.exit(0);"
        $null = Invoke-TestGit $s.Repo @('rm', '-q', '-f', 'taxonomy-editor/src/a.ts')
        New-Item -ItemType Directory -Force -Path (Join-Path $s.Repo 'taxonomy-editor/src/a.ts') | Out-Null
        Set-Content -LiteralPath (Join-Path $s.Repo 'taxonomy-editor/src/a.ts/x.txt') -Value 'x'
        $null = Invoke-TestGit $s.Repo @('add', '-A')
        $null = Invoke-TestGit $s.Repo @('commit', '-q', '-m', 'file becomes a directory')
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'" @{ LocalMaxCc = 99 } -VerifyOverride $passVerify
        $r.Code | Should -Be 0 -Because $r.Out
        $r.Results[-1].result | Should -Be 'ROUTED'
        $r.Results[-1].route | Should -Be 'complex'
        $r.Results[-1].routeReason | Should -Match '^could not read the file taxonomy-editor/src/a\.ts'
        $r.Out | Should -Match 'routing could not read taxonomy-editor/src/a\.ts'
        Test-Path $ran | Should -BeFalse -Because 'no local session'
    }

    It 't/1125 routing: a truncated line, a non-object line and an id-less line in results.jsonl are skipped with a WARN; the packet still routes by its own history' -Skip:(-not $hasNode) {
        $junk = @('{"id":"9b18718e5d4b","result":"FA', '42', '"just a string"', '{}', '[]', 'null', '{"id":"aaaaaaaaaaaa","result":"FAIL"}', '{"result":"FAIL"}', '{"id":"9b18718e5d4b"}')
        # No FAIL of THIS packet among the junk: it routes local and runs, with the WARNs in the output.
        $s = New-Scratch
        New-Item -ItemType Directory -Force -Path (Join-Path $s.Repo '.refactor-queue') | Out-Null
        Set-Content -LiteralPath (Join-Path $s.Repo '.refactor-queue/results.jsonl') -Value $junk
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ LocalMaxCc = 99 }
        $r.Code | Should -Be 0 -Because $r.Out
        $r.Results[-1].result | Should -Be 'PASS' -Because $r.Out
        $r.Results[-1].route | Should -Be 'local'
        $r.Out | Should -Match 'skipped an unreadable \(truncated or malformed\) line'
        $r.Out | Should -Match 'skipped a line in .* that is not a result line \(no id or result\)'
        # A real FAIL of this packet after the junk still routes complex.
        $s2 = New-Scratch
        New-Item -ItemType Directory -Force -Path (Join-Path $s2.Repo '.refactor-queue') | Out-Null
        Set-Content -LiteralPath (Join-Path $s2.Repo '.refactor-queue/results.jsonl') -Value ($junk + '{"id":"9b18718e5d4b","result":"FAIL"}')
        $r2 = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ LocalMaxCc = 99 }
        $r2.Code | Should -Be 0 -Because $r2.Out
        $r2.Results[-1].result | Should -Be 'ROUTED'
        $r2.Results[-1].routeReason | Should -Match 'ended FAIL'
    }

    It 't/1125 routing red arm: an UNDEFENDED packet never launches the model command, even one that would route local; its line says complex' -Skip:(-not $hasNode) {
        $s = New-Scratch -Original '// UNDEF'
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'" @{ LocalMaxCc = 99 } -WithMutation
        $r.Code | Should -Be 1 -Because $r.Out
        $r.Results[0].result | Should -Be 'UNDEFENDED'
        $r.Results[0].route | Should -Be 'complex'
        $r.Results[0].routeReason | Should -Match 'mutation gate UNDEFENDED'
        Test-Path $ran | Should -BeFalse -Because 'the marker is written only if the model command ran'
    }

    It 't/1095 (TL gate read): the clean case still runs the session after the mutation gate' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'" -WithMutation
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        Test-Path $ran | Should -BeTrue
    }
    It 't/1095 (3): a defended packet runs the session after the gate, with the mutation flags passed; a gate that cannot run is an ERROR with no session; a failing baseline stops BEFORE the mutation run' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ MutationCapMinutes = 3 } -WithMutation
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        Test-Path $ran | Should -BeTrue
        (Get-Content (Join-Path $s.Repo 'mutation.args')) | Should -Match '--mutation --mutation-cap-min 3$'
        $c = New-Scratch -Original '// MUTCRASH'
        $ran2 = ($c.Repo -replace '\\', '/') + '/model.ran'
        $rc = Invoke-Drive $c "Set-Content '$ran2' 'yes'" -WithMutation
        $rc.Code | Should -Be 2 -Because $rc.Out
        $rc.Results[0].result | Should -Be 'ERROR'
        $rc.Results[0].verify | Should -Match '^mutation check could not run'
        Test-Path $ran2 | Should -BeFalse
        $b = New-Scratch -Original '// BASETESTS UNDEF'
        $rb = Invoke-Drive $b "Set-Content x y" -WithMutation
        $rb.Results[0].verify | Should -Match '^environment broken'
        Test-Path (Join-Path $b.Repo 'mutation.args') | Should -BeFalse -Because 'the baseline failed first, so the mutation run never started'
        # A non-TS packet is not gated (and says so).
        $o = New-Scratch
        $po = Join-Path $o.Repo 'p2.json'
        (Get-Content $o.Packet -Raw | ConvertFrom-Json | ForEach-Object { $_.file = 'other.txt'; $_ } | ConvertTo-Json) | Set-Content $po
        $ro = Invoke-Drive $o "Set-Content other.txt 'GOOD'" @{} $po -WithMutation
        $ro.Results[0].result | Should -Be 'PASS' -Because $ro.Out
        Test-Path (Join-Path $o.Repo 'mutation.args') | Should -BeFalse
        $ro.Out | Should -Match 'mutation gate applies to TypeScript/JavaScript packets only'
    }
    It 'B4: a model that commits (or moves HEAD) in the worktree makes the run an ERROR; its commits are never published and the worktree is kept' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $model = "Set-Content taxonomy-editor/src/a.ts '// GOOD'; git add taxonomy-editor/src/a.ts; git -c user.email=m@e.invalid -c user.name=model commit -q -m 'the model commits by itself'"
        $r = Invoke-Drive $s $model
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match '^the model made 1 commit\(s\) in the worktree: [0-9a-f]+ the model commits by itself \(not published; the worktree is kept\)$'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0' -Because 'the model''s own commit was not published'
        (Invoke-TestGit $s.Wt @('log', '-1', '--format=%s')).Out | Should -Be 'the model commits by itself' -Because 'the worktree is kept as the model left it'
        Test-Path (Join-Path $s.Repo 'verify.args') | Should -BeFalse -Because 'verify never ran'
        # A model that switches HEAD elsewhere (no new commit) is caught too.
        $s2 = New-Scratch
        $null = Invoke-TestGit $s2.Repo @('checkout', '-q', '-b', 'side')
        $null = Invoke-TestGit $s2.Repo @('commit', '-q', '--allow-empty', '-m', 'a commit the model switches to')
        $null = Invoke-TestGit $s2.Repo @('checkout', '-q', 'main')
        $r2 = Invoke-Drive $s2 "git checkout -q --detach side; Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r2.Results[0].result | Should -Be 'ERROR'
        (Invoke-TestGit $s2.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
    }

    It 't/1078 item 4: a verify that crashes (exit 2, no verdict line) is an ERROR and the changes are KEPT, not discarded as a FAIL' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// CRASH'"
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match 'verify could not run'
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// CRASH' -Because 'an unjudged refactor is not thrown away'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
    }

    It 'FAIL: the packet paths are restored, nothing is committed, the branch does not move, one FAIL line' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// BROKEN'"
        $r.Code | Should -Be 1 -Because $r.Out
        $r.Results[0].result | Should -Be 'FAIL'
        $r.Results[0].ccAfter | Should -Be 13
        $r.Results[0].verify | Should -Be 'FAIL cc=13/10 tests=2 failed lint=ok'
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL'
        (Invoke-TestGit $s.Wt @('status', '--porcelain')).Out | Should -BeNullOrEmpty
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
    }

    It 'FAIL also removes an untracked characterization test at the packet''s path, but only that path' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $p = Get-Content $s.Packet -Raw | ConvertFrom-Json
        $p.characterizationTest = [pscustomobject]@{ path = 'taxonomy-editor/src/a.characterization.test.ts'; note = 'write first' }
        $p | ConvertTo-Json | Set-Content $s.Packet
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// BROKEN'; Set-Content taxonomy-editor/src/a.characterization.test.ts 'it()'; Set-Content stray.txt 'x'"
        $r.Results[0].result | Should -Be 'FAIL'
        # B3 (t/1074): the NEW untracked characterization test is removed AND the tracked packet file is restored to HEAD. (A restore whose
        # pathspec included the untracked test used to fail as a whole, and the broken packet file stayed.)
        Test-Path (Join-Path $s.Wt 'taxonomy-editor/src/a.characterization.test.ts') | Should -BeFalse
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL'
        Test-Path (Join-Path $s.Wt 'stray.txt') | Should -BeTrue
    }

    It 'PASS with a characterization test commits the file and the test together, nothing else' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $p = Get-Content $s.Packet -Raw | ConvertFrom-Json
        $p.characterizationTest = [pscustomobject]@{ path = 'taxonomy-editor/src/a.characterization.test.ts'; note = 'write first' }
        $p | ConvertTo-Json | Set-Content $s.Packet
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'; Set-Content taxonomy-editor/src/a.characterization.test.ts 'it()'"
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        ((Invoke-TestGit $s.Repo @('show', '--name-only', '--format=', 'feat/t1031')).Out -split "`n" | Sort-Object) -join ',' | Should -Be 'taxonomy-editor/src/a.characterization.test.ts,taxonomy-editor/src/a.ts'
    }

    It 'TIMEOUT: a session past the cap is killed (its process tree), the changes are discarded even though verify would pass, one TIMEOUT line' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $pidFile = Join-Path $s.Repo 'model.pid'
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'; Set-Content '$($pidFile -replace '\\', '/')' `$PID; Start-Sleep -Seconds 60" @{ CapMinutes = 0.05 }
        $r.Code | Should -Be 1 -Because $r.Out
        $r.Results[0].result | Should -Be 'TIMEOUT'
        $r.Out | Should -Match 'ran past the 0.05 minute cap'
        # 3 s cap plus start-up. A failed kill waits the 10 s grace too, so at least 13 s = 0.217 min; 0.21 still catches that and leaves 3 s of headroom under load (t/2049).
        $r.Results[0].minutes | Should -BeLessThan 0.21
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        $modelPid = [int](Get-Content $pidFile)
        Get-Process -Id $modelPid -ErrorAction SilentlyContinue | Should -BeNullOrEmpty -Because 'the killed session must not keep running'
    }

    It 't/1078 item 6: a timed-out session''s DESCENDANTS are killed too (a real process group on POSIX, taskkill /T on Windows)' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $gcFile = (Join-Path $s.Repo 'grandchild.pid') -replace '\\', '/'
        $model = "`$gc = Start-Process (Get-Process -Id `$PID).Path -ArgumentList '-NoProfile','-NonInteractive','-Command','Start-Sleep -Seconds 120' -PassThru; Set-Content '$gcFile' `$gc.Id; Start-Sleep -Seconds 120"
        $r = Invoke-Drive $s $model @{ CapMinutes = 0.1 }
        $r.Results[0].result | Should -Be 'TIMEOUT' -Because $r.Out
        $gcPid = [int](Get-Content $gcFile)
        Start-Sleep -Milliseconds 500
        Get-Process -Id $gcPid -ErrorAction SilentlyContinue | Should -BeNullOrEmpty -Because 'the grandchild must die with the session'
    }

    It 't/1078 item 6 (POSIX): a descendant the session ORPHANED (reparented away from the tree) dies with the session, because it is in the session''s process group' -Skip:($IsWindows -or -not $hasNode) {
        $s = New-Scratch
        $orphanFile = Join-Path $s.Repo 'orphan.pid'
        $model = "sh -c '(sleep 120 & echo `$! > $orphanFile)'; Start-Sleep -Seconds 120"
        $r = Invoke-Drive $s $model @{ CapMinutes = 0.1 }
        $r.Results[0].result | Should -Be 'TIMEOUT' -Because $r.Out
        $orphan = [int](Get-Content $orphanFile)
        Start-Sleep -Milliseconds 500
        Get-Process -Id $orphan -ErrorAction SilentlyContinue | Should -BeNullOrEmpty -Because 'pgrep -P cannot see an orphan; only the process group reaches it'
    }

    It 'refuses with an actionable error and no results line when there is no model command' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $r = Invoke-Drive $s ''
        $r.Code | Should -Be 2
        $r.Out | Should -Match 'Goal:\s+Run the model session for packet 9b18718e5d4b'
        $r.Out | Should -Match 'Error:\s+no model command'
        $r.Out | Should -Match 'REFACTOR_MODEL_COMMAND'
        $r.Results.Count | Should -Be 0
        Test-Path $s.Wt | Should -BeFalse -Because 'nothing was created before the refusal'
    }

    It 'refuses a worktree path that is not <repo>/.worktrees/refactor-*: the shared checkout and other folders are never used' -Skip:(-not $hasNode) {
        $s = New-Scratch
        foreach ($bad in @($s.Repo, (Join-Path $s.Repo 'taxonomy-editor'), (Join-Path $s.Repo '.worktrees/other-name'), (New-Temp 't1070-elsewhere'))) {
            $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ WorktreePath = $bad }
            $r.Code | Should -Be 2 -Because "path $bad"
            $r.Out | Should -Match 'is not .*refactor-\*'
        }
        (Get-Content (Join-Path $s.Repo 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Not -Be '1'
    }

    It 't/2089: refuses a MAIN repository sitting at .worktrees/refactor-* (a clone, not a linked worktree) before any checkout there' -Skip:(-not $hasNode) {
        # The path check passes (right folder, a git root, clean), and before t/2089 the reuse path ran `checkout --detach` in it. The
        # worktree guard (worktree-guard.mjs, t/2078) sees that git-dir equals git-common-dir and stops the run first.
        $s = New-Scratch
        $null = Invoke-TestGit $s.Repo @('clone', '-q', $s.Repo, $s.Wt)
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Code | Should -Be 2
        $r.Out | Should -Match 'Goal:\s+Reuse in worktree'
        $r.Out | Should -Match 'the worktree guard refused it \(exit 2\)'
        $r.Out | Should -Match 'MAIN working tree'
        $r.Results.Count | Should -Be 0 -Because 'a refusal is not a run'
        (Invoke-TestGit $s.Wt @('symbolic-ref', '-q', 'HEAD')).Out | Should -Be 'refs/heads/main' -Because 'the clone was not checked out (still on its branch, not detached)'
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// ORIGINAL'
    }

    It 'refuses an unreadable or incomplete packet, and a branch that is checked out in a worktree' -Skip:(-not $hasNode) {
        $s = New-Scratch
        Set-Content (Join-Path $s.Repo 'bad.json') '{not json'
        $r = Invoke-Drive $s "x" @{} (Join-Path $s.Repo 'bad.json')
        $r.Code | Should -Be 2
        $r.Out | Should -Match 'Goal:\s+Read the work packet'
        Set-Content (Join-Path $s.Repo 'thin.json') '{"id":"9b18718e5d4b"}'
        (Invoke-Drive $s "x" @{} (Join-Path $s.Repo 'thin.json')).Out | Should -Match 'it lacks file, function, cc, ticket'
        # feat/t1031 checked out in the repo root itself: the driver must not move a checked-out branch.
        $null = Invoke-TestGit $s.Repo @('checkout', '-q', '-b', 'feat/t1031')
        $r2 = Invoke-Drive $s "x"
        $r2.Code | Should -Be 2
        $r2.Out | Should -Match 'is checked out in a worktree'
        $r2.Out | Should -Match 'A Refactorer worktree that has feat/t1031 checked out will cause exactly this'
        $r2.Out | Should -Match 'Switch that worktree off feat/t1031'
        $r2.Results.Count | Should -Be 0
    }

    It 'refuses to reuse a dirty worktree it did not make dirty, and does not discard anything in it' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $first = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// BROKEN'"
        $first.Results[0].result | Should -Be 'FAIL'
        Set-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts') '// SOMEONE ELSES WORK'
        $second = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $second.Code | Should -Be 2
        $second.Out | Should -Match 'uncommitted changes, which the driver will not discard'
        (Get-Content (Join-Path $s.Wt 'taxonomy-editor/src/a.ts')) | Should -Be '// SOMEONE ELSES WORK'
    }

    It 'a second packet builds on the first: the worktree is reused and the branch accumulates both commits' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $one = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD one'"
        $one.Results[0].result | Should -Be 'PASS' -Because $one.Out
        $p2 = Join-Path $s.Repo 'p2.json'
        (Get-Content $s.Packet -Raw | ConvertFrom-Json | ForEach-Object { $_.id = 'aaaaaaaaaaaa'; $_.function = 'second'; $_ } | ConvertTo-Json) | Set-Content $p2
        $two = Invoke-Drive $s "Add-Content taxonomy-editor/src/a.ts '// GOOD two'" @{} $p2
        $two.Results[1].result | Should -Be 'PASS' -Because $two.Out
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '2'
        (Invoke-TestGit $s.Repo @('show', 'feat/t1031:taxonomy-editor/src/a.ts')).Out | Should -Match 'GOOD one[\s\S]*GOOD two'
    }

    It 'ERROR: a branch that moves while the packet runs is never overwritten (compare-and-swap); the commit is kept in the worktree and the line says so' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $repo = $s.Repo -replace '\\', '/'
        # The "model" edits the file well AND moves feat/t1031 in the main repo, as a second driver run would.
        $model = "Set-Content taxonomy-editor/src/a.ts '// GOOD'; `$env:GIT_AUTHOR_NAME='t'; `$env:GIT_AUTHOR_EMAIL='t@e.invalid'; `$env:GIT_COMMITTER_NAME='t'; `$env:GIT_COMMITTER_EMAIL='t@e.invalid'; `$n = git -C '$repo' commit-tree -p main -m other 'main^{tree}'; git -C '$repo' update-ref refs/heads/feat/t1031 `$n"
        $r = Invoke-Drive $s $model
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match 'moved while the packet ran; the commit [0-9a-f]{40} is kept in the worktree only'
        $r.Out | Should -Match 'Error:\s+feat/t1031 is no longer at'
        (Invoke-TestGit $s.Repo @('log', '-1', '--format=%s', 'feat/t1031')).Out | Should -Be 'other' -Because 'the branch was not overwritten'
        (Invoke-TestGit $s.Wt @('log', '-1', '--format=%s', 'HEAD')).Out | Should -Be 't/1032: big CC 20->7'
    }

    It 'install: a TS packet in a worktree with no taxonomy-editor/node_modules installs once before the model runs; not again when it is there, not for other file types, not with -SkipInstall' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $count = ($s.Repo -replace '\\', '/') + '/install.count'
        $install = "Add-Content '$count' 'x'; New-Item -ItemType Directory -Force node_modules, taxonomy-editor/node_modules, lib/node_modules | Out-Null"
        # The model records whether the install had already happened when it started.
        $model = "Set-Content taxonomy-editor/src/a.ts '// GOOD'; Set-Content ('$count' + '.seen') (Test-Path taxonomy-editor/node_modules)"
        $r = Invoke-Drive $s $model @{ InstallCommand = $install } -WithInstall
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        (Get-Content $count).Count | Should -Be 1
        (Get-Content "$count.seen") | Should -Be 'True' -Because 'the install ran BEFORE the model session'
        Test-Path (Join-Path $s.Wt 'taxonomy-editor/node_modules') | Should -BeTrue
        # The SAME packet again reuses its worktree, which now has node_modules: no second install.
        $again = Invoke-Drive $s "Add-Content taxonomy-editor/src/a.ts '// GOOD two'" @{ InstallCommand = $install } -WithInstall
        $again.Results[1].result | Should -Be 'PASS' -Because $again.Out
        (Get-Content $count).Count | Should -Be 1
        # A DIFFERENT packet id has its own fresh worktree, so it installs again (each packet has its own worktree).
        $p2 = Join-Path $s.Repo 'p2.json'
        (Get-Content $s.Packet -Raw | ConvertFrom-Json | ForEach-Object { $_.id = 'aaaaaaaaaaaa'; $_.function = 'second'; $_ } | ConvertTo-Json) | Set-Content $p2
        $two = Invoke-Drive $s "Add-Content taxonomy-editor/src/a.ts '// GOOD three'" @{ InstallCommand = $install } $p2 -WithInstall
        $two.Results[2].result | Should -Be 'PASS' -Because $two.Out
        (Get-Content $count).Count | Should -Be 2

        # A packet for a file that is not TypeScript/JavaScript never installs, even in a fresh worktree.
        $s2 = New-Scratch
        $count2 = ($s2.Repo -replace '\\', '/') + '/install.count'
        $p3 = Join-Path $s2.Repo 'p3.json'
        (Get-Content $s2.Packet -Raw | ConvertFrom-Json | ForEach-Object { $_.file = 'other.txt'; $_ } | ConvertTo-Json) | Set-Content $p3
        $three = Invoke-Drive $s2 "Set-Content other.txt 'GOOD'" @{ InstallCommand = "Add-Content '$count2' 'x'" } $p3 -WithInstall
        $three.Results[0].result | Should -Be 'PASS' -Because $three.Out
        Test-Path $count2 | Should -BeFalse
        # -SkipInstall (the default in these tests) never installs.
        $s3 = New-Scratch
        $count3 = ($s3.Repo -replace '\\', '/') + '/install.count'
        $four = Invoke-Drive $s3 "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ InstallCommand = "Add-Content '$count3' 'x'" }
        $four.Results[0].result | Should -Be 'PASS' -Because $four.Out
        Test-Path $count3 | Should -BeFalse
    }

    It 't/1081 change 5: the REAL verify.mjs, run by the driver in a child with NO sh on PATH, reaches a PASS verdict (baseline and post-session) and the packet is committed' -Skip:(-not $hasNode) {
        $s = New-Scratch
        # A PowerShell packet, so the real measure and the real lint (Test-PowerShellSyntax.ps1, committed into the scratch repo) run.
        New-Item -ItemType Directory -Path (Join-Path $s.Repo 'scripts/x'), (Join-Path $s.Repo 'operations/devops') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $s.Repo 'scripts/x/Get-Small.ps1') -Value ('function Get-Small {', '    param([int]$X)', '    return $X', '}')
        Copy-Item -LiteralPath (Join-Path $script:Src 'operations/devops/Test-PowerShellSyntax.ps1') -Destination (Join-Path $s.Repo 'operations/devops/Test-PowerShellSyntax.ps1')
        Set-Content -LiteralPath (Join-Path $s.Repo 't.mjs') -Value "console.log('Tests Passed: 1, Failed: 0, Skipped: 0');"
        $null = Invoke-TestGit $s.Repo @('add', '-A')
        $null = Invoke-TestGit $s.Repo @('commit', '-q', '-m', 'ps fixture')
        $pk = Get-Content $s.Packet -Raw | ConvertFrom-Json
        $pk.file = 'scripts/x/Get-Small.ps1'; $pk.function = 'Get-Small'; $pk.startLine = 1; $pk.endLine = 4; $pk.cc = 2; $pk.targetCc = 10; $pk.testCommand = 'node t.mjs'
        $pk | Add-Member -NotePropertyName fileBaseline -NotePropertyValue @([pscustomobject]@{ function = 'Get-Small'; startLine = 1; cc = 1 }) -Force
        $pk | ConvertTo-Json -Depth 5 | Set-Content $s.Packet
        $r = Invoke-Drive $s "Add-Content scripts/x/Get-Small.ps1 '# touched'" -RealVerify -NoSh
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        $r.Results[0].verify | Should -Match '^PASS cc=\d+/10 tests=ok lint=ok'
        $r.Out | Should -Not -Match 'ENOENT'
    }

    It 't/1081 change 6: the commit is made on a per-packet branch so a hook that refuses a DETACHED HEAD lets it through; the temp branch is gone afterwards and the worktree is detached at the new commit' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $hook = Join-Path $s.Repo '.git/hooks/pre-commit'
        # The repo's t/2009-style guard: a commit with no branch (detached HEAD) is refused.
        Set-Content -LiteralPath $hook -Value "#!/bin/sh`nif ! git symbolic-ref -q HEAD >/dev/null; then echo 'commit on a DETACHED HEAD inside a worktree is refused'; exit 1; fi`nexit 0`n" -NoNewline
        if (-not $IsWindows) { & chmod +x $hook }
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '1' -Because 'exactly one commit reachable from the target branch'
        (Invoke-TestGit $s.Repo @('branch', '--list', 'refactor/*')).Out | Should -BeNullOrEmpty -Because 'the temp branch is deleted'
        (Invoke-TestGit $s.Wt @('symbolic-ref', '-q', 'HEAD')).Code | Should -Not -Be 0 -Because 'the worktree is detached again'
        (Invoke-TestGit $s.Wt @('rev-parse', 'HEAD')).Out | Should -Be (Invoke-TestGit $s.Repo @('rev-parse', 'feat/t1031')).Out -Because 'detached at the new commit'
    }

    It 't/1081 change 6: a leftover refactor/<id> branch is refused (never overwritten), before the model runs' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $null = Invoke-TestGit $s.Repo @('branch', 'refactor/9b18718e5d4b', 'main')
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match 'refactor/9b18718e5d4b from an earlier run still exists'
        Test-Path $ran | Should -BeFalse
        (Invoke-TestGit $s.Repo @('rev-parse', 'refactor/9b18718e5d4b')).Out | Should -Be (Invoke-TestGit $s.Repo @('rev-parse', 'main')).Out -Because 'untouched'
    }

    It 't/1081 change 6: a hook that refuses the commit is an ERROR; the temp branch and worktree are kept and the target branch does not move' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $hook = Join-Path $s.Repo '.git/hooks/pre-commit'
        Set-Content -LiteralPath $hook -Value "#!/bin/sh`necho 'hook says no'; exit 1`n" -NoNewline
        if (-not $IsWindows) { & chmod +x $hook }
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Match 'commit failed: .*temp branch refactor/9b18718e5d4b kept; feat/t1031 not moved'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        (Invoke-TestGit $s.Repo @('branch', '--list', 'refactor/*')).Out | Should -Match 'refactor/9b18718e5d4b'
        (Invoke-TestGit $s.Wt @('symbolic-ref', '--short', 'HEAD')).Out | Should -Be 'refactor/9b18718e5d4b'
    }

    It 't/1081 baseline: tests that fail on the UNTOUCHED worktree are an ERROR, the model is never called, nothing is committed; lint likewise; a passing baseline lets the session run' -Skip:(-not $hasNode) {
        $ran = { param($S) ($S.Repo -replace '\\', '/') + '/model.ran' }
        # Baseline tests fail on unchanged code -> ERROR, no session.
        $s = New-Scratch -Original '// BASETESTS'
        $r = Invoke-Drive $s "Set-Content '$(& $ran $s)' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Be 'environment broken: FAIL baseline tests=3 failed lint=ok'
        Test-Path (& $ran $s) | Should -BeFalse -Because 'the model session never started'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        Get-Content (Join-Path $s.Repo '.refactor-queue/logs/9b18718e5d4b.baseline.log') -Raw | Should -Match '3 suites cannot load' -Because 'the detail is saved'
        # Lint-only failure -> ERROR too.
        $s2 = New-Scratch -Original '// BASELINT'
        $r2 = Invoke-Drive $s2 "Set-Content '$(& $ran $s2)' 'yes'"
        $r2.Results[0].result | Should -Be 'ERROR'
        $r2.Results[0].verify | Should -Be 'environment broken: FAIL baseline tests=ok lint=failed'
        Test-Path (& $ran $s2) | Should -BeFalse
        # A healthy baseline: the session runs and the packet goes through.
        $s3 = New-Scratch
        $r3 = Invoke-Drive $s3 "Set-Content '$(& $ran $s3)' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'"
        $r3.Results[0].result | Should -Be 'PASS' -Because $r3.Out
        Test-Path (& $ran $s3) | Should -BeTrue
    }

    It 't/1081 install: the default installs the WHOLE workspace at the worktree root (no --filter); a partial node_modules still triggers it' -Skip:(-not $hasNode) {
        # The default, read from the script's own param block.
        $ast = [System.Management.Automation.Language.Parser]::ParseFile($script:Drive, [ref]$null, [ref]$null)
        $param = $ast.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'InstallCommand' }
        $param.DefaultValue.Value | Should -Be 'pnpm install --frozen-lockfile'
        $param.DefaultValue.Value | Should -Not -Match '--filter' -Because 'a taxonomy-editor-only install skips lib''s dependencies'
        # Run at the worktree root; the stub records where it ran.
        $s = New-Scratch
        $where = ($s.Repo -replace '\\', '/') + '/install.cwd'
        $cmd = "(Get-Location).Path | Set-Content '$where'; New-Item -ItemType Directory -Force node_modules, taxonomy-editor/node_modules, lib/node_modules | Out-Null"
        $r = Invoke-Drive $s "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ InstallCommand = $cmd } -WithInstall
        $r.Results[0].result | Should -Be 'PASS' -Because $r.Out
        [IO.Path]::GetFullPath((Get-Content $where).Trim()) | Should -Be ([IO.Path]::GetFullPath($s.Wt)) -Because 'the install runs at the worktree root'
        # A worktree with ONLY taxonomy-editor/node_modules (the old check's "installed") is partial: the install runs.
        $s2 = New-Scratch
        $count = ($s2.Repo -replace '\\', '/') + '/install.count'
        $null = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// BROKEN'"   # makes the worktree
        Remove-Item -LiteralPath (Join-Path $s2.Repo '.refactor-queue/results.jsonl') -Force   # t/1125: that FAIL would route this packet's second run to complex
        New-Item -ItemType Directory -Force (Join-Path $s2.Wt 'taxonomy-editor/node_modules') | Out-Null
        $r2 = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ InstallCommand = "Add-Content '$count' 'x'; New-Item -ItemType Directory -Force node_modules, lib/node_modules | Out-Null" } -WithInstall
        $r2.Results[-1].result | Should -Be 'PASS' -Because $r2.Out
        (Get-Content $count).Count | Should -Be 1 -Because 'a partial install is installed again'
    }

    It 'install: a failing or hanging install is retried once, then the result is ERROR (not FAIL), the model never runs, nothing moves' -Skip:(-not $hasNode) {
        $s = New-Scratch
        $count = ($s.Repo -replace '\\', '/') + '/install.count'
        $ran = ($s.Repo -replace '\\', '/') + '/model.ran'
        $r = Invoke-Drive $s "Set-Content '$ran' 'yes'; Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ InstallCommand = "Add-Content '$count' 'x'; exit 1" } -WithInstall
        $r.Code | Should -Be 2 -Because $r.Out
        $r.Results.Count | Should -Be 1
        $r.Results[0].result | Should -Be 'ERROR'
        $r.Results[0].verify | Should -Be 'install failed after 2 attempts: it exited 1'
        $r.Out | Should -Match 'dependency install attempt 1 failed \(it exited 1\); retrying once'
        $r.Out | Should -Match 'the model session was not started and the result is ERROR, not FAIL'
        (Get-Content $count).Count | Should -Be 2 -Because 'one retry'
        Test-Path $ran | Should -BeFalse -Because 'the model session was not started'
        (Invoke-TestGit $s.Repo @('rev-list', '--count', 'main..feat/t1031')).Out | Should -Be '0'
        # An install past its bound is killed (its tree) and counts as a failed attempt.
        $s2 = New-Scratch
        $count2 = ($s2.Repo -replace '\\', '/') + '/install.count'
        $h = Invoke-Drive $s2 "Set-Content taxonomy-editor/src/a.ts '// GOOD'" @{ InstallCommand = "Add-Content '$count2' 'x'; Start-Sleep -Seconds 60"; InstallTimeoutMinutes = 0.04 } -WithInstall
        $h.Results[0].result | Should -Be 'ERROR'
        $h.Results[0].verify | Should -Match 'install failed after 2 attempts: it ran past the 0.04 minute bound and was killed'
        (Get-Content $count2).Count | Should -Be 2
        $h.Results[0].minutes | Should -BeLessThan 0.4
    }

    It 'never pushes, opens PRs, comments or sends chat (source pin)' {
        $src = Get-Content -LiteralPath $script:Drive -Raw
        # Comments and the help text may name these words; no git/gh command may be built from them.
        $code = ($src -split "`n" | Where-Object { $_ -notmatch '^\s*#' }) -join "`n"
        $code | Should -Not -Match "'push'|'pr'|'comment'|gh\s|app_run|--force|'add',\s*'-A'|'-a'\b"
    }
}
