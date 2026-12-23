# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2386 (t/2165 #27): the lean tools clone helpers (operations/devops/scheduled/ToolsClone.ps1). Git is INJECTED everywhere; the folders are temp ones, no real clone or task is touched.
# Run: Invoke-Pester -Path tests/ToolsClone.Tests.ps1

#Requires -Module Pester

BeforeAll {
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Dir = Join-Path $PSScriptRoot '..' 'operations' 'devops' 'scheduled'
    . (Join-Path $script:Dir 'ToolsClone.ps1')
    function New-Local { $d = Join-Path ([IO.Path]::GetTempPath()) ('t2386-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory -Path (Join-Path $d 'aitriad') | Out-Null; $d }
    # A fake git: records calls; `clone` makes <target>\.git; rev-parse answers from $State.
    function New-FakeGit($State) {
        $calls = [System.Collections.Generic.List[string]]::new()
        $sb = {
            param($d, $a)
            $State.Calls.Add(($a -join ' '))
            if ($a[0] -eq 'clone') {
                if ($State.CloneCode -ne 0) { return [pscustomobject]@{ Out = @('fatal: could not read from remote'); Code = $State.CloneCode } }
                New-Item -ItemType Directory -Path (Join-Path $a[-1] '.git') -Force | Out-Null; $State.CloneMade = $true
                return [pscustomobject]@{ Out = @(); Code = 0 }
            }
            if ($a[0] -eq 'remote') { return [pscustomobject]@{ Out = @($State.Url); Code = $State.UrlCode } }
            if ($a[0] -eq 'rev-parse' -and $a -contains '--git-dir') { return [pscustomobject]@{ Out = @('.git'); Code = $State.GitDirCode } }
            if ($a[0] -eq 'rev-parse') { return [pscustomobject]@{ Out = @(); Code = $State.OriginCode } }
            [pscustomobject]@{ Out = @(); Code = 0 }
        }.GetNewClosure()
        $sb
    }
    function New-State { @{ Calls = [System.Collections.Generic.List[string]]::new(); CloneCode = 0; GitDirCode = 0; OriginCode = 0; UrlCode = 0; Url = 'https://example.invalid/r.git'; CloneMade = $false } }
}

AfterAll { Exit-IsolatedLocalAppData }

Describe 'Get-ToolsClonePaths (pure)' {
    It 'names the clone, the tools folder, the wrapper worktree and the lock under LOCALAPPDATA\aitriad' {
        # A path that exists on every platform: 'C:\L' is a drive Join-Path cannot resolve on the Linux CI runner (this failed test-powershell (6) on #7715's first head).
        $l = [IO.Path]::GetTempPath()
        $p = Get-ToolsClonePaths -LocalAppData $l -Name 'pr-doctor'
        $p.Root | Should -Be (Join-Path $l 'aitriad'); $p.Clone | Should -Be (Join-Path $l 'aitriad' 'tools-clone')
        $p.Worktree | Should -Be (Join-Path $l 'aitriad' 'tools' 'pr-doctor'); $p.LockFile | Should -Be (Join-Path $l 'aitriad' 'tools-clone.lock')
    }
    It 'refuses an empty LOCALAPPDATA and a name with a path in it' {
        { Get-ToolsClonePaths -LocalAppData '' -Name 'x' } | Should -Throw '*LOCALAPPDATA is empty*'
        { Get-ToolsClonePaths -LocalAppData 'C:\L' -Name '..\x' } | Should -Throw '*not a plain worktree name*'
    }
}

Describe 'Get-ToolsCloneProblem' {
    BeforeEach { $script:L = New-Local; $script:P = Get-ToolsClonePaths -LocalAppData $script:L -Name 'w'; $script:S = New-State; $script:G = New-FakeGit $script:S }
    AfterEach { Remove-Item -LiteralPath $script:L -Recurse -Force -ErrorAction SilentlyContinue }
    It 'missing, no .git, rev-parse failing, no origin/main: each is a named problem' {
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -Match '^missing:'
        New-Item -ItemType Directory -Path $script:P.Clone | Out-Null
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -Match '^corrupt: .* has no \.git'
        New-Item -ItemType Directory -Path (Join-Path $script:P.Clone '.git') | Out-Null
        $script:S.GitDirCode = 128
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -Match '^corrupt: git rev-parse --git-dir failed \(exit 128\)'
        $script:S.GitDirCode = 0; $script:S.OriginCode = 1
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -Match '^corrupt: there is no refs/remotes/origin/main'
    }
    It 'a healthy clone is $null; an OLD lock is a stale lock, a FRESH one is a git working right now (not damage)' {
        New-Item -ItemType Directory -Path (Join-Path $script:P.Clone '.git') -Force | Out-Null
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -BeNullOrEmpty
        $lock = Join-Path $script:P.Clone '.git' 'shallow.lock'; New-Item -ItemType File -Path $lock | Out-Null
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -BeNullOrEmpty
        (Get-Item $lock).LastWriteTime = (Get-Date).AddMinutes(-30)
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -Match '^stale lock: .*shallow\.lock'
        Remove-Item $lock; $rl = Join-Path $script:P.Clone '.git' 'refs' 'remotes' 'origin'; New-Item -ItemType Directory -Path $rl -Force | Out-Null
        $l2 = Join-Path $rl 'main.lock'; New-Item -ItemType File -Path $l2 | Out-Null; (Get-Item $l2).LastWriteTime = (Get-Date).AddMinutes(-30)
        Get-ToolsCloneProblem -Clone $script:P.Clone -Git $script:G | Should -Match '^stale lock: .*main\.lock'
    }
}

Describe 'Initialize-ToolsClone' {
    BeforeEach { $script:L = New-Local; $script:P = Get-ToolsClonePaths -LocalAppData $script:L -Name 'w'; $script:S = New-State; $script:G = New-FakeGit $script:S; $script:Logs = [System.Collections.Generic.List[string]]::new(); $script:Lg = { param($m) $script:Logs.Add($m) } }
    AfterEach { Remove-Item -LiteralPath $script:L -Recurse -Force -ErrorAction SilentlyContinue }
    It 'a usable clone is left alone: no clone call, nothing logged' {
        New-Item -ItemType Directory -Path (Join-Path $script:P.Clone '.git') -Force | Out-Null
        Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -Heal | Should -Be 'ok'
        ($script:S.Calls | Where-Object { $_ -like 'clone*' }).Count | Should -Be 0; $script:Logs.Count | Should -Be 0
    }
    It 'HEAL, clone missing: ONE clone with the lean flags, a WARN that names why, the tools folder wiped, the lock gone' {
        New-Item -ItemType Directory -Path $script:P.Worktree -Force | Out-Null   # an old wrapper worktree pointing into a clone that no longer exists
        Initialize-ToolsClone -Paths $script:P -Url 'https://example.invalid/r.git' -Git $script:G -LogSink $script:Lg -Heal | Should -Be 'recloned'
        $clones = @($script:S.Calls | Where-Object { $_ -like 'clone*' }); $clones.Count | Should -Be 1
        $clones[0] | Should -Match '--single-branch --branch main --no-tags --filter=blob:none --no-checkout https://example\.invalid/r\.git '
        ($script:Logs -join "`n") | Should -Match 'WARN: the tools clone is not usable \(missing: .*\); re-cloning it ONCE'
        Test-Path $script:P.Worktree | Should -BeFalse; Test-Path $script:P.LockFile | Should -BeFalse; Test-Path (Join-Path $script:P.Clone '.git') | Should -BeTrue
    }
    It 'HEAL, corrupt clone with a stale lock: re-cloned once and the old folder content is gone' {
        $gd = Join-Path $script:P.Clone '.git'; New-Item -ItemType Directory -Path $gd -Force | Out-Null
        $lk = Join-Path $gd 'index.lock'; New-Item -ItemType File -Path $lk | Out-Null; (Get-Item $lk).LastWriteTime = (Get-Date).AddHours(-2)
        Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -Heal | Should -Be 'recloned'
        Test-Path (Join-Path $gd 'index.lock') | Should -BeFalse; ($script:Logs -join "`n") | Should -Match 'stale lock'
    }
    It 'a FAILED re-clone throws the actionable error after exactly ONE attempt (never a loop, never a silent skip) and releases the lock' {
        $script:S.CloneCode = 128
        { Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -Heal } | Should -Throw '*Problem:    git clone failed (exit 128)*'
        @($script:S.Calls | Where-Object { $_ -like 'clone*' }).Count | Should -Be 1; Test-Path $script:P.LockFile | Should -BeFalse
    }
    It 'a clone that is made but still unusable (no origin/main) throws, not returns' {
        $script:S.OriginCode = 1
        { Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -Heal } | Should -Throw '*the new clone is still not usable*'
    }
    It 'a FRESH lock from another wrapper stops this tick with no clone call; an OLD lock is removed with a WARN and the clone goes ahead' {
        New-Item -ItemType File -Path $script:P.LockFile | Out-Null
        { Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -Heal } | Should -Throw '*another process is making the clone right now*'
        @($script:S.Calls | Where-Object { $_ -like 'clone*' }).Count | Should -Be 0
        (Get-Item $script:P.LockFile).LastWriteTime = (Get-Date).AddMinutes(-40)
        Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -Heal | Should -Be 'recloned'
        ($script:Logs -join "`n") | Should -Match 'WARN: removed the stale clone lock'
    }
    It 'INSTALL mode (no -Heal) says cloned, logs the time and no WARN; -WhatIf clones nothing' {
        Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg -WhatIf | Should -Be 'would-clone'
        @($script:S.Calls | Where-Object { $_ -like 'clone*' }).Count | Should -Be 0; ($script:Logs -join "`n") | Should -Match 'would clone u into'
        $script:Logs.Clear()
        Initialize-ToolsClone -Paths $script:P -Url 'u' -Git $script:G -LogSink $script:Lg | Should -Be 'cloned'
        ($script:Logs -join "`n") | Should -Match 'tools clone: made .* in \d+([.,]\d+)? s'; ($script:Logs -join "`n") | Should -Not -Match 'WARN'
    }
    It 'refuses to delete anything that is not the exact tools-clone and tools folders' {
        $bad = [pscustomobject]@{ Root = $script:P.Root; Clone = (Join-Path $script:L 'important'); ToolsDir = $script:P.ToolsDir; Worktree = $script:P.Worktree; LockFile = $script:P.LockFile }
        { Initialize-ToolsClone -Paths $bad -Url 'u' -Git $script:G -LogSink $script:Lg -Heal } | Should -Throw '*refusing to delete*'
    }
}

Describe 'Get-ToolsCloneUrl' {
    It 'reads the shared checkout origin; falls back to the project URL with a WARN when it cannot' {
        $s = New-State; $g = New-FakeGit $s
        Get-ToolsCloneUrl -SharedRepo 'C:\x' -Git $g | Should -Be 'https://example.invalid/r.git'
        $s.UrlCode = 128; $logs = [System.Collections.Generic.List[string]]::new()
        Get-ToolsCloneUrl -SharedRepo 'C:\x' -Git $g -LogSink { param($m) $logs.Add($m) } | Should -Be 'https://github.com/AI-Rosetta-Stone/ai-triad-research.git'
        ($logs -join '') | Should -Match '^WARN: could not read the origin url'
    }
}
