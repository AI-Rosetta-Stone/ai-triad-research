# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2211 (Quality's must-pins on #7305): the LIVE path of deploy/azure/Invoke-WhatIfVerdict.ps1, run end to end against a fake `az`
# on PATH. Pins that (1) an `az deployment group validate` exit code becomes validate.ok and the verdict (1 => STOP, 0 => PASS) with the
# error text recorded, (2) the key comparison hashes NESTED values, (3) a control params file that differs from the candidate's is
# refused by the script itself. The fake az answers what-if with no changes, so the diff is empty and only validate/params decide.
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

    It 'leaves no whatif worktree registered after the live runs above, and retries a locked one with a second --force' {
        $rootFwd = $script:Root.Replace('\', '/').TrimEnd('/')
        $listed = @(git -C $script:Root worktree list --porcelain | Where-Object { $_.Replace('\', '/') -like "worktree $rootFwd/.worktrees/whatif-*" })
        $listed.Count | Should -Be 0
        $text = Get-Content -LiteralPath $script:Script -Raw
        $text | Should -Match ([regex]::Escape("'remove', '--force', '--force', `$wt"))
    }
}
