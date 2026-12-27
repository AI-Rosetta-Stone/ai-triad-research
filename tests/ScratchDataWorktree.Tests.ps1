# t/1596: operations/devops/New-ScratchDataWorktree.ps1 and Remove-ScratchDataWorktree.ps1, on a TEMP data repo and a TEMP scratch root. Nothing touches
# C:\tmp or the real ai-triad-data.
# Run (Pester 5.7.1 only: Pester 6.x fails every test, t/859; CI pins it): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/ScratchDataWorktree.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    $script:New = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/New-ScratchDataWorktree.ps1')).Path
    $script:Rem = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/Remove-ScratchDataWorktree.ps1')).Path
    function script:G { param([string]$C, [string[]]$A) $o = & git -C $C -c user.email=t@e.invalid -c user.name=t -c core.autocrlf=false @A 2>&1; if ($LASTEXITCODE -ne 0) { throw "git $($A -join ' ') failed: $o" }; $o }
    function script:New-Env {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t1596-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $data = Join-Path $b 'ai-triad-data'; $scratch = Join-Path $b 'tmp'
        New-Item -ItemType Directory -Path $data, $scratch -Force | Out-Null
        & git init -q -b main $data
        Set-Content (Join-Path $data 'taxonomy.json') '{}'
        G $data @('add', '-A'); G $data @('commit', '-q', '-m', 'base')
        [pscustomobject]@{ Base = $b; Data = $data; Scratch = $scratch }
    }
    # Runs the script in-process; returns { Result, Error } with the thrown message.
    function script:Invoke-New {
        param($E, [hashtable]$P = @{}, [double]$Free = 500)
        $args1 = @{ Role = 'devops-worker'; Ticket = 't1596'; Branch = 'wip/t1596-x'; From = 'main'; DataRepo = $E.Data; ScratchRoot = $E.Scratch; GetFreeGB = { param($p) $Free }.GetNewClosure() }
        foreach ($k in $P.Keys) { $args1[$k] = $P[$k] }
        try { [pscustomobject]@{ Result = (& $script:New @args1 6>$null); Error = $null } } catch { [pscustomobject]@{ Result = $null; Error = $_.Exception.Message } }
    }
}

Describe 'New-ScratchDataWorktree' {
    BeforeEach { $script:E = New-Env }
    AfterEach {
        & git -C $script:E.Data worktree prune 2>$null
        Remove-Item -LiteralPath $script:E.Base -Recurse -Force -ErrorAction SilentlyContinue
    }

    It 'makes the worktree under <scratch>\<role>\<ticket>\data on a new branch, shares the repo (no .git folder copy), writes the role marker, returns the data root' {
        $r = Invoke-New $script:E
        $r.Error | Should -BeNullOrEmpty
        $expected = Join-Path (Join-Path (Join-Path $script:E.Scratch 'devops-worker') 't1596') 'data'
        $r.Result.Path | Should -Be $expected
        $r.Result.DataRoot | Should -Be $expected
        Test-Path (Join-Path $expected 'taxonomy.json') | Should -BeTrue
        (Get-Item -Force (Join-Path $expected '.git')).PSIsContainer | Should -BeFalse -Because 'a worktree has a .git FILE pointing at the shared repo, not a copy'
        Test-Path (Join-Path (Join-Path $script:E.Scratch 'devops-worker') '.scratch-role') | Should -BeTrue
        (G $script:E.Data @('branch', '--list', 'wip/t1596-x')) | Should -Match 'wip/t1596-x'
        (G $script:E.Data @('worktree', 'list', '--porcelain')) -join "`n" | Should -Match 'devops-worker'
    }
    It 'an existing branch is checked out as is; one held by another worktree is refused with a clear hint' {
        G $script:E.Data @('branch', 'wip/existing')
        $r = Invoke-New $script:E @{ Branch = 'wip/existing' }
        $r.Error | Should -BeNullOrEmpty
        (G $r.Result.Path @('rev-parse', '--abbrev-ref', 'HEAD')) | Should -Be 'wip/existing'
        $again = Invoke-New $script:E @{ Branch = 'wip/existing'; Ticket = 't1597' }
        $again.Error | Should -Match 'Goal:.*\nProblem: git worktree add failed'
        $again.Error | Should -Match 'checked out in another worktree'
        Test-Path (Join-Path (Join-Path $script:E.Scratch 'devops-worker') 't1597') | Should -BeFalse -Because 'a failed add leaves no empty ticket folder'
    }
    It 'refuses and creates NOTHING when free disk is under the threshold (the alarm threshold by default)' {
        $r = Invoke-New $script:E -Free 40
        $r.Error | Should -Match 'only 40 GB free, under the 100 GB threshold'
        Test-Path (Join-Path $script:E.Scratch 'devops-worker') | Should -BeFalse
        (G $script:E.Data @('worktree', 'list', '--porcelain')) -join "`n" | Should -Not -Match 'devops-worker'
    }
    It 'the threshold boundary: exactly the threshold is allowed; -MinFreeGB is honoured' {
        (Invoke-New $script:E -Free 100).Error | Should -BeNullOrEmpty
        $e2 = New-Env
        try { (Invoke-New $e2 @{ MinFreeGB = 600 } -Free 500).Error | Should -Match 'under the 600 GB threshold' } finally { Remove-Item $e2.Base -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'an unreadable free-space figure refuses (fail closed)' {
        $r = Invoke-New $script:E @{ GetFreeGB = { throw 'no drive' } }
        $r.Error | Should -Match 'free disk space could not be read'
        Test-Path (Join-Path $script:E.Scratch 'devops-worker') | Should -BeFalse
    }
    It 'refuses a role, ticket or branch that could escape the scratch layout' {
        foreach ($bad in @(@{ Role = '..' }, @{ Role = 'a/b' }, @{ Role = 'A B' }, @{ Ticket = '..\x' }, @{ Ticket = '1596' }, @{ Ticket = 't1596/x' }, @{ Branch = '..\evil' }, @{ Branch = 'a..b' }, @{ Branch = '-rf' })) {
            $r = Invoke-New $script:E $bad
            $r.Error | Should -Match 'Goal:' -Because ($bad.Values -join ',')
            $r.Result | Should -BeNullOrEmpty
        }
        Get-ChildItem -LiteralPath $script:E.Scratch -Force | Should -BeNullOrEmpty
    }
    It 'refuses an existing target, and a data repo that is not a git repo' {
        (Invoke-New $script:E).Error | Should -BeNullOrEmpty
        (Invoke-New $script:E @{ Branch = 'wip/other' }).Error | Should -Match 'already exists'
        $plain = Join-Path $script:E.Base 'plain'; New-Item -ItemType Directory $plain | Out-Null
        (Invoke-New $script:E @{ DataRepo = $plain; Ticket = 't1' }).Error | Should -Match 'is not a git repo'
    }
}

Describe 'Remove-ScratchDataWorktree' {
    BeforeEach { $script:E = New-Env; $script:Made = (Invoke-New $script:E).Result }
    AfterEach {
        & git -C $script:E.Data worktree prune 2>$null
        Remove-Item -LiteralPath $script:E.Base -Recurse -Force -ErrorAction SilentlyContinue
    }
    It 'removes a clean worktree and the empty ticket folder; the data repo and the role folder stay' {
        & $script:Rem -Role 'devops-worker' -Ticket 't1596' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch 6>$null
        Test-Path $script:Made.Path | Should -BeFalse
        Test-Path (Split-Path $script:Made.Path -Parent) | Should -BeFalse
        Test-Path (Join-Path $script:E.Data 'taxonomy.json') | Should -BeTrue
        Test-Path (Join-Path $script:E.Scratch 'devops-worker') | Should -BeTrue
        (G $script:E.Data @('branch', '--list', 'wip/t1596-x')) | Should -Match 'wip/t1596-x' -Because 'the branch is kept unless -DeleteBranch is given'
    }
    It '-DeleteBranch deletes a merged branch (the safe delete)' {
        & $script:Rem -Role 'devops-worker' -Ticket 't1596' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch -DeleteBranch 6>$null
        (G $script:E.Data @('branch', '--list', 'wip/t1596-x')) | Should -BeNullOrEmpty
    }
    It 'the ticket folder is removed only when empty: anything else in it stays' {
        $note = Join-Path (Split-Path $script:Made.Path -Parent) 'notes.txt'
        Set-Content $note 'keep me'
        & $script:Rem -Role 'devops-worker' -Ticket 't1596' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch 6>$null
        Test-Path $script:Made.Path | Should -BeFalse
        Test-Path $note | Should -BeTrue
    }
    It 'never forces: a dirty worktree is refused and kept, with the next step named' {
        Set-Content (Join-Path $script:Made.Path 'taxonomy.json') '{"changed":true}'
        $err = $null
        try { & $script:Rem -Role 'devops-worker' -Ticket 't1596' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch 6>$null } catch { $err = $_.Exception.Message }
        $err | Should -Match 'git worktree remove refused'
        $err | Should -Match 'never forces'
        Test-Path (Join-Path $script:Made.Path 'taxonomy.json') | Should -BeTrue
        (Get-Content -Raw (Join-Path $script:Made.Path 'taxonomy.json')) | Should -Match 'changed'
    }
    It 'refuses a plain folder that is not a registered worktree (never deletes a copy)' {
        $plain = Join-Path (Join-Path (Join-Path $script:E.Scratch 'devops-worker') 't9') 'data'
        New-Item -ItemType Directory -Path $plain -Force | Out-Null; Set-Content (Join-Path $plain 'x.txt') 'x'
        $err = $null
        try { & $script:Rem -Role 'devops-worker' -Ticket 't9' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch 6>$null } catch { $err = $_.Exception.Message }
        $err | Should -Match 'not a registered worktree'
        Test-Path (Join-Path $plain 'x.txt') | Should -BeTrue
    }
    It 'refuses a missing target and a bad role/ticket; -DeleteBranch uses the safe delete and keeps an unmerged branch with a warning' {
        { & $script:Rem -Role 'devops-worker' -Ticket 't404' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch } | Should -Throw '*does not exist*'
        { & $script:Rem -Role '..' -Ticket 't1' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch } | Should -Throw '*not a plain lowercase slug*'
        Set-Content (Join-Path $script:Made.Path 'new.txt') 'n'
        G $script:Made.Path @('add', '-A'); G $script:Made.Path @('commit', '-q', '-m', 'unmerged work')
        $w = $null
        & $script:Rem -Role 'devops-worker' -Ticket 't1596' -DataRepo $script:E.Data -ScratchRoot $script:E.Scratch -DeleteBranch -WarningVariable w -WarningAction SilentlyContinue 6>$null
        "$w" | Should -Match 'was kept'
        (G $script:E.Data @('branch', '--list', 'wip/t1596-x')) | Should -Match 'wip/t1596-x' -Because 'unmerged work is never deleted'
    }
}

AfterAll {
    Exit-IsolatedDataRoot
}
