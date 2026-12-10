# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/1753 (Lead p/233#894): the scheduled wrappers' stages before the work are bounded: a stalled git call is killed with its child processes, the run stops with an ERROR (and the
# wrapper's failure ping), a timed-out fetch is not retried, every bounded call logs a 'stage' line, and the budgets fit the task's 20 min limit.
# The functions are cut out of each script by the PowerShell parser, so what is tested is the text that ships.
# Run: Invoke-Pester tests/ScheduledWrapperStages.Tests.ps1

BeforeDiscovery {
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
}

BeforeAll {
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
    $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
    $script:Fns = 'Get-ValidSeconds', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Assert-NotTimedOut', 'Invoke-GitFetchRetry', 'Invoke-WorktreeCheckout'
    function script:Get-Functions {
        param([string]$Name)
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir "$Name.ps1"), [ref]$t, [ref]$e)
        $h = @{}
        foreach ($fn in $script:Fns) {
            $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn }, $true)
            if (-not $f) { throw "$Name.ps1 has no $fn" }
            $h[$fn] = $f.Extent.Text
        }
        $h
    }
    function script:Log([string]$m) { $script:Logged.Add($m) }
    function script:Reset-Stage { $script:Logged = [System.Collections.Generic.List[string]]::new(); $script:GitStageTimeoutSeconds = 120; $script:PreNodeBudgetSeconds = 180; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew() }
    # A unique sleep length per test, so the leftover-process check cannot match anything else.
    function script:Test-Orphan([string]$Needle) {
        if ($IsWindows) { return [bool](Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -match [regex]::Escape($Needle) -and $_.CommandLine -notmatch 'Get-CimInstance' }) }
        $o = & pgrep -f ('sleep ' + $Needle) 2>$null
        return [bool]$o
    }
    function script:Wait-NoOrphan([string]$Needle) { for ($i = 0; $i -lt 10; $i++) { if (-not (Test-Orphan $Needle)) { return $true }; Start-Sleep -Milliseconds 500 }; return $false }
    $script:Timed = { param($d, $a) [pscustomobject]@{ Out = @('slow'); Code = 124; TimedOut = $true } }
}

Describe 'the stage limits (the functions as shipped in <_>.ps1)' -ForEach $script:Names {
    BeforeAll {
        $script:Cur = $_
        $f = Get-Functions $_
        foreach ($fn in $script:Fns) { . ([scriptblock]::Create($f[$fn])) }
    }
    # a neutral working directory: the real-process tests must not depend on the checkout they run from (a WSL view of a Windows worktree is not a usable repo)
    BeforeEach { Reset-Stage; Push-Location ([IO.Path]::GetTempPath()) }
    AfterEach { Pop-Location }

    It 'Get-ValidSeconds accepts a whole number in range (an int or digits) and refuses everything else with Goal / Problem / Location / Next Steps, never a default' {
        Get-ValidSeconds 'x' 120 5 300 | Should -Be 120
        Get-ValidSeconds 'x' '120' 5 300 | Should -Be 120
        Get-ValidSeconds 'x' 5 5 300 | Should -Be 5
        Get-ValidSeconds 'x' 300 5 300 | Should -Be 300
        foreach ($bad in 0, -1, 4, 301, 1.5, 60.5, 'x', '', ' 60', '60 ', '1e3', '0x10', '-5', '+5', $null, $true, '1234567', 'unlimited') {
            { Get-ValidSeconds 'git stage timeout' $bad 5 300 } | Should -Throw '*Goal:*Problem:*not replaced by a default*Location:*Next Steps:*' -Because ("value " + [string]$bad)
        }
    }

    It 'the shipped limits are 120 s per git call and a 180 s pre-node budget, inside their ranges' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        $text | Should -Match '\$script:GitStageTimeoutSeconds = 120\r?\n'
        $text | Should -Match '\$script:PreNodeBudgetSeconds = 180\r?\n'
        $text | Should -Match "Get-ValidSeconds 'git stage timeout' \`$script:GitStageTimeoutSeconds 5 300"
        $text | Should -Match "Get-ValidSeconds 'pre-node budget' \`$script:PreNodeBudgetSeconds 30 600"
    }

    It 'Invoke-BoundedProcess on a REAL process that finishes: its output, its exit code, no timeout, and a stage line with elapsed seconds' {
        $r = Invoke-BoundedProcess -File 'git' -ArgumentList @('--version') -TimeoutSeconds 30 -Stage 'git version'
        $r.TimedOut | Should -BeFalse
        $r.Code | Should -Be 0
        ($r.Out -join ' ') | Should -Match 'git version'
        ($script:Logged -join "`n") | Should -Match '^stage git version: exit 0 in \d+\.\d s$'
        $bad = Invoke-BoundedProcess -File 'git' -ArgumentList @('-C', (Join-Path ([IO.Path]::GetTempPath()) ('no-such-' + [guid]::NewGuid().ToString('N'))), 'status') -TimeoutSeconds 30 -Stage 'git status'
        $bad.TimedOut | Should -BeFalse
        $bad.Code | Should -Not -Be 0
        ($script:Logged -join "`n") | Should -Match 'stage git status: exit \d+ in'
    }

    It 'Invoke-BoundedProcess starts the child in PowerShell''s CURRENT location (as the old `& git` did), not in the process directory' {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t1753-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $d | Out-Null
        try {
            & git -C $d init -q 2>&1 | Out-Null
            Push-Location $d
            try { $r = Invoke-BoundedProcess -File 'git' -ArgumentList @('rev-parse', '--git-dir') -TimeoutSeconds 30 -Stage 'git rev-parse' } finally { Pop-Location }
            $r.Code | Should -Be 0
            ($r.Out -join '') | Should -Be '.git'
        } finally { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'Invoke-BoundedProcess on a REAL stalled process: killed at the limit WITH its child processes, partial output kept, code 124, TimedOut, and the log says so' {
        $needle = '41.31'
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $r = Invoke-BoundedProcess -File 'git' -ArgumentList @('-c', "alias.hang=!echo partial; sleep $needle #", 'hang') -TimeoutSeconds 2 -Stage 'git hang'
        $sw.Elapsed.TotalSeconds | Should -BeLessThan 20
        $r.TimedOut | Should -BeTrue
        $r.Code | Should -Be 124
        ($r.Out -join ' ') | Should -Match 'partial'
        ($script:Logged -join "`n") | Should -Match 'stage git hang: TIMED OUT after 2 s \(killed with its child processes\) in \d+\.\d s'
        Wait-NoOrphan $needle | Should -BeTrue -Because 'the sleep child must not outlive the kill'
    }

    It 'Invoke-GitBounded: the limit is the smaller of the stage timeout and what is left of the pre-node budget' {
        $script:PreNodeBudgetSeconds = 3
        $r = Invoke-GitBounded -Dir '.' -GitArgs @('-c', 'alias.hang=!sleep 41.32 #', 'hang') -Stage 'git hang'
        $r.TimedOut | Should -BeTrue
        ($script:Logged -join "`n") | Should -Match 'TIMED OUT after [23] s'
        $script:GitStageTimeoutSeconds = 2; $script:PreNodeBudgetSeconds = 600; $script:Logged.Clear()
        $r2 = Invoke-GitBounded -Dir '.' -GitArgs @('-c', 'alias.hang=!sleep 41.33 #', 'hang') -Stage 'git hang'
        $r2.TimedOut | Should -BeTrue
        ($script:Logged -join "`n") | Should -Match 'TIMED OUT after 2 s'
        Wait-NoOrphan '41.32' | Should -BeTrue
        Wait-NoOrphan '41.33' | Should -BeTrue
    }

    It 'Invoke-GitBounded with the pre-node budget spent starts NOTHING: code 124, TimedOut, and a NOT STARTED line' {
        $script:PreNodeBudgetSeconds = 0
        $r = Invoke-GitBounded -Dir '.' -GitArgs @('--version') -Stage 'git version'
        $r.TimedOut | Should -BeTrue
        $r.Code | Should -Be 124
        ($script:Logged -join "`n") | Should -Match 'stage git version: NOT STARTED, the 0 s pre-node budget is spent'
        ($script:Logged -join "`n") | Should -Not -Match 'exit 0'
    }

    It 'Assert-NotTimedOut throws for a timed-out result (naming what and the exit code) and passes anything else, including a mock result with no TimedOut at all' {
        { Assert-NotTimedOut ([pscustomobject]@{ Out = @('a', 'b', 'c'); Code = 124; TimedOut = $true }) 'git fetch' } | Should -Throw '*ERROR: git fetch timed out*exit 124*b | c*'
        { Assert-NotTimedOut ([pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false }) 'git fetch' } | Should -Not -Throw
        { Assert-NotTimedOut ([pscustomobject]@{ Out = @('x'); Code = 1 }) 'git fetch' } | Should -Not -Throw
        { Assert-NotTimedOut $null 'git fetch' } | Should -Not -Throw
    }

    It 'a TIMED-OUT fetch stops the run at once: one attempt, no retry, no sleep (retries are for the quick lock and DNS failures)' {
        $script:Calls = 0; $script:Slept = 0
        { Invoke-GitFetchRetry -Dir 'x' -Runner { param($d) $script:Calls++; [pscustomobject]@{ Out = @('cannot lock ref'); Code = 124; TimedOut = $true } } -Sleep { param($s) $script:Slept++ } } | Should -Throw '*ERROR: git fetch timed out*'
        $script:Calls | Should -Be 1
        $script:Slept | Should -Be 0
    }

    It 'a quick retryable failure is STILL retried (the t/1657 behaviour is kept)' {
        $script:Calls = 0
        $r = Invoke-GitFetchRetry -Dir 'x' -Runner { param($d) $script:Calls++; if ($script:Calls -lt 3) { [pscustomobject]@{ Out = @("error: cannot lock ref 'refs/remotes/origin/main'"); Code = 1 } } else { [pscustomobject]@{ Out = @(); Code = 0 } } } -Sleep { param($s) }
        $r.Code | Should -Be 0
        $script:Calls | Should -Be 3
    }

    It 'a timed-out git call anywhere in the checkout stops the run: the first checkout, the status read, the diff, the forced checkout' {
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $script:Timed } | Should -Throw '*timed out*'
        $script:N = 0
        $second = { param($d, $a) $script:N++; $line = $a -join ' '
            if ($line -match '^checkout -q') { return [pscustomobject]@{ Out = @("error: Your local changes to the following files would be overwritten by checkout:`ttests/x.ps1", 'Please commit your changes or stash them before you switch branches.'); Code = 1 } }
            if ($line -match '^status') { return [pscustomobject]@{ Out = @('slow'); Code = 124; TimedOut = $true } }
            [pscustomobject]@{ Out = @(); Code = 0 } }
        { Invoke-WorktreeCheckout -Dir 'x' -Runner $second } | Should -Throw '*git status --porcelain*timed out*'
        $script:N | Should -Be 2 -Because 'it stopped at the status call, before the diff and the forced checkout'
    }

    It 'a call site logs the pre-node total once the checkout is done' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        $text | Should -Match "Invoke-WorktreeCheckout \`$wt\r?\n\s+Log \('stage pre-node: done \{0:N1\} s after the wrapper started' -f \`$script:PreNodeClock\.Elapsed\.TotalSeconds\)"
    }
}

Describe 'the six copies' {
    It 'carry byte-identical stage functions, so a fix to one is a fix to all' {
        $hashes = foreach ($fn in 'Get-ValidSeconds', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Assert-NotTimedOut') {
            $set = $script:Names | ForEach-Object { $t = (Get-Functions $_)[$fn]; [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes(($t -replace "`r`n", "`n")))) } | Sort-Object -Unique
            @($set).Count | Should -Be 1 -Because "$fn differs between copies"
        }
    }
}

Describe 'the doctor wrapper: node runs under a HARD cap, and the budgets fit the task limit' {
    BeforeAll {
        $script:DocText = Get-Content -Raw (Join-Path $script:Dir 'pr-doctor.ps1')
        $script:Const = @{}
        foreach ($k in 'GitStageTimeoutSeconds', 'PreNodeBudgetSeconds', 'TaskLimitSeconds', 'NodeHardLimitSeconds') {
            $m = [regex]::Match($script:DocText, '\$script:' + $k + ' = (\d+)')
            if (-not $m.Success) { throw "pr-doctor.ps1 does not set $k" }
            $script:Const[$k] = [int]$m.Groups[1].Value
        }
        $js = Get-Content -Raw (Join-Path $PSScriptRoot '../operations/devops/pr-doctor-limits.mjs')
        $script:SweepBudgetSeconds = 60 * [int][regex]::Match($js, 'export const RUN_BUDGET_MIN = (\d+);').Groups[1].Value
    }

    It 'pre-node budget + node hard cap + a margin of at least 60 s fit inside the 1200 s task limit' {
        $script:Const.TaskLimitSeconds | Should -Be 1200
        $total = $script:Const.PreNodeBudgetSeconds + $script:Const.NodeHardLimitSeconds
        $total | Should -BeLessOrEqual ($script:Const.TaskLimitSeconds - 60) -Because "pre-node $($script:Const.PreNodeBudgetSeconds) s + node $($script:Const.NodeHardLimitSeconds) s + 60 s margin must be <= 1200 s"
    }

    It 'the node hard cap is above the sweep''s own run budget (the budget is the normal end, the cap the backstop), and a single git stage fits in the pre-node budget' {
        $script:Const.NodeHardLimitSeconds | Should -BeGreaterThan $script:SweepBudgetSeconds
        $script:Const.GitStageTimeoutSeconds | Should -BeLessOrEqual $script:Const.PreNodeBudgetSeconds
        $script:SweepBudgetSeconds | Should -Be 900
    }

    It 'node is started through Invoke-BoundedProcess with the hard cap, never as a bare `& node`, and a kill is an ERROR line' {
        $script:DocText | Should -Not -Match '& node @a'
        $script:DocText | Should -Match "Invoke-BoundedProcess -File 'node' -ArgumentList \`$a -TimeoutSeconds \`$script:NodeHardLimitSeconds -Stage 'node'"
        $script:DocText | Should -Match "if \(\`$r\.TimedOut\) \{ Log \('ERROR: node ran past its hard limit of \{0\} s and was killed with its child processes"
        $script:DocText | Should -Match "Get-ValidSeconds 'node hard limit' \`$script:NodeHardLimitSeconds 60 1100"
    }

    It 'a REAL node that stalls is killed at the cap with its output so far kept; a node that exits keeps its code' {
        Reset-Stage
        $f = Get-Functions 'pr-doctor'
        foreach ($fn in $script:Fns) { . ([scriptblock]::Create($f[$fn])) }
        $r = Invoke-BoundedProcess -File 'node' -ArgumentList @('-e', "console.log('before'); setTimeout(() => {}, 120000)") -TimeoutSeconds 3 -Stage 'node'
        $r.TimedOut | Should -BeTrue
        $r.Code | Should -Be 124
        ($r.Out -join ' ') | Should -Match 'before'
        $ok = Invoke-BoundedProcess -File 'node' -ArgumentList @('-e', "console.log('done'); process.exit(4)") -TimeoutSeconds 30 -Stage 'node'
        $ok.TimedOut | Should -BeFalse
        $ok.Code | Should -Be 4
        ($ok.Out -join ' ') | Should -Match 'done'
    }
}
