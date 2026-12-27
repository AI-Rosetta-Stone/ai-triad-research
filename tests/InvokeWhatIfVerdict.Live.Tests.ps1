# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2211 (Quality's must-pins on #7305): the LIVE path of deploy/azure/Invoke-WhatIfVerdict.ps1, run end to end against a fake `az`
# on PATH. Pins that (1) an `az deployment group validate` exit code becomes validate.ok and the verdict (1 => STOP, 0 => PASS) with the
# error text recorded, (2) the key comparison hashes NESTED values, (3) a control params file that differs from the candidate's is
# refused by the script itself. The fake az answers what-if with no changes, so the diff is empty and only validate/params decide.
BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
}

Describe 'Invoke-WhatIfVerdict live path (fake az)' {
    BeforeAll {
        $script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
        $script:Script = Join-Path $script:Root 'deploy' 'azure' 'Invoke-WhatIfVerdict.ps1'
        $script:Head = (git -C $script:Root rev-parse HEAD).Trim()
        $script:T = Join-Path ([IO.Path]::GetTempPath()) "wiv-live-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        $script:Bin = Join-Path $script:T 'bin'
        New-Item -ItemType Directory -Path $script:Bin | Out-Null
        $fake = Join-Path $script:Bin 'fake-az.ps1'
        @'
$a = $args -join ' '
if ($a -like 'containerapp show*') { 'taxonomy-editor--deploy-x-1'; exit 0 }
if ($a -like 'deployment group what-if*') { '{"changes":[]}'; exit 0 }
if ($a -like 'deployment group validate*') {
    if ($env:FAKE_VALIDATE_CODE -ne '0') { [Console]::Error.WriteLine('ERROR: {"code": "InvalidTemplate", "message": "defined multiple times"}') }
    exit ([int]$env:FAKE_VALIDATE_CODE)
}
[Console]::Error.WriteLine("fake az: unexpected arguments: $a"); exit 99
'@ | Set-Content -LiteralPath $fake -Encoding utf8
        $pwsh = (Get-Process -Id $PID).Path
        if ($IsWindows) { "@echo off`r`n`"$pwsh`" -NoProfile -File `"$fake`" %*`r`nexit /b %ERRORLEVEL%`r`n" | Set-Content -LiteralPath (Join-Path $script:Bin 'az.cmd') -Encoding ascii }
        else { "#!/bin/sh`nexec `"$pwsh`" -NoProfile -File `"$fake`" `"`$@`"`n" | Set-Content -LiteralPath (Join-Path $script:Bin 'az') -Encoding ascii; chmod +x (Join-Path $script:Bin 'az') }
        $script:OldPath = $env:PATH
        $env:PATH = $script:Bin + [IO.Path]::PathSeparator + $env:PATH

        function script:PFile([string]$Name, $Params) {
            $o = [ordered]@{}; foreach ($k in $Params.Keys | Sort-Object) { $o[$k] = @{ value = $Params[$k] } }
            $f = Join-Path $script:T $Name
            ([ordered]@{ parameters = $o } | ConvertTo-Json -Depth 20) | Set-Content -LiteralPath $f -Encoding utf8
            return $f
        }
        function script:RunLive([string]$Params, [string]$Ctl, [string]$OutName) {
            $out = Join-Path $script:T $OutName
            $a = @{ Sha = $script:Head; ControlSha = $script:Head; ParamsFile = $Params; Author = 'a'; Ticket = 't/1'; OutPath = $out }
            if ($Ctl) { $a.ControlParamsFile = $Ctl }
            $null = & $script:Script @a
            return (Get-Content -LiteralPath $out -Raw | ConvertFrom-Json -Depth 30)
        }
    }
    AfterAll {
        $env:PATH = $script:OldPath
        Remove-Item Env:\FAKE_VALIDATE_CODE -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $script:T -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'validate exit 0 => validate.ok true and PASS' {
        $env:FAKE_VALIDATE_CODE = '0'
        $p = script:PFile 'p0.json' @{ a = 'x' }
        $v = script:RunLive $p $null 'v0.json'
        $v.validate.ran | Should -BeTrue
        $v.validate.ok | Should -BeTrue
        $v.validate.exitCode | Should -Be 0
        $v.verdict | Should -Be 'PASS'
    }

    It 'validate exit 1 => validate.ok false, STOP, and the error text is recorded' {
        $env:FAKE_VALIDATE_CODE = '1'
        $p = script:PFile 'p1.json' @{ a = 'x' }
        $v = script:RunLive $p $null 'v1.json'
        $v.validate.ok | Should -BeFalse
        $v.validate.exitCode | Should -Be 1
        $v.validate.error | Should -Match 'defined multiple times'
        $v.verdict | Should -Be 'STOP'
    }

    It 'a control file that differs from the candidate in a shared key is REFUSED by the script, before validate' {
        $env:FAKE_VALIDATE_CODE = '0'
        $cand = script:PFile 'cand-d.json' @{ a = 'x'; b = 'y' }
        $ctl = script:PFile 'ctl-d.json' @{ a = 'DIFFERENT'; b = 'y' }
        { script:RunLive $cand $ctl 'vd.json' } | Should -Throw '*must differ from -ParamsFile only by parameters the candidate adds*'
        Test-Path (Join-Path $script:T 'vd.json') | Should -BeFalse
    }

    It 'a control file that only omits a candidate-added key is accepted, and the comparison is recorded' {
        $env:FAKE_VALIDATE_CODE = '0'
        $cand = script:PFile 'cand-o.json' @{ a = 'x'; added = 'z' }
        $ctl = script:PFile 'ctl-o.json' @{ a = 'x' }
        $v = script:RunLive $cand $ctl 'vo.json'
        $v.paramsComparison.omittedFromControl | Should -Be @('added')
        $v.paramsComparison.differingKeys.Count | Should -Be 0
        $v.paramsComparison.sharedKeys | Should -Be 1
        $v.inputs.controlParamsFileSha256 | Should -Match '^[0-9a-f]{64}$'
    }

    It 'the key comparison sees a difference nested several levels deep' {
        $deepA = @{ l1 = @{ l2 = @{ l3 = @{ leaf = 'one' } } } }
        $deepB = @{ l1 = @{ l2 = @{ l3 = @{ leaf = 'two' } } } }
        $cand = script:PFile 'cand-n.json' @{ nested = $deepA }
        $ctl = script:PFile 'ctl-n.json' @{ nested = $deepB }
        $env:AITRIAD_WHATIF_VERDICT_LIB = '1'
        try { . $script:Script -Sha ('a' * 40) -Author x -Ticket t/1 } finally { Remove-Item Env:\AITRIAD_WHATIF_VERDICT_LIB -ErrorAction SilentlyContinue }
        (Compare-WiParamsFiles -ControlFile $ctl -CandidateFile $cand).differingKeys | Should -Be @('nested')
    }

    # --- t/2211 (Quality's must-pin on #7364): drive the cleanup `finally` with a fake git on PATH ----------------------------
    # The fake git forwards everything to the real git except `worktree remove`, which it logs and answers from FAKE_GIT_CODES
    # (a comma list, one code per call, in call order; 0 means "really remove it with the real git"). Each live run removes two
    # worktrees (ctl, then new), so a list covers both.
    Context 'cleanup of the whatif worktrees (fake git)' {
        BeforeAll {
            $script:RealGit = (Get-Command git -CommandType Application | Select-Object -First 1).Source
            $script:GitBin = Join-Path $script:T 'gitbin'
            New-Item -ItemType Directory -Path $script:GitBin | Out-Null
            $fakeGit = Join-Path $script:GitBin 'fake-git.ps1'
            @'
$isRemove = ($args -contains 'worktree') -and ($args -contains 'remove')
if ($isRemove) {
    $n = 0
    if (Test-Path -LiteralPath $env:FAKE_GIT_COUNT) { $n = [int](Get-Content -LiteralPath $env:FAKE_GIT_COUNT -Raw) }
    Set-Content -LiteralPath $env:FAKE_GIT_COUNT -Value ($n + 1)
    Add-Content -LiteralPath $env:FAKE_GIT_LOG -Value (($args | Where-Object { $_ -ne '-C' -and $_ -notmatch '^[A-Za-z]:|^/' }) -join ' ')
    $codes = @($env:FAKE_GIT_CODES -split ',')
    $code = if ($n -lt $codes.Count) { [int]$codes[$n] } else { 0 }
    if ($code -ne 0) { [Console]::Error.WriteLine('fatal: cannot remove a locked working tree'); exit $code }
}
& $env:FAKE_GIT_REAL @args
exit $LASTEXITCODE
'@ | Set-Content -LiteralPath $fakeGit -Encoding utf8
            $pwshExe = (Get-Process -Id $PID).Path
            if ($IsWindows) { "@echo off`r`n`"$pwshExe`" -NoProfile -File `"$fakeGit`" %*`r`nexit /b %ERRORLEVEL%`r`n" | Set-Content -LiteralPath (Join-Path $script:GitBin 'git.cmd') -Encoding ascii }
            else { "#!/bin/sh`nexec `"$pwshExe`" -NoProfile -File `"$fakeGit`" `"`$@`"`n" | Set-Content -LiteralPath (Join-Path $script:GitBin 'git') -Encoding ascii; chmod +x (Join-Path $script:GitBin 'git') }

            function script:RunWithFakeGit([string]$Codes, [string]$Tag) {
                $env:FAKE_VALIDATE_CODE = '0'
                $env:FAKE_GIT_REAL = $script:RealGit
                $env:FAKE_GIT_CODES = $Codes
                $env:FAKE_GIT_LOG = Join-Path $script:T "gitlog-$Tag.txt"
                $env:FAKE_GIT_COUNT = Join-Path $script:T "gitcount-$Tag.txt"
                Remove-Item -LiteralPath $env:FAKE_GIT_LOG, $env:FAKE_GIT_COUNT -Force -ErrorAction SilentlyContinue
                $p = script:PFile "pg-$Tag.json" @{ a = 'x' }
                $a = @{ Sha = $script:Head; ControlSha = $script:Head; ParamsFile = $p; Author = 'a'; Ticket = 't/1'; OutPath = (Join-Path $script:T "vg-$Tag.json") }
                $saved = $env:PATH
                $env:PATH = $script:GitBin + [IO.Path]::PathSeparator + $env:PATH
                try { $out = & $script:Script @a 3>&1 } finally { $env:PATH = $saved }
                $warns = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object { $_.Message })
                $log = if (Test-Path -LiteralPath $env:FAKE_GIT_LOG) { @(Get-Content -LiteralPath $env:FAKE_GIT_LOG) } else { @() }
                return [pscustomobject]@{ Warnings = $warns; Log = $log }
            }
            function script:RegisteredWhatif {
                $rootFwd = $script:Root.Replace('\', '/').TrimEnd('/')
                @(git -C $script:Root worktree list --porcelain | Where-Object { $_.Replace('\', '/') -like "worktree $rootFwd/.worktrees/whatif-*" })
            }
        }
        AfterAll {
            Remove-Item Env:\FAKE_GIT_REAL, Env:\FAKE_GIT_CODES, Env:\FAKE_GIT_LOG, Env:\FAKE_GIT_COUNT -ErrorAction SilentlyContinue
            foreach ($l in (script:RegisteredWhatif)) { $null = git -C $script:Root worktree remove --force --force ($l -replace '^worktree ', '') 2>&1 }
        }

        It 'success: one `remove --force` per worktree (two calls), no retry, no warning, nothing registered' {
            $r = script:RunWithFakeGit '0,0' 'ok'
            $r.Log.Count | Should -Be 2
            foreach ($l in $r.Log) { $l | Should -Match '^worktree remove --force\b'; $l | Should -Not -Match '--force --force' }
            $r.Warnings.Count | Should -Be 0
            (script:RegisteredWhatif).Count | Should -Be 0
        }

        It 'locked first removal: retried once with a second --force, one WARN naming the exit code, nothing registered' {
            $r = script:RunWithFakeGit '1,0,0' 'locked'
            $r.Log.Count | Should -Be 3
            $r.Log[0] | Should -Match '^worktree remove --force\b'
            $r.Log[0] | Should -Not -Match '--force --force'
            $r.Log[1] | Should -Match '^worktree remove --force --force\b'
            $r.Warnings.Count | Should -Be 1
            $r.Warnings[0] | Should -Match 'exited 1'
            $r.Warnings[0] | Should -Match 'second --force'
            (script:RegisteredWhatif).Count | Should -Be 0
        }

        It 'both removals fail: the still-registered WARN names the manual command' {
            $r = script:RunWithFakeGit '1,1,0' 'stuck'
            $r.Log.Count | Should -Be 3
            $r.Log[1] | Should -Match '^worktree remove --force --force\b'
            $r.Warnings.Count | Should -Be 2
            $r.Warnings[0] | Should -Match 'exited 1'
            $r.Warnings[1] | Should -Match 'still registered'
            $r.Warnings[1] | Should -Match 'git worktree remove --force --force'
            (script:RegisteredWhatif).Count | Should -Be 1
        }
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
