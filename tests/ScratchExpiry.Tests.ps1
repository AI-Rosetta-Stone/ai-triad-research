# t/1595: operations/devops/scheduled/scratch-expiry.ps1. Every test works on a TEMP scratch root with injected clock, worktree list, chat and
# folder removal where the real one would be dangerous: nothing touches C:\tmp or the real repo.
# Run (Pester 5.7.1 only: Pester 6.x fails every test, t/859; CI pins it): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/ScratchExpiry.Tests.ps1

$script:Now = [datetime]::new(2026, 12, 8, 12, 0, 0, [DateTimeKind]::Utc)
$script:LinkType = if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }

BeforeAll {
    $script:Script = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled/scratch-expiry.ps1')).Path
    . $script:Script
    $script:Now = [datetime]::new(2026, 12, 8, 12, 0, 0, [DateTimeKind]::Utc)
    $script:LinkType = if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }
    # A freshly written test file always has a NEW creation time (it cannot be set on Linux), so tests that mean 'old' make the reader ignore creation.
    $script:OldReader = { param($Info) [datetime]::MinValue }
    $script:RealReader = $script:ReadCreationUtc
    $script:ReadCreationUtc = $script:OldReader
    function script:New-Scratch {
        $b = Join-Path ([IO.Path]::GetTempPath()) ('t1595-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $root = Join-Path $b 'tmp'; New-Item -ItemType Directory -Path $root -Force | Out-Null
        [pscustomobject]@{ Base = $b; Root = $root; Log = (Join-Path $b 'x.log'); State = (Join-Path $b 's.json') }
    }
    # A ticket folder <Root>\<role>\<ticket> with one file `daysOld` days old (relative to the fixed clock) and a role marker.
    function script:New-Ticket {
        param($S, [string]$Role = 'role-a', [string]$Ticket = 't100', [double]$DaysOld = 10, [byte[]]$Bytes = [byte[]]::new(100))
        $dir = Join-Path (Join-Path $S.Root $Role) $Ticket
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $dir 'data.bin'), $Bytes)
        $when = $script:Now.AddDays(-$DaysOld)
        (Get-Item (Join-Path $dir 'data.bin')).LastWriteTimeUtc = $when
        (Get-Item $dir).LastWriteTimeUtc = $when
        Set-Content -LiteralPath (Join-Path (Join-Path $S.Root $Role) '.scratch-role') -Value 'role'
        $dir
    }
    function script:Set-Keep {
        param([string]$Dir, [string]$Text, [double]$DaysOld = 10)
        Set-Content -LiteralPath (Join-Path $Dir 'KEEP') -Value $Text
        $when = $script:Now.AddDays(-$DaysOld)
        (Get-Item (Join-Path $Dir 'KEEP')).LastWriteTimeUtc = $when
        (Get-Item $Dir).LastWriteTimeUtc = $when
    }
    function script:Invoke-Expiry {
        param($S, [switch]$Remove, [switch]$Notify, [string[]]$Worktrees = @(), [bool]$WorktreesReadable = $true, [string]$Answer = '{"ping":"p/1#1"}', [int]$IdleDays = 3)
        $script:Pings = [System.Collections.Generic.List[object]]::new(); $pl = $script:Pings; $a = $Answer; $w = $Worktrees
        $script:Removed = [System.Collections.Generic.List[string]]::new(); $rl = $script:Removed
        $gw = if ($WorktreesReadable) { { param($r) $w }.GetNewClosure() } else { { param($r) throw 'git is gone' } }
        $send = { param($to, $body) $pl.Add([pscustomobject]@{ To = $to; Body = $body }); $a }.GetNewClosure()
        $rm = { param($p, $isLink) $rl.Add("$p|$isLink"); if ($isLink) { [IO.Directory]::Delete($p) } else { Remove-Item -LiteralPath $p -Recurse -Force } }.GetNewClosure()
        Invoke-ScratchExpiry -Root $S.Root -IdleDays $IdleDays -Remove:$Remove -Notify:$Notify -Repo 'C:\nope' -ScanBudgetSeconds 30 -LogPath $S.Log -StatePath $S.State -NowUtc $script:Now -GetWorktrees $gw -Send $send -RemoveFolder $rm
    }
    $script:LogText = { param($S) Get-Content -Raw -LiteralPath $S.Log }
}

Describe 'Get-ScratchAction (pure)' {
    BeforeAll {
        $script:Good = { param($o = @{}) $f = @{ UnderRoot = $true; IsWorktree = $false; NestedGit = @(); TreeError = $null; Partial = $false; Links = @(); NewestUtc = $script:Now.AddDays(-10); Keep = [pscustomobject]@{ Present = $false; Until = $null; Problem = $null }; KeepReportedBefore = $false }; foreach ($k in $o.Keys) { $f[$k] = $o[$k] }; [pscustomobject]$f }
        $script:Act = { param($o = @{}, [int]$Idle = 3) (Get-ScratchAction -F (& $script:Good $o) -NowUtc $script:Now -IdleDays $Idle).Action }
        $script:Keep = { param($until, $problem = $null) [pscustomobject]@{ Present = $true; Until = $until; Problem = $problem } }
    }
    It 'the one deletion case' { & $script:Act | Should -Be 'delete' }
    It '<Name> is not deleted' -ForEach @(
        @{ Name = 'outside the root'; O = @{ UnderRoot = $false } }
        @{ Name = 'a worktree'; O = @{ IsWorktree = $true } }
        @{ Name = 'a nested repo'; O = @{ NestedGit = @('x/.git') } }
        @{ Name = 'a scan error'; O = @{ TreeError = 'denied' } }
        @{ Name = 'a scan over budget'; O = @{ Partial = $true } }
        @{ Name = 'an unreadable newest time'; O = @{ NewestUtc = $null } }
        @{ Name = 'a folder holding a link'; O = @{ Links = @('x/link') } }
        @{ Name = 'a recent file'; O = @{ NewestUtc = $script:Now.AddDays(-2.9) } }
    ) { & $script:Act $O | Should -Not -Be 'delete' }
    It 'the age boundary: exactly 3 days is deleted, just under is kept; the idle-days parameter is honoured' {
        & $script:Act @{ NewestUtc = $script:Now.AddDays(-3) } | Should -Be 'delete'
        & $script:Act @{ NewestUtc = $script:Now.AddDays(-2.999) } | Should -Be 'keep'
        & $script:Act @{ NewestUtc = $script:Now.AddDays(-5) } 7 | Should -Be 'keep'
        & $script:Act @{ NewestUtc = $script:Now.AddDays(-8) } 7 | Should -Be 'delete'
    }
    It 'KEEP: a future until keeps; today keeps; no readable until keeps with a WARN; expired reports first and deletes only once reported' {
        & $script:Act @{ Keep = (& $script:Keep $script:Now.AddDays(5)) } | Should -Be 'keep'
        & $script:Act @{ Keep = (& $script:Keep $script:Now.Date) } | Should -Be 'keep'
        $noDate = Get-ScratchAction -F (& $script:Good @{ Keep = (& $script:Keep $null 'no readable until date') }) -NowUtc $script:Now -IdleDays 3
        $noDate.Action | Should -Be 'keep'; $noDate.Warn | Should -BeTrue
        & $script:Act @{ Keep = (& $script:Keep $script:Now.AddDays(-1)) } | Should -Be 'report-expired-keep'
        & $script:Act @{ Keep = (& $script:Keep $script:Now.AddDays(-1)); KeepReportedBefore = $true } | Should -Be 'delete'
    }
    It 'an active folder with an expired KEEP is simply active' { & $script:Act @{ NewestUtc = $script:Now.AddDays(-1); Keep = (& $script:Keep $script:Now.AddDays(-9)) } | Should -Be 'keep' }
}

Describe 'Test-RoleFolder / Read-KeepFile / Test-UnderRoot' {
    It 'role folder: marker, or no files and all children ticket-named; legacy otherwise' {
        Test-RoleFolder -ChildDirNames @('t1', 't22-x') -FileNames @() | Should -BeTrue
        Test-RoleFolder -ChildDirNames @('data') -FileNames @('.scratch-role') | Should -BeTrue
        Test-RoleFolder -ChildDirNames @('t1', 'data') -FileNames @() | Should -BeFalse
        Test-RoleFolder -ChildDirNames @('t1') -FileNames @('notes.txt') | Should -BeFalse
        Test-RoleFolder -ChildDirNames @() -FileNames @() | Should -BeFalse
        Test-RoleFolder -ChildDirNames @('1208') -FileNames @() | Should -BeFalse
    }
    It 'Read-KeepFile reads an until line, JSON, an unreadable date and the absence of a file' {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t1595-k-' + [guid]::NewGuid().ToString('N').Substring(0, 8)); New-Item -ItemType Directory -Path $d | Out-Null
        try {
            (Read-KeepFile -Folder $d).Present | Should -BeFalse
            Set-Content (Join-Path $d 'KEEP') "reason: x`nowner: y`nuntil: 2026-12-20"
            (Read-KeepFile -Folder $d).Until.ToString('yyyy-MM-dd') | Should -Be '2026-12-20'
            Remove-Item (Join-Path $d 'KEEP'); Set-Content (Join-Path $d 'KEEP.json') '{"reason":"x","until":"2027-01-02"}'
            (Read-KeepFile -Folder $d).Until.ToString('yyyy-MM-dd') | Should -Be '2027-01-02'
            Set-Content (Join-Path $d 'KEEP.json') '{"until":"soonish"}'
            $k = Read-KeepFile -Folder $d; $k.Present | Should -BeTrue; $k.Until | Should -BeNullOrEmpty; $k.Problem | Should -Match 'no readable until'
            Set-Content (Join-Path $d 'KEEP.json') 'until: 2026-13-45'
            (Read-KeepFile -Folder $d).Until | Should -BeNullOrEmpty
        } finally { Remove-Item $d -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'Test-UnderRoot is by real path: a sibling with the same prefix and ".." escapes are outside' {
        Test-UnderRoot -Path 'C:\tmp\role\t1' -Root 'C:\tmp' | Should -BeTrue
        Test-UnderRoot -Path 'C:\tmp2\role\t1' -Root 'C:\tmp' | Should -BeFalse
        Test-UnderRoot -Path 'C:\tmp\role\..\..\x' -Root 'C:\tmp' | Should -BeFalse
        Test-UnderRoot -Path 'C:\tmp' -Root 'C:\tmp' | Should -BeFalse
    }
}

Describe 'Invoke-ScratchExpiry on a temp root' {
    BeforeEach { $script:S = New-Scratch }
    AfterEach { Remove-Item -LiteralPath $script:S.Base -Recurse -Force -ErrorAction SilentlyContinue }

    It 'report-only (the default) lists the folder with its size and deletes nothing' {
        $d = New-Ticket $script:S -Bytes ([byte[]]::new(2048))
        $r = Invoke-Expiry $script:S
        @($r.WouldDelete).Count | Should -Be 1
        $r.WouldDelete[0].Path | Should -Be $d
        $r.WouldDelete[0].Bytes | Should -Be 2048
        Test-Path $d | Should -BeTrue
        $script:Removed.Count | Should -Be 0
        & $script:LogText $script:S | Should -Match 'mode=report-only'
        & $script:LogText $script:S | Should -Match 'WOULD delete .*t100'
    }
    It '-Remove deletes the idle folder and keeps the recent one and the role folder itself' {
        $old = New-Ticket $script:S -Ticket 't1' -DaysOld 10
        $new = New-Ticket $script:S -Ticket 't2' -DaysOld 1
        $r = Invoke-Expiry $script:S -Remove
        Test-Path $old | Should -BeFalse
        Test-Path $new | Should -BeTrue
        Test-Path (Split-Path $old -Parent) | Should -BeTrue -Because 'the role folder and its marker stay'
        @($r.Deleted).Count | Should -Be 1
        & $script:LogText $script:S | Should -Match 'mode=LIVE'
    }
    It 'a COPIED tree (old write times, NEW creation times) is kept; the same tree with old creation times is deleted (Security condition for -Remove)' {
        # The real reader needs a filesystem that reports a birth time (not WSL's /mnt/c, which falls back to the write time): probe, else skip.
        $probe = Join-Path $script:S.Base 'birth.probe'; [IO.File]::WriteAllText($probe, 'x'); [IO.File]::SetLastWriteTimeUtc($probe, [datetime]::UtcNow.AddDays(-10))
        if (([datetime]::UtcNow - [IO.FileInfo]::new($probe).CreationTimeUtc).TotalDays -gt 1) { Set-ItResult -Skipped -Because 'this filesystem does not report a birth time distinct from the write time'; return }
        $copy = New-Ticket $script:S -Ticket 'copied' -DaysOld 10
        $script:ReadCreationUtc = $script:RealReader
        try {
            $r = Invoke-Expiry $script:S -Remove
            Test-Path $copy | Should -BeTrue -Because 'the files were written 10 days ago by timestamp but created just now (a copy)'
            @($r.Deleted).Count | Should -Be 0
        } finally { $script:ReadCreationUtc = $script:OldReader }
        $r2 = Invoke-Expiry $script:S -Remove
        Test-Path $copy | Should -BeFalse -Because 'with creation times old as well, it is idle and is deleted'
    }
    It 'the creation time of the ticket FOLDER alone counts' {
        $a = New-Ticket $script:S -Ticket 'a' -DaysOld 10
        $script:NewCreation = $a
        $script:ReadCreationUtc = { param($Info) if ($Info.FullName -eq $script:NewCreation) { [datetime]::UtcNow } else { [datetime]::MinValue } }
        try { Invoke-Expiry $script:S -Remove | Out-Null; Test-Path $a | Should -BeTrue -Because 'the folder itself was created recently' } finally { $script:ReadCreationUtc = $script:OldReader }
    }
    It 'the creation time of a NESTED file alone counts' {
        $a = New-Ticket $script:S -Ticket 'a' -DaysOld 10
        New-Item -ItemType Directory -Path (Join-Path $a 'sub') | Out-Null
        [IO.File]::WriteAllText((Join-Path $a 'sub/n.txt'), 'x'); [IO.File]::SetLastWriteTimeUtc((Join-Path $a 'sub/n.txt'), $script:Now.AddDays(-10)); [IO.Directory]::SetLastWriteTimeUtc((Join-Path $a 'sub'), $script:Now.AddDays(-10)); [IO.Directory]::SetLastWriteTimeUtc($a, $script:Now.AddDays(-10))
        $script:NewCreation = (Get-Item -LiteralPath (Join-Path $a 'sub/n.txt')).FullName
        $script:ReadCreationUtc = { param($Info) if ($Info.FullName -eq $script:NewCreation) { [datetime]::UtcNow } else { [datetime]::MinValue } }
        try { Invoke-Expiry $script:S -Remove | Out-Null; Test-Path $a | Should -BeTrue -Because 'a nested file was created recently' } finally { $script:ReadCreationUtc = $script:OldReader }
    }
    It 'a KEEP file protects the folder (until in the future)' {
        $d = New-Ticket $script:S
        Set-Keep $d "reason: baseline`nowner: x`nuntil: 2026-12-20"
        Invoke-Expiry $script:S -Remove | Out-Null
        Test-Path $d | Should -BeTrue
    }
    It 'an expired KEEP is reported once (not deleted that run), then deleted on the next run; the TL is pinged once' {
        $d = New-Ticket $script:S
        Set-Keep $d 'until: 2026-12-01'
        $first = Invoke-Expiry $script:S -Remove -Notify
        Test-Path $d | Should -BeTrue
        @($first.ExpiredKeep).Count | Should -Be 1
        $script:Pings.Count | Should -Be 1
        $script:Pings[0].To | Should -Be 'ad4e628f-977f-474e-ae78-f0600f1b1066'
        $script:Pings[0].Body | Should -Match 'EXPIRED KEEP'
        $second = Invoke-Expiry $script:S -Remove -Notify
        Test-Path $d | Should -BeFalse
        $script:Pings.Count | Should -Be 0 -Because 'reported once'
        @($second.ExpiredKeep).Count | Should -Be 0
    }
    It 'an unconfirmed expired-KEEP report is not recorded: the folder stays and the report retries' {
        $d = New-Ticket $script:S
        Set-Keep $d 'until: 2026-12-01'
        Invoke-Expiry $script:S -Remove -Notify -Answer '' | Out-Null
        Invoke-Expiry $script:S -Remove -Notify -Answer '' | Out-Null
        Test-Path $d | Should -BeTrue
        $script:Pings.Count | Should -Be 1 -Because 'the second run retried the report'
        & $script:LogText $script:S | Should -Match 'WARN: the expired-KEEP report was not confirmed'
    }
    It 'a KEEP with no readable until date is honoured with a WARN' {
        $d = New-Ticket $script:S
        Set-Keep $d 'keep this please'
        Invoke-Expiry $script:S -Remove | Out-Null
        Test-Path $d | Should -BeTrue
        & $script:LogText $script:S | Should -Match 'WARN: skip .*KEEP file with no readable until date'
    }
    It 'a git worktree (a .git entry, or listed by git worktree list) is never deleted' {
        $a = New-Ticket $script:S -Ticket 't1'
        Set-Content (Join-Path $a '.git') 'gitdir: x'; [IO.File]::SetLastWriteTimeUtc((Join-Path $a '.git'), $script:Now.AddDays(-10)); [IO.Directory]::SetLastWriteTimeUtc($a, $script:Now.AddDays(-10))
        $b = New-Ticket $script:S -Ticket 't2'
        $c = New-Ticket $script:S -Ticket 't3'
        Invoke-Expiry $script:S -Remove -Worktrees @($b) | Out-Null
        & $script:LogText $script:S | Should -Match 'skip [^\r\n]*t1: is a git worktree' -Because 'a .git entry is named a worktree, not just a nested repo'
        Test-Path $a | Should -BeTrue; Test-Path $b | Should -BeTrue
        Test-Path $c | Should -BeFalse
    }
    It 'an unreadable worktree list deletes NOTHING (fail closed) and says so' {
        $d = New-Ticket $script:S
        Invoke-Expiry $script:S -Remove -WorktreesReadable $false | Out-Null
        Test-Path $d | Should -BeTrue
        & $script:LogText $script:S | Should -Match 'WARN: git worktree list could not be read.*NO folder is deleted'
    }
    It 'a folder holding a junction/symlink is skipped with a WARN and the link target is untouched' {
        $d = New-Ticket $script:S
        $outside = Join-Path $script:S.Base 'outside'; New-Item -ItemType Directory -Path $outside | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $outside 'precious.bin'), [byte[]]::new(50))
        New-Item -ItemType $script:LinkType -Path (Join-Path $d 'link') -Target $outside | Out-Null
        Invoke-Expiry $script:S -Remove | Out-Null
        Test-Path $d | Should -BeTrue
        Test-Path (Join-Path $outside 'precious.bin') | Should -BeTrue
        & $script:LogText $script:S | Should -Match 'WARN: skip .*holds a link or junction'
    }
    It 'a ticket folder that IS a link: only the link is removed, never the target, and only when idle' {
        $role = Join-Path $script:S.Root 'role-l'; New-Item -ItemType Directory -Path $role | Out-Null
        Set-Content (Join-Path $role '.scratch-role') 'role'
        $outside = Join-Path $script:S.Base 'target'; New-Item -ItemType Directory -Path $outside | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $outside 'precious.bin'), [byte[]]::new(50))
        $link = Join-Path $role 't9'
        New-Item -ItemType $script:LinkType -Path $link -Target $outside | Out-Null
        (Get-Item $link -Force).LastWriteTimeUtc = $script:Now.AddDays(-1)
        Invoke-Expiry $script:S -Remove | Out-Null
        Test-Path $link | Should -BeTrue -Because 'the link itself is recent'
        (Get-Item $link -Force).LastWriteTimeUtc = $script:Now.AddDays(-10)
        $script:ReadCreationUtc = { param($Info) if ($Info.FullName -eq $script:NewCreation) { [datetime]::UtcNow } else { [datetime]::MinValue } }; $script:NewCreation = (Get-Item $link -Force).FullName
        try { Invoke-Expiry $script:S -Remove | Out-Null; Test-Path $link | Should -BeTrue -Because 'the link was created recently (old write time, new creation time)' } finally { $script:ReadCreationUtc = $script:OldReader }
        Invoke-Expiry $script:S | Out-Null
        Test-Path $link | Should -BeTrue -Because 'report-only'
        Invoke-Expiry $script:S -Remove | Out-Null
        Test-Path $link | Should -BeFalse
        $script:Removed | Should -Contain "$link|True" -Because 'a link folder is removed as a link, never recursively'
        Test-Path (Join-Path $outside 'precious.bin') | Should -BeTrue -Because 'the target is never touched'
    }
    It 'a REAL link ticket folder, removed with the DEFAULT RemoveFolder (not injected): the link is gone, the target and its file remain' {
        $role = Join-Path $script:S.Root 'role-l'; New-Item -ItemType Directory -Path $role -Force | Out-Null
        Set-Content (Join-Path $role '.scratch-role') 'role'
        $outside = Join-Path $script:S.Base 'target'; New-Item -ItemType Directory -Path $outside -Force | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $outside 'precious.bin'), [byte[]]::new(50))
        $link = Join-Path $role 't9'
        New-Item -ItemType $script:LinkType -Path $link -Target $outside | Out-Null
        (Get-Item $link -Force).LastWriteTimeUtc = $script:Now.AddDays(-10)
        Invoke-ScratchExpiry -Root $script:S.Root -Remove -Repo 'C:\nope' -ScanBudgetSeconds 30 -LogPath $script:S.Log -StatePath $script:S.State -NowUtc $script:Now -GetWorktrees { param($r) @() } -Send { param($t, $b) '' } | Out-Null
        Test-Path -LiteralPath $link | Should -BeFalse -Because 'the link was idle and the default remover deletes it'
        Test-Path -LiteralPath (Join-Path $outside 'precious.bin') | Should -BeTrue -Because 'the target and its file are never touched (the default must not recurse through the link)'
        & $script:LogText $script:S | Should -Match 'deleted the link'
    }
    It 'a link ticket folder with an UNREADABLE worktree list is skipped, not deleted (fail closed)' {
        $role = Join-Path $script:S.Root 'role-l'; New-Item -ItemType Directory -Path $role -Force | Out-Null
        Set-Content (Join-Path $role '.scratch-role') 'role'
        $outside = Join-Path $script:S.Base 'target'; New-Item -ItemType Directory -Path $outside -Force | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $outside 'precious.bin'), [byte[]]::new(50))
        $link = Join-Path $role 't9'
        New-Item -ItemType $script:LinkType -Path $link -Target $outside | Out-Null
        (Get-Item $link -Force).LastWriteTimeUtc = $script:Now.AddDays(-10)
        $r = Invoke-Expiry $script:S -Remove -WorktreesReadable $false
        Test-Path -LiteralPath $link | Should -BeTrue
        @($r.Deleted).Count | Should -Be 0
        $script:Removed.Count | Should -Be 0
        & $script:LogText $script:S | Should -Match 'WARN: skip [^\r\n]*t9: a link, but the worktree list was unreadable; fail closed'
        Test-Path -LiteralPath (Join-Path $outside 'precious.bin') | Should -BeTrue
    }
    It 'legacy flat folders are reported to the TL with sizes, once per state change, and never deleted' {
        $flat = Join-Path $script:S.Root 'oldexp'; New-Item -ItemType Directory -Path (Join-Path $flat 'data') -Force | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $flat 'data/x.bin'), [byte[]]::new(4096))
        (Get-Item (Join-Path $flat 'data/x.bin')).LastWriteTimeUtc = $script:Now.AddDays(-30)
        $r = Invoke-Expiry $script:S -Remove -Notify
        Test-Path $flat | Should -BeTrue
        @($r.Legacy).Count | Should -Be 1
        $r.Legacy[0].Bytes | Should -Be 4096
        $script:Pings.Count | Should -Be 1
        $script:Pings[0].Body | Should -Match 'legacy flat folder'
        $script:Pings[0].Body | Should -Match 'oldexp'
        $script:Pings[0].Body | Should -Match '\d+\.\d\d GB .*oldexp' -Because 'the size is in the report'
        Invoke-Expiry $script:S -Remove -Notify | Out-Null
        $script:Pings.Count | Should -Be 0 -Because 'same set, not repeated'
        New-Item -ItemType Directory -Path (Join-Path $script:S.Root 'another') | Out-Null
        Invoke-Expiry $script:S -Notify | Out-Null
        $script:Pings.Count | Should -Be 1 -Because 'the set changed'
    }
    It 'nothing deeper or shallower than <root>\<role>\<ticket> is ever a deletion candidate' {
        $d = New-Ticket $script:S
        $deep = Join-Path $d 'sub/deeper'; New-Item -ItemType Directory -Path $deep -Force | Out-Null
        [IO.File]::WriteAllBytes((Join-Path $deep 'f.bin'), [byte[]]::new(10)); (Get-Item (Join-Path $deep 'f.bin')).LastWriteTimeUtc = $script:Now.AddDays(-20)
        $looseRoot = Join-Path $script:S.Root 'loose.txt'; Set-Content $looseRoot 'x'; (Get-Item $looseRoot).LastWriteTimeUtc = $script:Now.AddDays(-20)
        Invoke-Expiry $script:S -Remove | Out-Null
        $script:Removed | ForEach-Object { ($_ -split '[|]')[0] | Should -Be $d }
        Test-Path $looseRoot | Should -BeTrue
        Test-Path $script:S.Root | Should -BeTrue
    }
    It 'a missing root is a WARN, not an error; a corrupt state file WARNs' {
        $s2 = [pscustomobject]@{ Root = Join-Path $script:S.Base 'absent'; Log = $script:S.Log; State = $script:S.State }
        { Invoke-Expiry $s2 -Remove | Out-Null } | Should -Not -Throw
        & $script:LogText $script:S | Should -Match 'WARN: scratch root .* does not exist'
        Set-Content $script:S.State '{not json'
        New-Ticket $script:S -DaysOld 1 | Out-Null
        Invoke-Expiry $script:S | Out-Null
        & $script:LogText $script:S | Should -Match 'WARN: state file .* unreadable'
    }
    It 'a failing removal is a WARN and leaves the folder' {
        $d = New-Ticket $script:S
        $rm = { param($p, $isLink) throw 'in use' }
        Invoke-ScratchExpiry -Root $script:S.Root -Remove -Repo 'C:\nope' -LogPath $script:S.Log -StatePath $script:S.State -NowUtc $script:Now -GetWorktrees { param($r) @() } -Send { param($t, $b) '' } -RemoveFolder $rm | Out-Null
        Test-Path $d | Should -BeTrue
        & $script:LogText $script:S | Should -Match 'WARN: could not delete .*in use'
    }
}

Describe 'Invoke-ScratchExpirySafe and path resolution' {
    BeforeEach { $script:S = New-Scratch }
    AfterEach { Remove-Item -LiteralPath $script:S.Base -Recurse -Force -ErrorAction SilentlyContinue }
    It 'an exception logs ERROR, pings the TL (only) with the cause, exits 1; the same day does not ping twice; the next day does' {
        Mock Invoke-ScratchExpiry { throw 'boom' }
        $script:Pings = [System.Collections.Generic.List[object]]::new(); $pl = $script:Pings
        $send = { param($to, $body) $pl.Add([pscustomobject]@{ To = $to; Body = $body }); '{"ping":"p/1#1"}' }.GetNewClosure()
        $run = { param($day) Invoke-ScratchExpirySafe -Root $script:S.Root -Repo 'x' -LogPath $script:S.Log -StatePath $script:S.State -Send $send -Today $day }
        (& $run '2026-12-08') | Should -Be 1
        $script:Pings.Count | Should -Be 1
        $script:Pings[0].To | Should -Be 'ad4e628f-977f-474e-ae78-f0600f1b1066'
        $script:Pings[0].Body | Should -Match 'boom'
        & $script:LogText $script:S | Should -Match 'ERROR: boom'
        (& $run '2026-12-08') | Should -Be 1
        $script:Pings.Count | Should -Be 1 -Because 'once per day'
        & $script:LogText $script:S | Should -Match 'already reported today'
        (& $run '2026-12-09') | Should -Be 1
        $script:Pings.Count | Should -Be 2
    }
    It 'an unconfirmed failure ping is not recorded (retry); a throwing chat endpoint does not escape' {
        Mock Invoke-ScratchExpiry { throw 'boom' }
        $n = 0
        $send = { param($to, $body) $script:n2++; '' }
        Invoke-ScratchExpirySafe -Root $script:S.Root -Repo 'x' -LogPath $script:S.Log -StatePath $script:S.State -Send $send -Today '2026-12-08' | Should -Be 1
        Test-Path "$($script:S.State).failure" | Should -BeFalse
        { Invoke-ScratchExpirySafe -Root $script:S.Root -Repo 'x' -LogPath $script:S.Log -StatePath $script:S.State -Send { param($t, $b) throw 'chat down' } -Today '2026-12-08' } | Should -Not -Throw
        & $script:LogText $script:S | Should -Match 'WARN: failure ping failed \(chat down\)'
    }
    It 'a healthy run returns 0' {
        New-Ticket $script:S -DaysOld 1 | Out-Null
        Invoke-ScratchExpirySafe -Root $script:S.Root -Repo 'x' -LogPath $script:S.Log -StatePath $script:S.State -GetWorktrees { param($r) @() } -Send { param($t, $b) '' } -NowUtc $script:Now | Should -Be 0
    }
    It 'Resolve-ScratchPaths: LOCALAPPDATA when set, temp with a WARN when not, explicit paths win; dot-sourcing works without LOCALAPPDATA' {
        $saved = $env:LOCALAPPDATA
        try {
            $env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) 'la-t'
            (Resolve-ScratchPaths -LogPath '' -StatePath '').LogPath | Should -BeLike (Join-Path $env:LOCALAPPDATA 'aitriad*scratch-expiry.log')
            Remove-Item Env:LOCALAPPDATA
            $w = $null
            $p = Resolve-ScratchPaths -LogPath '' -StatePath '' -WarningVariable w -WarningAction SilentlyContinue
            $p.StatePath | Should -BeLike (Join-Path ([IO.Path]::GetTempPath()) 'aitriad*scratch-expiry.state.json')
            "$w" | Should -Match 'LOCALAPPDATA is not set'
            $q = Resolve-ScratchPaths -LogPath 'a.log' -StatePath 'b.json'
            @($q.LogPath, $q.StatePath) | Should -Be @('a.log', 'b.json')
        } finally { if ($null -ne $saved) { $env:LOCALAPPDATA = $saved } }
        $out = & pwsh -NoProfile -Command "Remove-Item Env:LOCALAPPDATA -ErrorAction SilentlyContinue; . '$script:Script'; 'LOADED'" 2>&1 | Out-String
        $out | Should -Match 'LOADED'
    }
}
