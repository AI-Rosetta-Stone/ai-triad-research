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
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    . (Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled' 'ContainedProcess.ps1')   # t/3124: the shipped Invoke-BoundedProcess calls it
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Names = 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor'
    $script:Dir = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled')).Path
    $script:Fns = 'Get-ValidSeconds', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Assert-NotTimedOut', 'Get-StallSnapshot', 'Resolve-ProgramPath', 'Assert-WorktreeIsOwnTopLevel', 'Invoke-GitFetchRetry', 'Invoke-WorktreeCheckout', 'Invoke-GitFetchTraced'
    function script:Get-Functions {
        param([string]$Name)
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir "$Name.ps1"), [ref]$t, [ref]$e)
        $shared = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir 'WrapperStages.ps1'), [ref]$t, [ref]$e)
        $h = @{}
        foreach ($fn in $script:Fns) {
            $f = $shared.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn }, $true)
            if (-not $f) { $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn }, $true) }
            if (-not $f) { throw "$Name.ps1 has no $fn" }
            $h[$fn] = $f.Extent.Text
        }
        $h
    }
    function script:Log([string]$m) { $script:Logged.Add($m) }
    function script:Reset-Stage { $script:Logged = [System.Collections.Generic.List[string]]::new(); $script:GitStageTimeoutSeconds = 120; $script:PreNodeBudgetSeconds = 180; $script:PreNodeClock = [Diagnostics.Stopwatch]::StartNew(); $script:StageTimes = [System.Collections.Generic.List[string]]::new() }
    # A unique sleep length per test, so the leftover-process check cannot match anything else.
    function script:Test-Orphan([string]$Needle) {
        if ($IsWindows) { return [bool](Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine -match [regex]::Escape($Needle) -and $_.CommandLine -notmatch 'Get-CimInstance' }) }
        $o = & pgrep -f ('sleep ' + $Needle) 2>$null
        return [bool]$o
    }
    function script:Wait-NoOrphan([string]$Needle) { for ($i = 0; $i -lt 40; $i++) { if (-not (Test-Orphan $Needle)) { return $true }; Start-Sleep -Milliseconds 500 }; return $false }
    $script:Timed = { param($d, $a) [pscustomobject]@{ Out = @('slow'); Code = 124; TimedOut = $true } }
}

AfterAll { Exit-IsolatedLocalAppData }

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
        $expectedPreNode = if ($script:Cur -eq 'pr-doctor') { 210 } else { 180 }   # t/2876: the doctor's temporary stopgap; the other five keep 180
        $text | Should -Match ('\$script:PreNodeBudgetSeconds = ' + $expectedPreNode + '\r?\n')
        $text | Should -Match "Get-ValidSeconds 'git stage timeout' \`$script:GitStageTimeoutSeconds 5 300"
        $text | Should -Match "Get-ValidSeconds 'pre-node budget' \`$script:PreNodeBudgetSeconds 30 600"
    }

    It 'Invoke-BoundedProcess on a REAL process that finishes: its output, its exit code, no timeout, and a stage line with elapsed seconds' {
        $r = Invoke-BoundedProcess -File 'git' -ArgumentList @('--version') -TimeoutSeconds 30 -Stage 'git version'
        $r.TimedOut | Should -BeFalse
        $r.Code | Should -Be 0
        ($r.Out -join ' ') | Should -Match 'git version'
        (@($script:Logged | Where-Object { $_ -notmatch '^quiet ' }) -join "`n") | Should -Match '^stage git version: exit 0 in \d+\.\d s$'
        if ($IsWindows) { ($script:Logged -join "`n") | Should -Match '(?m)^quiet git version: longest quiet [\d.]+ s, final quiet' }   # t/3124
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

    # t/2120: a WRITING stage is never started with less than 60 s of the pre-node budget left (a killed writer leaves AUTO_MERGE.lock / packed-refs.lock); reads keep their limits
    It 'Invoke-GitBounded t/2120: a writing stage with 59 s left is NOT started (WARN naming the stage and the seconds, NotStarted), with 60 s left it starts; the fixed list of writing verbs' {
        Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @('ran'); Code = 0; TimedOut = $false } }
        $script:PreNodeBudgetSeconds = 60
        $r = Invoke-GitBounded -Dir '.' -GitArgs @('checkout', '-q', '--detach', 'origin/main') -Stage 'git checkout'
        $r.NotStarted | Should -BeTrue
        $r.TimedOut | Should -BeTrue
        $r.Code | Should -Be 124
        ($script:Logged -join "`n") | Should -Match 'WARN: stage git checkout: NOT STARTED, a writing git stage needs at least 60 s .* and 59 s are left'
        ($script:StageTimes -join ';') | Should -Match 'git checkout not started \(59 s left\)'
        Should -Invoke Invoke-BoundedProcess -Times 0 -Exactly
        { Assert-NotTimedOut $r 'git checkout' } | Should -Throw '*git checkout was not started: only 59 s of the 60 s pre-node budget were left and a writing stage needs 60 s*'
        Reset-Stage; $script:PreNodeBudgetSeconds = 61   # exactly 60 s left (the clock has run < 1 s): the boundary starts
        $ok = Invoke-GitBounded -Dir '.' -GitArgs @('checkout', '-q', '--detach', 'origin/main') -Stage 'git checkout'
        $ok.NotStarted | Should -BeFalse
        Should -Invoke Invoke-BoundedProcess -Times 1 -Exactly
        foreach ($verb in 'checkout', 'restore', 'reset', 'switch', 'merge', 'clean', 'stash', 'rebase', 'pull') {
            Reset-Stage; $script:PreNodeBudgetSeconds = 60
            (Invoke-GitBounded -Dir '.' -GitArgs @('-c', 'core.quotepath=false', $verb, '-q') -Stage "git $verb").NotStarted | Should -BeTrue -Because $verb
        }
        Reset-Stage; $script:PreNodeBudgetSeconds = 60
        (Invoke-GitBounded -Dir '.' -GitArgs @('worktree', 'add', '-q', '--detach', 'x', 'origin/main') -Stage 'worktree add').NotStarted | Should -BeTrue
        (Invoke-GitBounded -Dir '.' -GitArgs @('-C', 'x', 'checkout', 'main') -Stage 'git checkout').NotStarted | Should -BeTrue -Because 'the value of -C is not the verb'
    }

    # t/2120 (Quality p/119#354): the pins that were missing
    It 'Invoke-GitBounded t/2120: every worktree sub-command that writes (add, remove, prune, move, repair) is held at 59 s left; worktree list is not' {
        Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @('ran'); Code = 0; TimedOut = $false } }
        foreach ($sub in 'add', 'remove', 'prune', 'move', 'repair') {
            Reset-Stage; $script:PreNodeBudgetSeconds = 60
            (Invoke-GitBounded -Dir '.' -GitArgs @('worktree', $sub, 'x') -Stage "worktree $sub").NotStarted | Should -BeTrue -Because "worktree $sub"
        }
        Should -Invoke Invoke-BoundedProcess -Times 0 -Exactly
        Reset-Stage; $script:PreNodeBudgetSeconds = 60
        (Invoke-GitBounded -Dir '.' -GitArgs @('worktree', 'list') -Stage 'worktree list').NotStarted | Should -BeFalse
    }

    It 'Invoke-GitBounded t/2120: a flag before the verb that is not -c/-C (--no-pager) is skipped, so checkout is still read as the verb' {
        Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @('ran'); Code = 0; TimedOut = $false } }
        $script:PreNodeBudgetSeconds = 60
        (Invoke-GitBounded -Dir '.' -GitArgs @('--no-pager', 'checkout', '-q') -Stage 'git checkout').NotStarted | Should -BeTrue
        Reset-Stage; $script:PreNodeBudgetSeconds = 60
        (Invoke-GitBounded -Dir '.' -GitArgs @('--no-pager', 'status') -Stage 'git status').NotStarted | Should -BeFalse
    }

    It 'Invoke-GitBounded t/2120: with the pre-node budget at 0 a WRITING stage reports the spent-budget text, not the 60 s one' {
        Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @('ran'); Code = 0; TimedOut = $false } }
        $script:PreNodeBudgetSeconds = 0
        $r = Invoke-GitBounded -Dir '.' -GitArgs @('checkout', '-q', '--detach', 'origin/main') -Stage 'git checkout'
        $r.NotStarted | Should -BeTrue
        $log = $script:Logged -join "`n"
        $log | Should -Match 'stage git checkout: NOT STARTED, the 0 s pre-node budget is spent'
        $log | Should -Not -Match 'writing git stage'
        $r.PSObject.Properties.Name | Should -Not -Contain 'Why'
        { Assert-NotTimedOut $r 'git checkout' } | Should -Throw '*the 0 s pre-node budget was already used up by the earlier stages*'
        Should -Invoke Invoke-BoundedProcess -Times 0 -Exactly
    }

    It 'Invoke-GitBounded t/2120: reads keep their limits: a fetch, a status, a worktree list and a rev-parse with 9 s left still start' {
        Mock Invoke-BoundedProcess { [pscustomobject]@{ Out = @('ran'); Code = 0; TimedOut = $false } }
        $script:PreNodeBudgetSeconds = 10
        foreach ($g in @('fetch', '-q', 'origin'), @('-c', 'core.quotepath=false', 'status', '--porcelain'), @('worktree', 'list'), @('rev-parse', '--show-toplevel')) {
            (Invoke-GitBounded -Dir '.' -GitArgs $g -Stage ('git ' + $g[0])).NotStarted | Should -BeFalse -Because ($g -join ' ')
        }
        Should -Invoke Invoke-BoundedProcess -Times 4 -Exactly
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

    It 'Assert-WorktreeIsOwnTopLevel (the t/1396 guard) accepts a worktree that is its own top level and refuses everything else: another top level, nothing, an error' {
        $d = Join-Path ([IO.Path]::GetTempPath()) 'a-worktree'
        { Assert-WorktreeIsOwnTopLevel -Dir $d -Runner { param($x, $a) [pscustomobject]@{ Out = @(($d -replace '\\', '/')); Code = 0 } } } | Should -Not -Throw
        { Assert-WorktreeIsOwnTopLevel -Dir $d -Runner { param($x, $a) [pscustomobject]@{ Out = @((Join-Path ([IO.Path]::GetTempPath()) 'the-repo-above')); Code = 0 } } } | Should -Throw '*is not a worktree (git says its top level is*the-repo-above*refusing to run git there*'
        { Assert-WorktreeIsOwnTopLevel -Dir $d -Runner { param($x, $a) [pscustomobject]@{ Out = @(); Code = 0 } } } | Should -Throw '*is not a worktree*'
        { Assert-WorktreeIsOwnTopLevel -Dir $d -Runner { param($x, $a) [pscustomobject]@{ Out = @($d); Code = 128 } } } | Should -Throw '*is not a worktree*'
    }

    It 'the guard asks git for rev-parse --show-toplevel and reads only the FIRST output line (stdout comes first; a trailing stderr warning is not part of the path)' {
        $script:Seen = $null
        $d = Join-Path ([IO.Path]::GetTempPath()) 'a-worktree'
        { Assert-WorktreeIsOwnTopLevel -Dir $d -Runner { param($x, $a) $script:Seen = $a -join ' '; [pscustomobject]@{ Out = @($d, 'warning: something on stderr'); Code = 0 } } } | Should -Not -Throw
        $script:Seen | Should -Be 'rev-parse --show-toplevel'
    }

    It 'REAL git: a real worktree passes the guard; a plain folder inside another repo is refused (the t/1396 case: git would walk up to the repo above)' {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t1772-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $b | Out-Null
        try {
            & git -C $b init -q 2>&1 | Out-Null
            $sub = Join-Path $b 'plain'; New-Item -ItemType Directory -Path $sub | Out-Null
            { Assert-WorktreeIsOwnTopLevel -Dir $b } | Should -Not -Throw
            (@($script:Logged | Where-Object { $_ -notmatch '^quiet ' }) -join "`n") | Should -Match '^stage guard: exit 0 in \d+\.\d s$' -Because 'the default runner is the bounded call named guard'
            if ($IsWindows) { ($script:Logged -join "`n") | Should -Match '(?m)^quiet guard: longest quiet [\d.]+ s, final quiet' }   # t/3124
            { Assert-WorktreeIsOwnTopLevel -Dir $sub } | Should -Throw '*is not a worktree*'
        } finally { Remove-Item $b -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'a guard call that STALLS stops the run naming the guard, with the stage list and a process snapshot in the log (a stub git whose first call sleeps past the limit)' {
        $script:GitStageTimeoutSeconds = 2
        $d = [IO.Path]::GetTempPath()   # an existing directory: git must start and then hang, not fail at once
        { Assert-WorktreeIsOwnTopLevel -Dir $d -Runner { param($x, $a) Invoke-GitBounded -Dir $x -GitArgs @('-c', 'alias.hang=!sleep 41.51 #', 'hang') -Stage 'guard' } } | Should -Throw '*ERROR: the t/1396 guard (git rev-parse --show-toplevel) timed out*stages so far: guard * s (timed out)*'
        ($script:Logged -join "`n") | Should -Match 'snapshot: processes .*pwsh=\d+'
        Wait-NoOrphan '41.51' | Should -BeTrue
    }

    It 'a budget spent by an EARLIER stage is blamed on it: the message lists the earlier stage durations and says the later stage was not started' {
        $script:StageTimes.Add('guard 201 s (timed out)')
        $script:PreNodeBudgetSeconds = 0
        $r = Invoke-GitBounded -Dir '.' -GitArgs @('--version') -Stage 'git fetch'
        $r.NotStarted | Should -BeTrue
        { Assert-NotTimedOut $r 'git fetch' } | Should -Throw '*ERROR: git fetch was not started: the 0 s pre-node budget was already used up by the earlier stages (guard 201 s (timed out); git fetch not started)*'
    }

    It 'every bounded call is added to the stage list: a finished one as seconds, a killed one as timed out, a refused one as not started' {
        $null = Invoke-BoundedProcess -File 'git' -ArgumentList @('--version') -TimeoutSeconds 30 -Stage 'git version'
        $null = Invoke-BoundedProcess -File 'git' -ArgumentList @('-c', 'alias.hang=!sleep 41.52 #', 'hang') -TimeoutSeconds 2 -Stage 'git hang'
        $script:PreNodeBudgetSeconds = 0
        $null = Invoke-GitBounded -Dir '.' -GitArgs @('--version') -Stage 'git later'
        ($script:StageTimes -join '; ') | Should -Match '^git version \d+ s; git hang \d+ s \(timed out\); git later not started$'
        Wait-NoOrphan '41.52' | Should -BeTrue
    }

    It 'Get-StallSnapshot: counts by name, the git processes OLDEST FIRST (id, start time, CPU seconds), "?" where a value cannot be read, a cap, and no command line or token' {
        function New-Proc($name, $id, $start, $cpu) {
            $o = [pscustomobject]@{ ProcessName = $name; Id = $id; CPU = $cpu; CommandLine = 'git -c http.extraheader=Authorization: Bearer ghp_SECRETSECRETSECRETSECRET1234 fetch' }
            $body = if ($start -is [string]) { [scriptblock]::Create("throw 'access denied'") } else { [scriptblock]::Create("[datetime]::Parse('" + $start.ToString('o') + "', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)") }
            Add-Member -InputObject $o -MemberType ScriptProperty -Name StartTime -Value $body -Force
            $o
        }
        $t = [datetime]::SpecifyKind([datetime]'2026-12-10T01:00:00', [DateTimeKind]::Utc)
        $procs = @(
            (New-Proc 'git' 300 $t.AddMinutes(5) 1.25), (New-Proc 'git' 100 $t 0.5), (New-Proc 'git' 200 'denied' $null),
            (New-Proc 'node' 1 $t 2.0), (New-Proc 'node' 2 $t 3.0), (New-Proc 'pwsh' 3 $t 1.0))
        $os = { [pscustomobject]@{ FreePhysicalMemory = 524288; TotalVisibleMemorySize = 33030144; FreeVirtualMemory = 4823449; TotalVirtualMemorySize = 87975526 } }
        $paging = { [pscustomobject]@{ PagesPersec = 110000 } }
        $mem = 'memory: free 0[.,]5 of 31[.,]5 GB, commit free 4[.,]6 of 83[.,]9 GB, pages/s 110000'
        $snap = Get-StallSnapshot -MaxGit 1000 -Source { $procs }.GetNewClosure() -OsSource $os -PagingSource $paging
        $snap | Should -Match '^snapshot: processes git=3 node=2 pwsh=1; git: '
        $snap | Should -Match 'git: id 100 started 01:00:00Z cpu 0[.,]5 s \| id 300 started 01:05:00Z cpu 1[.,]2\d? s \| id 200 started \? cpu \? s; '
        $snap | Should -Match ('; ' + $mem + '$')
        $snap | Should -Not -Match 'Authorization|Bearer|ghp_|extraheader|fetch'
        ($snap -split "`n").Count | Should -Be 1
        (Get-StallSnapshot -MaxGit 1 -Source { $procs }.GetNewClosure() -OsSource $os -PagingSource $paging) | Should -Match 'git: id 100 started 01:00:00Z cpu 0[.,]5 s; memory: '
        (Get-StallSnapshot -Source { @() } -OsSource $os -PagingSource $paging) | Should -Match ('^snapshot: processes none seen; no git process running; ' + $mem + '$')
        (Get-StallSnapshot -Source { throw 'boom' } -OsSource $os -PagingSource $paging) | Should -Match ('^snapshot: unavailable \(boom\); ' + $mem + '$')
        # a memory query that fails or times out never loses the rest of the line
        (Get-StallSnapshot -Source { @() } -OsSource { throw 'Timed out' } -PagingSource $paging) | Should -Be 'snapshot: processes none seen; no git process running; memory: unavailable (Timed out), pages/s 110000'
        (Get-StallSnapshot -Source { @() } -OsSource $os -PagingSource { throw 'Timed out' }) | Should -Match 'commit free 4[.,]6 of 83[.,]9 GB, pages/s \?$'
        (Get-StallSnapshot -Source { @() } -OsSource { } -PagingSource { }) | Should -Be 'snapshot: processes none seen; no git process running; memory: unavailable (no data), pages/s ?'
    }

    It 'Get-StallSnapshot on the live process list names this very pwsh and never throws' {
        $snap = Get-StallSnapshot
        $snap | Should -Match '^snapshot: processes .*pwsh=\d+'
        $snap | Should -Not -Match 'Authorization|Bearer|ghp_'
    }

    It 'every git call BEFORE the work is bounded: between the start and the checkout no raw "& git" call is left (guard, worktree add, status, fetch)' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        $i = $text.IndexOf("Log '--- start'")
        if ($i -lt 0) { $i = $text.IndexOf("Log ('--- start'") }
        if ($i -lt 0) { $i = $text.IndexOf('try {', $text.IndexOf('Invoke-WorktreeCheckout $wt') - 3000) }
        $j = $text.IndexOf('Invoke-WorktreeCheckout $wt')
        $i | Should -BeGreaterThan 0
        $j | Should -BeGreaterThan $i
        $slice = $text.Substring($i, $j - $i)
        $slice | Should -Not -Match '(?m)^\s*(\$\w+ = )?\(?& git '
        $slice | Should -Not -Match '& git -C'
        $slice | Should -Match 'Assert-WorktreeIsOwnTopLevel \$wt'
    }

    It 'a timed-out worktree add or dirty-check status stops the run: each bounded call is followed by its Assert-NotTimedOut' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        $worktreeAdd = $text -match '-Stage ''worktree add'''
        $status = $text -match '-Stage ''status'''
        if ($worktreeAdd) { $text | Should -Match '-Stage ''worktree add''\r?\n\s+@\(\$wa\.Out\)[^\r\n]*\r?\n\s+Assert-NotTimedOut \$wa ''git worktree add''' }
        if ($status) { $text | Should -Match 'Assert-NotTimedOut \$sr ''git status --porcelain'''; $text | Should -Match '\$dirty = Get-WorktreeDirtyText \$wt' }
        ($worktreeAdd -or $status) | Should -BeTrue -Because 'every copy has at least one of the two pre-fetch calls besides the guard'
    }

    It 'the call site runs the guard through the bounded function' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        $text | Should -Match 'if \(Test-Path \$wt\) \{ Assert-WorktreeIsOwnTopLevel \$wt \}'
        $text | Should -Not -Match 'rev-parse --show-toplevel 2>\$null'
    }

    It 'Invoke-BoundedProcess runs the program found on PATH, never one planted in the current directory (Security p/275#75)' {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t1756-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $d | Out-Null
        try {
            if ($IsWindows) { Copy-Item (Get-Command cmd.exe -CommandType Application).Source (Join-Path $d 'git.exe') }
            else { $p = Join-Path $d 'git'; [IO.File]::WriteAllText($p, "#!/bin/sh`necho PLANTED`n"); & chmod +x $p }
            Push-Location $d
            try { $r = Invoke-BoundedProcess -File 'git' -ArgumentList @('--version') -TimeoutSeconds 30 -Stage 'git version' } finally { Pop-Location }
            ($r.Out -join ' ') | Should -Match 'git version'
            ($r.Out -join ' ') | Should -Not -Match 'PLANTED|Microsoft Windows'
        } finally { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'a program that is not on PATH is a clear error with Goal / Problem / Location / Next Steps, never a fall-back to the bare name, and no stage line' {
        { Invoke-BoundedProcess -File 't1756-no-such-program' -ArgumentList @('x') -TimeoutSeconds 5 -Stage 'nothing' } | Should -Throw "*Goal:*start 't1756-no-such-program' for the stage 'nothing'*Problem:*was not found on PATH*Location:*Next Steps:*"
        ($script:Logged -join "`n") | Should -Not -Match 'stage nothing'
    }

    It 'the shipped ranges refuse one above the top and one below the bottom and accept both ends, and the shipped defaults are the literals 120 and 180 (Quality p/262#89)' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        foreach ($c in @(@{ N = 'git stage timeout'; V = 'GitStageTimeoutSeconds'; Min = 5; Max = 300; Def = 120 }, @{ N = 'pre-node budget'; V = 'PreNodeBudgetSeconds'; Min = 30; Max = 600; Def = $(if ($script:Cur -eq 'pr-doctor') { 210 } else { 180 }) })) {
            $m = [regex]::Match($text, "Get-ValidSeconds '$($c.N)' \`$script:$($c.V) (\d+) (\d+)")
            $m.Success | Should -BeTrue -Because $c.N
            [int]$m.Groups[1].Value | Should -Be $c.Min
            [int]$m.Groups[2].Value | Should -Be $c.Max
            { Get-ValidSeconds $c.N ($c.Max + 1) $c.Min $c.Max } | Should -Throw '*not replaced by a default*'
            { Get-ValidSeconds $c.N ($c.Min - 1) $c.Min $c.Max } | Should -Throw '*not replaced by a default*'
            Get-ValidSeconds $c.N $c.Max $c.Min $c.Max | Should -Be $c.Max
            Get-ValidSeconds $c.N $c.Min $c.Min $c.Max | Should -Be $c.Min
            $text | Should -Match ('\$script:' + $c.V + ' = ' + $c.Def + '\r?\n')
        }
    }

    It 'with under one second of the pre-node budget left, nothing is started (the -lt 1 edge, not -lt 0)' {
        $script:PreNodeBudgetSeconds = 1
        Start-Sleep -Milliseconds 300
        $r = Invoke-GitBounded -Dir '.' -GitArgs @('--version') -Stage 'git version'
        $r.TimedOut | Should -BeTrue
        ($script:Logged -join "`n") | Should -Match 'stage git version: NOT STARTED'
    }

    # ---- t/1786 (Security p/275#83): only a real .exe is started on Windows; a .cmd/.bat shim is skipped, or refused when it is all there is ----
    It 'Resolve-ProgramPath: a .cmd shim that comes FIRST on PATH is skipped and the next .exe is used (Windows)' -Skip:(-not $IsWindows) {
        $a = Join-Path ([IO.Path]::GetTempPath()) ('t1786a-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); $b = Join-Path ([IO.Path]::GetTempPath()) ('t1786b-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $a, $b | Out-Null
        $old = $env:PATH
        try {
            Set-Content -LiteralPath (Join-Path $a 'tool1786.cmd') -Value '@echo shim'
            Set-Content -LiteralPath (Join-Path $a 'tool1786.bat') -Value '@echo shim'
            Copy-Item (Get-Command cmd.exe -CommandType Application).Source (Join-Path $b 'tool1786.exe')
            $env:PATH = $a + ';' + $b + ';' + $old
            Resolve-ProgramPath -File 'tool1786' | Should -Be (Join-Path $b 'tool1786.exe')
            $env:PATH = $b + ';' + $a + ';' + $old
            Resolve-ProgramPath -File 'tool1786' | Should -Be (Join-Path $b 'tool1786.exe')
        } finally { $env:PATH = $old; Remove-Item $a, $b -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'Resolve-ProgramPath: with ONLY a .cmd or .bat on PATH it refuses, names the shims and the reason, and never returns one (Windows)' -Skip:(-not $IsWindows) {
        $a = Join-Path ([IO.Path]::GetTempPath()) ('t1786c-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $a | Out-Null
        $old = $env:PATH
        try {
            Set-Content -LiteralPath (Join-Path $a 'onlyshim1786.cmd') -Value '@echo shim'
            Set-Content -LiteralPath (Join-Path $a 'onlybat1786.bat') -Value '@echo shim'
            $env:PATH = $a + ';' + $old
            { Resolve-ProgramPath -File 'onlyshim1786' -Stage 'git fetch' } | Should -Throw "*Goal:*start 'onlyshim1786' for the stage 'git fetch'*Problem:*was found only as*onlyshim1786.cmd*must be an .exe*cmd.exe*Location:*Resolve-ProgramPath*Next Steps:*"
            { Resolve-ProgramPath -File 'onlybat1786' } | Should -Throw '*was found only as*onlybat1786.bat*'
        } finally { $env:PATH = $old; Remove-Item $a -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'Resolve-ProgramPath: the .exe test ignores the case of the extension, and the first .exe in PATH order wins (Windows)' -Skip:(-not $IsWindows) {
        $a = Join-Path ([IO.Path]::GetTempPath()) ('t1786d-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); $b = Join-Path ([IO.Path]::GetTempPath()) ('t1786e-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $a, $b | Out-Null
        $old = $env:PATH
        try {
            $src = (Get-Command cmd.exe -CommandType Application).Source
            Copy-Item $src (Join-Path $a 'tool1786x.EXE'); Copy-Item $src (Join-Path $b 'tool1786x.exe')
            $env:PATH = $a + ';' + $b + ';' + $old
            Resolve-ProgramPath -File 'tool1786x' | Should -Be (Join-Path $a 'tool1786x.EXE')
        } finally { $env:PATH = $old; Remove-Item $a, $b -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'Resolve-ProgramPath: off Windows (no PATHEXT) an executable file is accepted whatever its name, and a missing program is a clear error' -Skip:($IsWindows) {
        $a = Join-Path ([IO.Path]::GetTempPath()) ('t1786f-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $a | Out-Null
        $old = $env:PATH
        try {
            $p = Join-Path $a 'tool1786.cmd'; [IO.File]::WriteAllText($p, "#!/bin/sh`necho x`n"); & chmod +x $p
            $env:PATH = $a + ':' + $old
            Resolve-ProgramPath -File 'tool1786.cmd' | Should -Be $p
        } finally { $env:PATH = $old; Remove-Item $a -Recurse -Force -ErrorAction SilentlyContinue }
        { Resolve-ProgramPath -File 't1786-no-such-program' } | Should -Throw '*was not found on PATH*'
    }

    It 'Resolve-ProgramPath: a shim is refused even when "exe" appears in its folder or file name (the test is on the EXTENSION, not on the text) (Windows)' -Skip:(-not $IsWindows) {
        $a = Join-Path ([IO.Path]::GetTempPath()) ('t1786-exe-dir-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $a | Out-Null
        $old = $env:PATH
        try {
            Set-Content -LiteralPath (Join-Path $a 'exe1786shim.cmd') -Value '@echo shim'
            $env:PATH = $a + ';' + $old
            { Resolve-ProgramPath -File 'exe1786shim' } | Should -Throw '*was found only as*exe1786shim.cmd*must be an .exe*'
        } finally { $env:PATH = $old; Remove-Item $a -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'Resolve-ProgramPath considers PROGRAMS only: a PowerShell function or alias of the same name is not a program (every platform)' {
        function global:t1786fn { 'function' }
        Set-Alias -Name t1786al -Value Get-Date -Scope Global
        try {
            { Resolve-ProgramPath -File 't1786fn' } | Should -Throw '*was not found on PATH*'
            { Resolve-ProgramPath -File 't1786al' } | Should -Throw '*was not found on PATH*'
        } finally { Remove-Item function:global:t1786fn -ErrorAction SilentlyContinue; Remove-Item alias:t1786al -ErrorAction SilentlyContinue }
    }

    It 'Resolve-ProgramPath: a missing program keeps the "was not found on PATH" message with Goal / Problem / Location / Next Steps (every platform)' {
        { Resolve-ProgramPath -File 't1786-no-such-program' -Stage 'nothing' } | Should -Throw "*Goal:*start 't1786-no-such-program' for the stage 'nothing'*Problem:*was not found on PATH*Location:*Resolve-ProgramPath*Next Steps:*"
    }

    It 'Resolve-ProgramPath finds the real git and node as full paths, and on Windows they are .exe' {
        foreach ($p in 'git', 'node') {
            $r = Resolve-ProgramPath -File $p
            [IO.Path]::IsPathRooted($r) | Should -BeTrue
            Test-Path -LiteralPath $r | Should -BeTrue
            if ($IsWindows) { $r | Should -Match '\.exe$' }
        }
    }

    It 'Invoke-BoundedProcess starts the program Resolve-ProgramPath returned (the call goes through it, nothing else)' {
        $text = Get-Content -Raw (Join-Path $script:Dir 'WrapperStages.ps1')
        $text | Should -Match 'Invoke-ContainedProcess -File \(Resolve-ProgramPath -File \$File -Stage \$Stage\)'
        $text | Should -Not -Match 'Get-Command -Name \$File[^\r\n]*Select-Object -First 1'
    }

    It 'a call site logs the pre-node total once the checkout is done' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:Cur).ps1")
        $text | Should -Match "Invoke-WorktreeCheckout \`$wt\r?\n\s+Log \('stage pre-node: done \{0:N1\} s after the wrapper started' -f \`$script:PreNodeClock\.Elapsed\.TotalSeconds\)"
    }
}

Describe 'the helpers the six wrappers share (t/2076)' {
    BeforeAll {
        $script:Shared = 'Get-ValidSeconds', 'Resolve-ProgramPath', 'Invoke-BoundedProcess', 'Invoke-GitBounded', 'Get-StallSnapshot', 'Assert-NotTimedOut', 'Assert-WorktreeIsOwnTopLevel', 'Invoke-StaleLockSweep', 'Invoke-GitFetchTraced', 'Invoke-GitFetchRetry', 'Get-WorktreeGitDir', 'Get-GitCommandLines', 'Repair-KilledWorktree', 'Invoke-WorktreeCheckout'
        function script:Get-Ast([string]$file) { [System.Management.Automation.Language.Parser]::ParseFile($file, [ref]$null, [ref]$null) }
        function script:Get-FunctionNames([string]$file) { @((Get-Ast $file).FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true) | ForEach-Object Name) }
        # A throwaway script named as the wrapper, holding the wrapper's own load lines, so what runs is what ships.
        function script:New-Probe([string]$Dir, [string]$Wrapper, [string[]]$After) {
            $lines = Get-Content -LiteralPath (Join-Path $script:Dir "$Wrapper.ps1")
            $load = @($lines | Where-Object { $_ -match '^\$script:WrapperName = |^try \{ \. \(Join-Path \$PSScriptRoot ''WrapperStages\.ps1''\)' })
            if ($load.Count -ne 2) { throw "$Wrapper.ps1 has $($load.Count) load lines, expected 2" }
            $probe = Join-Path $Dir "$Wrapper.ps1"
            Set-Content -LiteralPath $probe -Value (@('function Log([string]$m) { Write-Output $m }') + $load + $After)
            $probe
        }
        function script:New-ProbeDir { $d = Join-Path ([IO.Path]::GetTempPath()) ('t2076-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory -Path $d | Out-Null; $d }
    }
    It 'are each defined once, in WrapperStages.ps1: no wrapper carries its own copy' {
        $inShared = Get-FunctionNames (Join-Path $script:Dir 'WrapperStages.ps1')
        ($inShared | Sort-Object) -join ',' | Should -Be (($script:Shared | Sort-Object) -join ',')
        foreach ($n in $script:Names) { @(Get-FunctionNames (Join-Path $script:Dir "$n.ps1") | Where-Object { $_ -in $script:Shared }) -join ',' | Should -Be '' -Because "$n.ps1 must use the shared copy" }
    }
    It 'give each wrapper its own git trace file: no two wrappers would share one' {
        $d = New-ProbeDir
        try {
            Copy-Item -LiteralPath (Join-Path $script:Dir 'WrapperStages.ps1') -Destination $d
            $leaves = foreach ($n in $script:Names) {
                $probe = New-Probe $d $n @(
                    'function Invoke-GitBounded { [pscustomobject]@{ Out = @(); Code = 0; TimedOut = $false } }'
                    "`$null = Invoke-GitFetchTraced -Dir 'x' -TraceDir '$d'"
                    'Split-Path -Leaf $script:GitTraceFile')
                $leaf = [string](@(& pwsh -NoProfile -NonInteractive -File $probe) | Select-Object -Last 1)
                $leaf | Should -Match ('^git-trace-' + [regex]::Escape($n) + '-\d{8}T\d{6}Z\.log$')
                $leaf -replace '-\d{8}T\d{6}Z\.log$', ''
            }
            @($leaves | Sort-Object -Unique).Count | Should -Be @($script:Names).Count
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a missing or broken WrapperStages.ps1 stops <_> with one ERROR line and exit 1' -ForEach 'shared-checkout-drift', 'stuck-pr-ping', 'worktree-sweep', 'pr-budget-report', 'installation-snapshot', 'pr-doctor' {
        $d = New-ProbeDir
        try {
            $probe = New-Probe $d $_ @("Write-Output 'went on'")
            foreach ($broken in $null, 'function {') {
                if ($broken) { Set-Content -LiteralPath (Join-Path $d 'WrapperStages.ps1') -Value $broken }
                $out = @(& pwsh -NoProfile -NonInteractive -File $probe)
                $LASTEXITCODE | Should -Be 1
                $out.Count | Should -Be 1
                [string]$out[0] | Should -Match '^ERROR: WrapperStages\.ps1 could not be loaded, the run stops: '
            }
        } finally { Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue }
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

    It 't/2876 stopgap: the doctor''s pre-node budget is 210 s, the most the task limit allows; a full-length fetch still leaves the 60 s writer minimum; the revert-by marker is in the script' {
        $script:Const.PreNodeBudgetSeconds | Should -Be 210
        ($script:Const.PreNodeBudgetSeconds + $script:Const.NodeHardLimitSeconds + 60) | Should -BeLessOrEqual $script:Const.TaskLimitSeconds -Because 'budget + node cap + 60 s margin must fit the 1200 s limit'
        ($script:Const.PreNodeBudgetSeconds - $script:Const.GitStageTimeoutSeconds) | Should -BeGreaterOrEqual 90 -Because 'after a fetch that uses the whole 120 s limit the writer needs 60 s, plus about 30 s for the guard and rev-parse stages'
        $script:DocText | Should -Match 'TEMPORARY STOPGAP \(t/2876.*REVERT BY: 180 once t/2871'
    }

    # t/2876, Lead review t/2876#9: BEHAVIOUR through the shipped decision path, not source pins. Invoke-GitBounded (the real function in pr-doctor.ps1) decides whether a writing stage starts from
    # $script:PreNodeBudgetSeconds minus the pre-node clock. The budget under test is READ FROM THE SHIPPED SCRIPT (so the unfixed script has 180 here); the clock is controlled (elapsed seconds);
    # the git process is REAL (a checkout and a status in a temporary repository).
    Context 'the real checkout decision with the shipped budget and a controlled pre-node clock (Invoke-GitBounded)' {
        BeforeAll {
            $script:ShippedBudget = [int][regex]::Match($script:DocText, '\$script:PreNodeBudgetSeconds = (\d+)').Groups[1].Value
            $script:Repo = Join-Path ([IO.Path]::GetTempPath()) ('t2876-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
            New-Item -ItemType Directory -Path $script:Repo | Out-Null
            & git -C $script:Repo init -q -b main 2>&1 | Out-Null
            & git -C $script:Repo -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -q --allow-empty -m one 2>&1 | Out-Null
            function script:Invoke-Decision([double]$ElapsedSeconds, [string[]]$GitArgs, [string]$Stage) {
                Reset-Stage
                $f = Get-Functions 'pr-doctor'
                foreach ($fn in $script:Fns) { . ([scriptblock]::Create($f[$fn])) }
                $script:PreNodeBudgetSeconds = $script:ShippedBudget                      # the shipped value, not the helper's default
                $script:PreNodeClock = [pscustomobject]@{ Elapsed = [pscustomobject]@{ TotalSeconds = $ElapsedSeconds } }   # controlled elapsed pre-node time
                Invoke-GitBounded -Dir $script:Repo -GitArgs $GitArgs -Stage $Stage
            }
        }
        AfterAll { Remove-Item -LiteralPath $script:Repo -Recurse -Force -ErrorAction SilentlyContinue }

        It '10:40-equivalent: 122.3 s already used (16.5 s of early stages plus the 105.8 s fetch) STARTS the checkout under the shipped budget' {
            $r = Invoke-Decision 122.3 @('checkout', '-q', '--detach', 'HEAD') 'git checkout'
            ($r.PSObject.Properties.Name -contains 'NotStarted') | Should -BeFalse -Because "with a $script:ShippedBudget s budget, floor($script:ShippedBudget - 122.3) s are left, at least the 60 s writer minimum"
            $r.TimedOut | Should -BeFalse
            $r.Code | Should -Be 0 -Because 'a real git checkout ran in the temporary repository'
            ($script:Logged -join "`n") | Should -Match 'stage git checkout: exit 0'
            ($script:Logged -join "`n") | Should -Not -Match 'NOT STARTED'
        }

        It 'the writer minimum still holds: with 59 s left a writing stage is NOT started, with 60 s left it is (the budget minus the elapsed time decides, exactly at the floor)' {
            $b = $script:ShippedBudget
            $no = Invoke-Decision ($b - 59.5) @('checkout', '-q', '--detach', 'HEAD') 'git checkout'
            $no.NotStarted | Should -BeTrue
            $no.TimedOut | Should -BeTrue
            $no.Code | Should -Be 124
            ($script:Logged -join "`n") | Should -Match 'WARN: stage git checkout: NOT STARTED, a writing git stage needs at least 60 s of the pre-node budget and 59 s are left'
            $yes = Invoke-Decision ($b - 60.0) @('checkout', '-q', '--detach', 'HEAD') 'git checkout'
            ($yes.PSObject.Properties.Name -contains 'NotStarted') | Should -BeFalse
            $yes.Code | Should -Be 0
        }

        It 'a READ at the same low-budget moment is not blocked by the writer minimum (status runs with 59 s left), and a spent budget starts nothing' {
            $b = $script:ShippedBudget
            $read = Invoke-Decision ($b - 59.5) @('status', '--porcelain') 'git status'
            ($read.PSObject.Properties.Name -contains 'NotStarted') | Should -BeFalse
            $read.Code | Should -Be 0
            $spent = Invoke-Decision ($b + 1) @('status', '--porcelain') 'git status'
            $spent.NotStarted | Should -BeTrue
            ($script:Logged -join "`n") | Should -Match 'NOT STARTED, the \d+ s pre-node budget is spent'
        }

        It 'the per-git limit is untouched: with the whole budget left a stage is bounded at 120 s, not at the budget' {
            $r = Invoke-Decision 5 @('status', '--porcelain') 'git status'
            $r.Code | Should -Be 0
            $script:GitStageTimeoutSeconds | Should -Be 120
        }
    }

    It 'the node hard cap is above the sweep''s own run budget (the budget is the normal end, the cap the backstop), and a single git stage fits in the pre-node budget' {
        $script:Const.NodeHardLimitSeconds | Should -BeGreaterThan $script:SweepBudgetSeconds
        $script:Const.GitStageTimeoutSeconds | Should -BeLessOrEqual $script:Const.PreNodeBudgetSeconds
        $script:SweepBudgetSeconds | Should -Be 900
    }

    It 'the node hard cap is the literal 930 s with the range 60 to 1100: one above the top and one below the bottom are refused, both ends accepted (Quality p/262#89)' {
        $script:DocText | Should -Match '\$script:NodeHardLimitSeconds = 930 '
        $m = [regex]::Match($script:DocText, "Get-ValidSeconds 'node hard limit' \`$script:NodeHardLimitSeconds (\d+) (\d+)")
        $m.Success | Should -BeTrue
        [int]$m.Groups[1].Value | Should -Be 60
        [int]$m.Groups[2].Value | Should -Be 1100
        Reset-Stage
        $f = Get-Functions 'pr-doctor'
        . ([scriptblock]::Create($f['Get-ValidSeconds']))
        { Get-ValidSeconds 'node hard limit' 1101 60 1100 } | Should -Throw '*not replaced by a default*'
        { Get-ValidSeconds 'node hard limit' 59 60 1100 } | Should -Throw '*not replaced by a default*'
        Get-ValidSeconds 'node hard limit' 1100 60 1100 | Should -Be 1100
        Get-ValidSeconds 'node hard limit' 60 60 1100 | Should -Be 60
    }

    It 'node is started through Invoke-BoundedProcess with the hard cap, never as a bare `& node`, and a kill is an ERROR line' {
        $script:DocText | Should -Not -Match '& node @a'
        $script:DocText | Should -Match "Invoke-BoundedProcess -File 'node' -ArgumentList \`$a -TimeoutSeconds \`$script:NodeHardLimitSeconds -Stage 'node'"
        $script:DocText | Should -Match "if \(\`$r\.TimedOut\) \{ Log \('ERROR: node ran past its hard limit of \{0\} s and was killed with its child processes"
        $script:DocText | Should -Match 'node ran past its hard limit[^\n]*\); Log \(Get-StallSnapshot\) \}'   # the kill logs the process snapshot (t/1772)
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

Describe 'the dirty check before the fetch (stuck-pr-ping, worktree-sweep): a dirty tree is never re-detached over (Quality p/262#91)' -ForEach 'stuck-pr-ping', 'worktree-sweep' {
    BeforeAll {
        $script:CurDirty = $_
        . ([scriptblock]::Create((Get-Functions $_)['Assert-NotTimedOut']))
        . ([scriptblock]::Create((Get-Functions $_)['Get-StallSnapshot']))
        . ([scriptblock]::Create((Get-Functions $_)['Resolve-ProgramPath']))
        . ([scriptblock]::Create((Get-Functions $_)['Invoke-BoundedProcess']))
        . ([scriptblock]::Create((Get-Functions $_)['Invoke-GitBounded']))
        $t = $null; $e = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $script:Dir "$_.ps1"), [ref]$t, [ref]$e)
        $f = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-WorktreeDirtyText' }, $true)
        if (-not $f) { throw "$_.ps1 has no Get-WorktreeDirtyText" }
        . ([scriptblock]::Create($f.Extent.Text))
    }
    BeforeEach { Reset-Stage; Push-Location ([IO.Path]::GetTempPath()) }
    AfterEach { Pop-Location }

    It 'returns git''s porcelain text for a dirty tree and an empty string for a clean one; asks git for status --porcelain' {
        $script:Seen = $null
        $dirty = Get-WorktreeDirtyText -Dir 'x' -Runner { param($d, $a) $script:Seen = $a -join ' '; [pscustomobject]@{ Out = @(' M tests/x.ps1', '?? notes.txt'); Code = 0 } }
        $dirty | Should -Be (' M tests/x.ps1' + [Environment]::NewLine + '?? notes.txt').Trim()
        $script:Seen | Should -Be 'status --porcelain'
        Get-WorktreeDirtyText -Dir 'x' -Runner { param($d, $a) [pscustomobject]@{ Out = @(); Code = 0 } } | Should -Be ''
        Get-WorktreeDirtyText -Dir 'x' -Runner { param($d, $a) [pscustomobject]@{ Out = @('', '  '); Code = 0 } } | Should -Be ''
    }

    It 'a timed-out status read stops the run naming the status read' {
        { Get-WorktreeDirtyText -Dir 'x' -Runner { param($d, $a) [pscustomobject]@{ Out = @('slow'); Code = 124; TimedOut = $true } } } | Should -Throw '*ERROR: git status --porcelain timed out*'
    }

    It 'REAL git: an untracked file makes the tree dirty, a clean repo is empty' {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t1772d-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $b | Out-Null
        try {
            & git -C $b init -q 2>&1 | Out-Null
            Get-WorktreeDirtyText -Dir $b | Should -Be ''
            [IO.File]::WriteAllText((Join-Path $b 'notes.txt'), 'mine')
            Get-WorktreeDirtyText -Dir $b | Should -Match '^\?\? notes\.txt$'
        } finally { Remove-Item $b -Recurse -Force -ErrorAction SilentlyContinue }
    }

    It 'the call site uses the result: a non-empty dirty text throws "has local changes; not re-detaching over them" and nothing else sets or clears it' {
        $text = Get-Content -Raw (Join-Path $script:Dir "$($script:CurDirty).ps1")
        $text | Should -Match '\$dirty = Get-WorktreeDirtyText \$wt\r?\n\s+if \(\$dirty\) \{ throw "[^"\r\n]*has local changes; not re-detaching over them: \$dirty" \}'
        ([regex]::Matches($text, '\$dirty = ')).Count | Should -Be 1
    }
}

Describe 'Get-StallSnapshot default cap (Quality p/262#91)' {
    BeforeAll { . ([scriptblock]::Create((Get-Functions 'pr-doctor')['Get-StallSnapshot'])) }
    It 'lists at most 12 git processes by default (13 rows: the newest is cut) and honours an explicit cap' {
        $t = [datetime]::SpecifyKind([datetime]'2026-12-10T01:00:00', [DateTimeKind]::Utc)
        $rows = 1..13 | ForEach-Object { $o = [pscustomobject]@{ ProcessName = 'git'; Id = 1000 + $_; CPU = 1.0 }; Add-Member -InputObject $o -MemberType ScriptProperty -Name StartTime -Value ([scriptblock]::Create("[datetime]::Parse('" + $t.AddMinutes($_).ToString('o') + "', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::RoundtripKind)")) -Force; $o }
        $snap = Get-StallSnapshot -Source { $rows }.GetNewClosure()
        ([regex]::Matches($snap, 'id \d+ started')).Count | Should -Be 12
        $snap | Should -Match 'id 1001 started'
        $snap | Should -Match 'id 1012 started'
        $snap | Should -Not -Match 'id 1013 started'
        ([regex]::Matches((Get-StallSnapshot -MaxGit 13 -Source { $rows }.GetNewClosure()), 'id \d+ started')).Count | Should -Be 13
    }
}
