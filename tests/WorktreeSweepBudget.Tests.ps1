# t/2986: the daily worktree sweep is bounded below its task's time limit, and a kill says so.
# Drives the REAL functions of operations/devops/scheduled/worktree-sweep.ps1 with a real node process; nothing is installed, registered or pinged.

BeforeAll {
    $script:File = Join-Path (Split-Path $PSScriptRoot -Parent) 'operations/devops/scheduled/worktree-sweep.ps1'
    $script:Ast = [System.Management.Automation.Language.Parser]::ParseFile($script:File, [ref]$null, [ref]$null)
    foreach ($fn in 'Resolve-ProgramPath', 'Invoke-BoundedProcess', 'Invoke-SweepRun', 'Get-SweepTimeoutText') {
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

    It 'the pre-node budget, the sweep bound and a 60 s margin fit in the task limit of 1800 s' {
        (Get-ScriptNumber 'PreNodeBudgetSeconds') + (Get-ScriptNumber 'NodeBudgetSeconds') + 60 | Should -BeLessOrEqual 1800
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

    It 'the run body uses the bounded call and pings when it times out' {
        $script:Ast.Extent.Text | Should -Match '\$run = Invoke-SweepRun \$wt'
        $script:Ast.Extent.Text | Should -Match 'if \(\$run\.TimedOut\) \{ Ping \(Get-SweepTimeoutText'
        $script:Ast.Extent.Text | Should -Not -Match '& node operations/devops/run-worktree-sweep\.mjs'
    }
}
