# t/2986: the daily worktree sweep is bounded below its task's time limit, and a kill says so.
# Drives the REAL functions of operations/devops/scheduled/worktree-sweep.ps1 with a real node process; nothing is installed, registered or pinged.

BeforeAll {
    $script:File = Join-Path (Split-Path $PSScriptRoot -Parent) 'operations/devops/scheduled/worktree-sweep.ps1'
    $script:Ast = [System.Management.Automation.Language.Parser]::ParseFile($script:File, [ref]$null, [ref]$null)
    foreach ($fn in 'Resolve-ProgramPath', 'Invoke-BoundedProcess', 'New-SweepJob', 'Invoke-SweepRun', 'Invoke-SweepAndReport', 'Get-SweepBound', 'Get-SweepTimeoutText') {
        $f = $script:Ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $fn }, $true)
        if (-not $f) { throw "function $fn not found in $script:File" }
        . ([scriptblock]::Create($f.Extent.Text))
    }
    function Log([string]$m) { $script:Logged.Add($m) }
    function Get-ScriptNumber([string]$Name) {
        $m = [regex]::Match($script:Ast.Extent.Text, '(?m)^\$script:' + $Name + ' = (\d+)\s*$')
        if (-not $m.Success) { throw "$Name not found" }
        [int]$m.Groups[1].Value
    }
    function New-FakeRunner([string]$Js) {
        $dir = Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $dir 'operations/devops') -Force | Out-Null
        Set-Content -Path (Join-Path $dir 'operations/devops/run-worktree-sweep.mjs') -Value $Js
        $dir
    }
}

Describe 'worktree-sweep.ps1 bounds the sweep (t/2986)' {
    BeforeEach {
        $script:Logged = [System.Collections.Generic.List[string]]::new()
        $script:StageTimes = [System.Collections.Generic.List[string]]::new()
    }

    It 'the sweep bound is what is left of the task limit after the time actually spent, less 60 s, and never more than the node budget' {
        $script:NodeBudgetSeconds = Get-ScriptNumber 'NodeBudgetSeconds'; $script:TaskLimitSeconds = Get-ScriptNumber 'TaskLimitSeconds'
        $script:TaskLimitSeconds | Should -Be 1800
        Get-SweepBound 6 | Should -Be 1500
        Get-SweepBound 600 | Should -Be 1140
        { Invoke-SweepAndReport -Dir $TestDrive -TimeoutSeconds (Get-SweepBound 1500) } | Should -Throw '*not starting it*'
    }

    It 'the sweep script stops starting removals before the wrapper bound' {
        $sh = Get-Content -Raw (Join-Path (Split-Path $script:File -Parent | Split-Path -Parent) 'sweep-landed-worktrees.sh')
        [int][regex]::Match($sh, 'SWEEP_BUDGET_SECONDS:-(\d+)').Groups[1].Value | Should -BeLessThan (Get-ScriptNumber 'NodeBudgetSeconds')
    }

    It 'a sweep that overruns is killed, keeps the lines printed so far, and is marked timed out' {
        $dir = New-FakeRunner "console.log('sweep-landed-worktrees: removing /x (x)'); setTimeout(() => {}, 60000);"
        $r = Invoke-SweepRun -Dir $dir -TimeoutSeconds 3
        $r.TimedOut | Should -BeTrue
        $r.Code | Should -Be 124
        @($r.Out) -join "`n" | Should -Match 'removing /x'
        (Get-SweepTimeoutText 3 $r.Out) | Should -Match 'TIMED OUT after 3 s'
        (Get-SweepTimeoutText 3 $r.Out) | Should -Match 'removing /x'
    }

    It 'a sweep that finishes returns its exit code and runs in the worktree it was given' {
        $dir = New-FakeRunner "console.log(process.cwd()); process.exit(1);"
        $r = Invoke-SweepRun -Dir $dir -TimeoutSeconds 60
        $r.TimedOut | Should -BeFalse
        $r.Code | Should -Be 1
        @($r.Out)[0] | Should -BeLike "*$(Split-Path $dir -Leaf)"
    }

    It 'the run body goes through the bounded call' {
        $script:Ast.Extent.Text | Should -Match '\$code = Invoke-SweepAndReport -Dir \$wt -TimeoutSeconds \(Get-SweepBound \$script:PreNodeClock'
        $script:Ast.Extent.Text | Should -Not -Match '& node operations/devops/run-worktree-sweep\.mjs'
    }
}

# The REAL chain: the wrapper's functions -> the real run-worktree-sweep.mjs -> the real sweep-landed-worktrees.sh, in a throwaway repo whose
# origin/main holds those files (so the running-copy check passes for real). Stand-ins: gh (SWEEP_GH), Ping and Log. The removal step is stalled
# by a reference-transaction hook that sleeps while the sweep deletes the removed worktree's branch.
Describe 'a stalled removal in the real chain is killed, and the alert names the worktree (t/2986)' {
    BeforeAll {
        $script:Logged = [System.Collections.Generic.List[string]]::new()
        $script:Pings = [System.Collections.Generic.List[string]]::new()
        function Ping([string]$body) { $script:Pings.Add($body) }
        function Invoke-TestGit { & git @args 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $args failed" } }
        $src = Join-Path (Split-Path $PSScriptRoot -Parent) 'operations/devops'
        $script:Saved = @{ SWEEP_GH = $env:SWEEP_GH; SWEEP_MIN_AGE_HOURS = $env:SWEEP_MIN_AGE_HOURS; SWEEP_RECENT_MINUTES = $env:SWEEP_RECENT_MINUTES; SWEEP_BUDGET_SECONDS = $env:SWEEP_BUDGET_SECONDS; PATH = $env:PATH }
        if ($IsWindows) { $env:PATH = 'C:\Program Files\Git\bin;' + $env:PATH }
        function New-SweepRepo {
            $base = Join-Path $TestDrive ([guid]::NewGuid().ToString('N').Substring(0, 8))
            $origin = Join-Path $base 'origin.git'; $repo = Join-Path $base 'repo'
            New-Item -ItemType Directory -Path $base | Out-Null
            Invoke-TestGit init -q --bare -b main $origin
            Invoke-TestGit clone -q $origin $repo
            foreach ($kv in @(@('user.email', 't@t'), @('user.name', 't'), @('core.autocrlf', 'false'))) { Invoke-TestGit -C $repo config $kv[0] $kv[1] }
            New-Item -ItemType Directory -Path (Join-Path $repo 'operations/devops') -Force | Out-Null
            foreach ($f in 'run-worktree-sweep.mjs', 'running-copy-current.mjs', 'remote-branch-report.mjs', 'sweep-landed-worktrees.sh') {
                [IO.File]::WriteAllText((Join-Path $repo "operations/devops/$f"), ((Get-Content -Raw (Join-Path $src $f)) -replace "`r`n", "`n"))
            }
            Invoke-TestGit -C $repo add -A
            Invoke-TestGit -C $repo commit -qm base
            Invoke-TestGit -C $repo push -q origin HEAD:main
            $wt = Join-Path $base 'slow'
            Invoke-TestGit -C $repo worktree add -q -b slow $wt
            $head = (& git -C $wt rev-parse HEAD).Trim()
            $gh = Join-Path $base 'gh'
            [IO.File]::WriteAllText($gh, "#!/bin/sh`necho 'MERGED $head'`n")
            $hooks = Join-Path $base 'hooks'; New-Item -ItemType Directory -Path $hooks | Out-Null
            [IO.File]::WriteAllText((Join-Path $hooks 'reference-transaction'), "#!/bin/sh`n[ `"`$1`" = prepared ] && grep -q ' 0\{40\} refs/heads/slow`$' && sleep 45.17`nexit 0`n")
            if (-not $IsWindows) { & chmod +x $gh (Join-Path $hooks 'reference-transaction') }
            Invoke-TestGit -C $repo config core.hooksPath ($hooks -replace '\\', '/')
            $env:SWEEP_GH = $gh -replace '\\', '/'; $env:SWEEP_MIN_AGE_HOURS = '0'; $env:SWEEP_RECENT_MINUTES = '0'
            [pscustomobject]@{ Repo = $repo; Worktree = $wt }
        }
    }
    AfterAll { foreach ($k in $script:Saved.Keys) { [Environment]::SetEnvironmentVariable($k, $script:Saved[$k]) } }
    BeforeEach {
        $script:Logged.Clear(); $script:Pings.Clear()
        $script:StageTimes = [System.Collections.Generic.List[string]]::new()
    }

    It 'with the per-run log <Case>, the timeout ping still names the worktree being removed' -ForEach @(
        @{ Case = 'written'; Block = '' }
        @{ Case = 'impossible to open'; Block = 'open' }
        @{ Case = 'impossible to append to'; Block = 'append' }
    ) {
        $s = New-SweepRepo
        $logDir = Join-Path $s.Repo '.git/worktree-sweep'
        if ($Block -eq 'open') { Set-Content -Path $logDir -Value 'a file where the log folder should be' }
        if ($Block -eq 'append') { New-Item -ItemType Directory -Path (Join-Path $logDir ((Get-Date).ToUniversalTime().ToString('yyyy-MM-dd') + '.log')) -Force | Out-Null }
        # not through Invoke-SweepAndReport's 360 s floor: the same two calls with a test-sized bound
        $run = Invoke-SweepRun -Dir $s.Repo -TimeoutSeconds 20
        $run.TimedOut | Should -BeTrue -Because (@($run.Out) -join ' | ')
        # nothing of the killed run is left: a surviving sh loop would go on removing worktrees
        Start-Sleep -Seconds 1
        $left = if ($IsWindows) { @(Get-CimInstance Win32_Process -Filter "Name = 'sleep.exe' OR Name = 'bash.exe' OR Name = 'sh.exe' OR Name = 'git.exe'" | Where-Object { $_.CommandLine -match '45\.17|reference-transaction|sweep-landed-worktrees' }) } else { @() }
        @($left | ForEach-Object { '{0} {1}' -f $_.Name, $_.CommandLine }) | Should -BeNullOrEmpty
        (Get-SweepTimeoutText 20 $run.Out) | Should -Match 'removing \S+slow \(slow\)'
        if ($Block) { @($run.Out) -join "`n" | Should -Match 'WARN run-worktree-sweep: could not write the log file' }
        else { Get-Content -Raw (Get-ChildItem $logDir -Filter *.log).FullName | Should -Match 'removing \S+slow \(slow\)' }
    }

    It 'Invoke-SweepAndReport sends the timeout ping and returns 1' {
        $s = New-SweepRepo
        Mock Invoke-SweepRun { [pscustomobject]@{ Out = @('sweep-landed-worktrees: removing /x/slow (slow)'); Code = 124; TimedOut = $true } }
        Invoke-SweepAndReport -Dir $s.Repo -TimeoutSeconds 600 | Should -Be 1
        $script:Pings.Count | Should -Be 1
        $script:Pings[0] | Should -Match 'TIMED OUT after 600 s'
        $script:Pings[0] | Should -Match 'removing /x/slow'
        $env:SWEEP_BUDGET_SECONDS | Should -Be '300'
    }
}
