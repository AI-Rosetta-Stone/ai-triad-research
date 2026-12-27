# t/1593: operations/devops/scheduled/disk-alarm.ps1, with a stub drive, a stub folder scan and a stub chat endpoint. Nothing here touches the real disk
# state, the daemon or the real scan roots (the folder-size test uses a temp tree).
# Run (Pester 5.7.1 only: Pester 6.x fails every test, t/859; CI pins it): Import-Module Pester -RequiredVersion 5.7.1; Invoke-Pester -Path tests/DiskAlarm.Tests.ps1

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: never the real data root
    $null = Enter-IsolatedDataRoot
    . (Join-Path $PSScriptRoot 'LocalAppDataIsolation.Helpers.ps1')
    Enter-IsolatedLocalAppData   # t/2956: wrapper start markers must not reach the real logs
    $script:Script = (Resolve-Path (Join-Path $PSScriptRoot '../operations/devops/scheduled/disk-alarm.ps1')).Path
    . $script:Script
    function script:New-Env {
        $d = Join-Path ([IO.Path]::GetTempPath()) ('t1593-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $d | Out-Null
        [pscustomobject]@{ Dir = $d; Log = (Join-Path $d 'a.log'); State = (Join-Path $d 's.json') }
    }
    # Runs the alarm with $FreeGB free; $Sent collects { to, body }; $PingOk false makes the stub chat return no ping.
    function script:Invoke-Alarm {
        param($E, [double]$FreeGB, [bool]$PingOk = $true, $Folders = $null, [double]$Threshold = 100)
        $script:Sent = [System.Collections.Generic.List[object]]::new()
        $fb = [long]($FreeGB * 1GB); $tb = [long](1000 * 1GB)
        $drive = { param($d) @{ FreeBytes = $fb; TotalBytes = $tb } }.GetNewClosure()
        $f = if ($Folders) { $Folders } else { [pscustomobject]@{ Top = @([pscustomobject]@{ Path = 'C:\tmp\big'; GB = 50.5 }); Unscanned = @(); Skipped = 0; Missing = @() } }
        $folders = { param($r, $b) $f }.GetNewClosure()
        $ok = $PingOk; $list = $script:Sent
        $send = { param($to, $body) $list.Add([pscustomobject]@{ To = $to; Body = $body }); if ($ok) { '{"ping":"p/1#1"}' } else { '' } }.GetNewClosure()
        Invoke-DiskAlarm -Drive 'C' -ThresholdGB $Threshold -WorseByGB 10 -ScanBudgetSeconds 5 -Repo 'C:\nope\repo' -LogPath $E.Log -StatePath $E.State -GetDrive $drive -GetFolders $folders -Send $send | Out-Null
    }
    $script:LinkType = if ($IsWindows) { 'Junction' } else { 'SymbolicLink' }
    $script:LogText = { param($E) Get-Content -Raw -LiteralPath $E.Log }
}

AfterAll { Exit-IsolatedLocalAppData; Exit-IsolatedDataRoot }

Describe 'Get-DiskAlarmAction (the state-change rule)' {
    It '<Name>' -ForEach @(
        @{ Name = 'ok with no state is quiet'; Free = 150; Prev = $null; Want = 'quiet-ok' }
        @{ Name = 'low with no state pings'; Free = 90; Prev = $null; Want = 'ping' }
        @{ Name = 'low after ok pings'; Free = 90; Prev = @{ state = 'ok'; freeGB = 150 }; Want = 'ping' }
        @{ Name = 'low after an ok at 105 GB pings (the ok state is read)'; Free = 99; Prev = @{ state = 'ok'; freeGB = 105 }; Want = 'ping' }
        @{ Name = 'low and 5 GB worse is quiet'; Free = 85; Prev = @{ state = 'low'; freeGB = 90 }; Want = 'quiet-low' }
        @{ Name = 'low and exactly 10 GB worse pings'; Free = 80; Prev = @{ state = 'low'; freeGB = 90 }; Want = 'ping' }
        @{ Name = 'low and better is quiet'; Free = 95; Prev = @{ state = 'low'; freeGB = 90 }; Want = 'quiet-low' }
        @{ Name = 'back over the threshold records ok'; Free = 120; Prev = @{ state = 'low'; freeGB = 90 }; Want = 'record-ok' }
        @{ Name = 'exactly the threshold is ok'; Free = 100; Prev = $null; Want = 'quiet-ok' }
        @{ Name = 'just under the threshold is low'; Free = 99.9; Prev = $null; Want = 'ping' }
    ) {
        Get-DiskAlarmAction -FreeGB $Free -ThresholdGB 100 -WorseByGB 10 -Previous $(if ($Prev) { [pscustomobject]$Prev }) | Should -Be $Want
    }
}

Describe 'Invoke-DiskAlarm' {
    BeforeEach { $script:E = New-Env }
    AfterEach { Remove-Item -LiteralPath $script:E.Dir -Recurse -Force -ErrorAction SilentlyContinue }

    It 'above the threshold: no ping, no state' {
        Invoke-Alarm $script:E 150
        $script:Sent.Count | Should -Be 0
        Test-Path $script:E.State | Should -BeFalse
    }
    It 'below the threshold: pings the TL and the DevOps Lead with free GB, percent used and the top folders, then records low' {
        Invoke-Alarm $script:E 90
        $script:Sent.Count | Should -Be 2
        ($script:Sent.To | Sort-Object) -join ',' | Should -Be 'ad4e628f-977f-474e-ae78-f0600f1b1066,cad2074a-520d-414b-a665-d505a9d24de5'
        $script:Sent[0].Body | Should -Match '90 GB free \(91 % used\)|90 GB free \(91% used\)'
        $script:Sent[0].Body | Should -Match 'C:\\tmp\\big'
        (Get-Content -Raw $script:E.State | ConvertFrom-Json).state | Should -Be 'low'
    }
    It 'a second run at about the same free space does not ping again and logs a WARN' {
        Invoke-Alarm $script:E 90
        Invoke-Alarm $script:E 86
        $script:Sent.Count | Should -Be 0
        & $script:LogText $script:E | Should -Match 'WARN: C: still low'
    }
    It 'a run 10 GB worse pings again' {
        Invoke-Alarm $script:E 90
        Invoke-Alarm $script:E 79
        $script:Sent.Count | Should -Be 2
    }
    It 'recovery records ok without pinging, and the next dip pings again' {
        Invoke-Alarm $script:E 90
        Invoke-Alarm $script:E 130
        $script:Sent.Count | Should -Be 0
        (Get-Content -Raw $script:E.State | ConvertFrom-Json).state | Should -Be 'ok'
        Invoke-Alarm $script:E 90
        $script:Sent.Count | Should -Be 2
    }
    It 'an unconfirmed ping does not record the state, WARNs, and the next run retries' {
        Invoke-Alarm $script:E 90 -PingOk $false
        Test-Path $script:E.State | Should -BeFalse
        & $script:LogText $script:E | Should -Match 'WARN: .*NOT recorded|state NOT recorded'
        Invoke-Alarm $script:E 90
        $script:Sent.Count | Should -Be 2
    }
    It 'a scan that hit its time budget is a WARN in the log and in the ping, never silent' {
        $f = [pscustomobject]@{ Top = @(); Unscanned = @('C:\tmp\x', 'C:\tmp\y'); Skipped = 0; Missing = @() }
        Invoke-Alarm $script:E 90 -Folders $f
        & $script:LogText $script:E | Should -Match 'WARN: scan time budget'
        $script:Sent[0].Body | Should -Match 'scan budget reached; 2 folder\(s\) not fully sized'
    }
    It 'unreadable folders are a WARN in the log and in the ping' {
        $f = [pscustomobject]@{ Top = @(); Unscanned = @(); Skipped = 3; Missing = @() }
        Invoke-Alarm $script:E 90 -Folders $f
        & $script:LogText $script:E | Should -Match 'WARN: 3 folder\(s\) unreadable'
        $script:Sent[0].Body | Should -Match '3 folder\(s\) were unreadable'
    }
    It 'a corrupt state file WARNs and pings as if there was no state' {
        Set-Content -LiteralPath $script:E.State -Value '{not json'
        Invoke-Alarm $script:E 90
        & $script:LogText $script:E | Should -Match 'WARN: state file .* unreadable'
        $script:Sent.Count | Should -Be 2
    }
    It 'the threshold parameter is honoured' {
        Invoke-Alarm $script:E 150 -Threshold 200
        $script:Sent.Count | Should -Be 2
    }
}

Describe 'Get-FolderBytes / Get-TopFolders' {
    It 'sizes a temp tree, orders folders largest first, and reports a missing root' {
        $root = Join-Path ([IO.Path]::GetTempPath()) ('t1593-tree-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            New-Item -ItemType Directory -Path (Join-Path $root 'small'), (Join-Path $root 'big/sub') -Force | Out-Null
            [IO.File]::WriteAllBytes((Join-Path $root 'small/a.bin'), [byte[]]::new(1000))
            [IO.File]::WriteAllBytes((Join-Path $root 'big/sub/b.bin'), [byte[]]::new(5000))
            (Get-FolderBytes -Path (Join-Path $root 'big') -Deadline ([datetime]::UtcNow.AddMinutes(1))).Bytes | Should -Be 5000
            $t = Get-TopFolders -Roots @($root, (Join-Path $root 'absent')) -BudgetSeconds 30
            $t.Top[0].Path | Should -BeLike '*big'
            $t.Missing.Count | Should -Be 1
            $t.Unscanned.Count | Should -Be 0
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a deadline already past marks the scan partial instead of passing silently' {
        $root = Join-Path ([IO.Path]::GetTempPath()) ('t1593-late-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            New-Item -ItemType Directory -Path (Join-Path $root 'a') -Force | Out-Null
            (Get-FolderBytes -Path (Join-Path $root 'a') -Deadline ([datetime]::UtcNow.AddMinutes(-1))).Partial | Should -BeTrue
            (Get-TopFolders -Roots @($root) -BudgetSeconds -1).Unscanned.Count | Should -Be 1
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'does not follow a junction out of the tree' {
        $root = Join-Path ([IO.Path]::GetTempPath()) ('t1593-junc-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $outside = Join-Path ([IO.Path]::GetTempPath()) ('t1593-out-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            New-Item -ItemType Directory -Path (Join-Path $root 'a'), $outside -Force | Out-Null
            [IO.File]::WriteAllBytes((Join-Path $outside 'big.bin'), [byte[]]::new(9000))
            New-Item -ItemType $script:LinkType -Path (Join-Path $root 'a/link') -Target $outside | Out-Null
            (Get-FolderBytes -Path (Join-Path $root 'a') -Deadline ([datetime]::UtcNow.AddMinutes(1))).Bytes | Should -Be 0
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $outside -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'Invoke-DiskAlarm: cases where a full disk must not go unreported (Quality p/262#27)' {
    BeforeEach { $script:E = New-Env }
    AfterEach { Remove-Item -LiteralPath $script:E.Dir -Recurse -Force -ErrorAction SilentlyContinue }

    It 'state is NOT recorded when only one of the two pings is confirmed' {
        $list = [System.Collections.Generic.List[string]]::new()
        $send = { param($to, $body) $list.Add($to); if ($list.Count -eq 1) { '{"ping":"p/1#1"}' } else { '' } }.GetNewClosure()
        $fb = [long](90 * 1GB); $tb = [long](1000 * 1GB)
        Invoke-DiskAlarm -ThresholdGB 100 -WorseByGB 10 -Repo 'C:\nope' -LogPath $script:E.Log -StatePath $script:E.State -GetDrive { param($d) @{ FreeBytes = $fb; TotalBytes = $tb } }.GetNewClosure() -GetFolders { param($r, $b) [pscustomobject]@{ Top = @(); Unscanned = @(); Skipped = 0; Missing = @() } } -Send $send | Out-Null
        Test-Path $script:E.State | Should -BeFalse
        & $script:LogText $script:E | Should -Match 'only 1 of 2 pings confirmed'
    }
    It 'a ping is confirmed only when the daemon answered with a ping id' {
        foreach ($answer in @('{"error":{"code":"x"}}', 'ok', '{}')) {
            Remove-Item -LiteralPath $script:E.State -ErrorAction SilentlyContinue
            $fb = [long](90 * 1GB); $tb = [long](1000 * 1GB); $a = $answer
            Invoke-DiskAlarm -ThresholdGB 100 -WorseByGB 10 -Repo 'C:\nope' -LogPath $script:E.Log -StatePath $script:E.State -GetDrive { param($d) @{ FreeBytes = $fb; TotalBytes = $tb } }.GetNewClosure() -GetFolders { param($r, $b) [pscustomobject]@{ Top = @(); Unscanned = @(); Skipped = 0; Missing = @() } } -Send { param($to, $body) $a }.GetNewClosure() | Out-Null
            Test-Path $script:E.State | Should -BeFalse -Because "an answer of $answer is not a confirmed ping"
        }
    }
    It 'a scan that throws is a WARN, and the ping still goes out saying there is no folder list' {
        $list = [System.Collections.Generic.List[string]]::new(); $bodies = [System.Collections.Generic.List[string]]::new()
        $send = { param($to, $body) $list.Add($to); $bodies.Add($body); '{"ping":"p/1#1"}' }.GetNewClosure()
        $fb = [long](90 * 1GB); $tb = [long](1000 * 1GB)
        Invoke-DiskAlarm -ThresholdGB 100 -WorseByGB 10 -Repo 'C:\nope' -LogPath $script:E.Log -StatePath $script:E.State -GetDrive { param($d) @{ FreeBytes = $fb; TotalBytes = $tb } }.GetNewClosure() -GetFolders { param($r, $b) throw 'scan boom' } -Send $send | Out-Null
        $list.Count | Should -Be 2
        $bodies[0] | Should -Match 'no folder list'
        & $script:LogText $script:E | Should -Match 'WARN: the folder scan failed \(scan boom\)'
        (Get-Content -Raw $script:E.State | ConvertFrom-Json).state | Should -Be 'low'
    }
}

Describe 'Invoke-DiskAlarmSafe: a dead alarm is not silent (Lead review of #6330)' {
    BeforeEach { $script:E = New-Env }
    AfterEach { Remove-Item -LiteralPath $script:E.Dir -Recurse -Force -ErrorAction SilentlyContinue }
    # A drive read that throws. $Answer is what the stub chat returns.
    function script:Invoke-Dead {
        param($E, [string]$Today = '2026-12-08', [string]$Answer = '{"ping":"p/1#1"}')
        $script:Pings = [System.Collections.Generic.List[object]]::new(); $pl = $script:Pings; $a = $Answer
        $send = { param($to, $body) $pl.Add([pscustomobject]@{ To = $to; Body = $body }); $a }.GetNewClosure()
        Invoke-DiskAlarmSafe -ThresholdGB 100 -Repo 'C:\nope' -LogPath $E.Log -StatePath $E.State -GetDrive { param($d) throw 'drive boom' } -Send $send -Today $Today
    }
    It 'an exception logs ERROR, pings the DevOps Lead (only) with the cause, exits 1' {
        (Invoke-Dead $script:E) | Should -Be 1
        $script:Pings.Count | Should -Be 1
        $script:Pings[0].To | Should -Be 'cad2074a-520d-414b-a665-d505a9d24de5'
        $script:Pings[0].Body | Should -Match 'drive boom'
        & $script:LogText $script:E | Should -Match 'ERROR: drive boom'
    }
    It 'the same day does not ping twice; the next day pings again' {
        Invoke-Dead $script:E | Out-Null
        Invoke-Dead $script:E | Out-Null
        $script:Pings.Count | Should -Be 0
        & $script:LogText $script:E | Should -Match 'already reported'
        Invoke-Dead $script:E -Today '2026-12-09' | Out-Null
        $script:Pings.Count | Should -Be 1
    }
    It 'an unconfirmed failure ping is not recorded, so the next run retries' {
        Invoke-Dead $script:E -Answer '' | Out-Null
        Test-Path "$($script:E.State).failure" | Should -BeFalse
        Invoke-Dead $script:E | Out-Null
        $script:Pings.Count | Should -Be 1
    }
    It 'a failing chat endpoint does not throw out of the handler' {
        $send = { param($to, $body) throw 'chat down' }
        { Invoke-DiskAlarmSafe -Repo 'C:\nope' -LogPath $script:E.Log -StatePath $script:E.State -GetDrive { param($d) throw 'drive boom' } -Send $send -Today '2026-12-08' } | Should -Not -Throw
        & $script:LogText $script:E | Should -Match 'WARN: failure ping failed \(chat down\)'
    }
    It 'a healthy run is passed through unchanged (exit 0, no failure ping)' {
        $fb = [long](150 * 1GB); $tb = [long](1000 * 1GB)
        $script:Pings = [System.Collections.Generic.List[object]]::new()
        (Invoke-DiskAlarmSafe -Repo 'C:\nope' -LogPath $script:E.Log -StatePath $script:E.State -GetDrive { param($d) @{ FreeBytes = $fb; TotalBytes = $tb } }.GetNewClosure() -GetFolders { param($r, $b) $null } -Send { param($to, $body) 'x' }) | Should -Be 0
        $script:Pings.Count | Should -Be 0
    }
}

Describe 'Get-TopFolders: roots (Quality p/262#27)' {
    It 'a junction child of a root is not followed or listed' {
        $root = Join-Path ([IO.Path]::GetTempPath()) ('t1593-rj-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        $outside = Join-Path ([IO.Path]::GetTempPath()) ('t1593-ro-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            New-Item -ItemType Directory -Path (Join-Path $root 'real'), $outside -Force | Out-Null
            [IO.File]::WriteAllBytes((Join-Path $outside 'big.bin'), [byte[]]::new(9000))
            New-Item -ItemType $script:LinkType -Path (Join-Path $root 'link') -Target $outside | Out-Null
            $t = Get-TopFolders -Roots @($root) -BudgetSeconds 30
            ($t.Top.Path -join ';') | Should -Not -Match 'link'
            ($t.Top.Path -join ';') | Should -Match 'real'
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $outside -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'a budget already spent lists every child as unscanned (the outer deadline), none as partial' {
        $root = Join-Path ([IO.Path]::GetTempPath()) ('t1593-od-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            New-Item -ItemType Directory -Path (Join-Path $root 'a'), (Join-Path $root 'b') -Force | Out-Null
            $t = Get-TopFolders -Roots @($root) -BudgetSeconds -1
            $t.Unscanned.Count | Should -Be 2
            ($t.Unscanned -join ';') | Should -Not -Match 'partial'
            $t.Top.Count | Should -Be 0
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
    It 'an unreadable folder is counted in Skipped, never silent' {
        (Get-FolderBytes -Path (Join-Path ([IO.Path]::GetTempPath()) ('t1593-absent-' + [guid]::NewGuid().ToString('N'))) -Deadline ([datetime]::UtcNow.AddMinutes(1))).Skipped | Should -Be 1
    }
    It 'a big loose file directly in a root is counted' {
        $root = Join-Path ([IO.Path]::GetTempPath()) ('t1593-lf-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        try {
            New-Item -ItemType Directory -Path (Join-Path $root 'sub') -Force | Out-Null
            [IO.File]::WriteAllBytes((Join-Path $root 'huge.bin'), [byte[]]::new(70000))
            [IO.File]::WriteAllBytes((Join-Path $root 'sub/a.bin'), [byte[]]::new(10))
            $t = Get-TopFolders -Roots @($root) -BudgetSeconds 30
            $t.Top[0].Path | Should -BeLike '*(loose files in this folder)'
            $t.Top[0].Bytes | Should -Be 70000
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue }
    }
}

Describe 'dot-sourcing and path defaults without LOCALAPPDATA (the Linux CI runner, #6330)' {
    It 'dot-sourcing works with LOCALAPPDATA unset (param defaults must not call Join-Path on a null)' {
        $out = & pwsh -NoProfile -Command "Remove-Item Env:LOCALAPPDATA -ErrorAction SilentlyContinue; . '$script:Script'; 'LOADED ' + (Get-Command Invoke-DiskAlarm).Name" 2>&1 | Out-String
        $out | Should -Match 'LOADED Invoke-DiskAlarm'
        $out | Should -Not -Match 'Cannot bind argument'
    }
    It 'Resolve-DiskAlarmPaths: LOCALAPPDATA when set; otherwise the temp folder with a WARN; explicit paths win and need no base' {
        $saved = $env:LOCALAPPDATA
        try {
            $env:LOCALAPPDATA = Join-Path ([IO.Path]::GetTempPath()) 'la-test'
            $p = Resolve-DiskAlarmPaths -LogPath '' -StatePath ''
            $p.LogPath | Should -BeLike (Join-Path $env:LOCALAPPDATA 'aitriad*disk-alarm.log')
            $p.StatePath | Should -BeLike '*disk-alarm.state.json'
            Remove-Item Env:LOCALAPPDATA
            $w = $null
            $p2 = Resolve-DiskAlarmPaths -LogPath '' -StatePath '' -WarningVariable w -WarningAction SilentlyContinue
            $p2.LogPath | Should -BeLike (Join-Path ([IO.Path]::GetTempPath()) 'aitriad*disk-alarm.log')
            "$w" | Should -Match 'LOCALAPPDATA is not set'
            $w2 = $null
            $p3 = Resolve-DiskAlarmPaths -LogPath 'x.log' -StatePath 'y.json' -WarningVariable w2 -WarningAction SilentlyContinue
            @($p3.LogPath, $p3.StatePath) | Should -Be @('x.log', 'y.json')
            "$w2" | Should -BeNullOrEmpty
        } finally { if ($null -ne $saved) { $env:LOCALAPPDATA = $saved } }
    }
}

Describe 'Get-DiskScanRoots on any host (the Linux CI failure of #6330: Split-Path on a drive-qualified path)' {
    It 'a Windows-style repo path builds the roots on every host, with no exception' {
        $roots = @(Get-DiskScanRoots -Repo 'C:\nope\repo')
        $roots | Should -Contain 'C:\tmp'
        ($roots -join ';') | Should -Match 'ai-triad-data'
        ($roots -join ';') | Should -Match '\.worktrees'
    }
    It 'the parent of the repo is the folder that holds ai-triad-data, for both separators' {
        (@(Get-DiskScanRoots -Repo 'C:\a\b\repo') | Where-Object { $_ -match 'ai-triad-data' }) | Should -Match '^C:.a.b.ai-triad-data$'
        (@(Get-DiskScanRoots -Repo 'C:/a/b/repo/') | Where-Object { $_ -match 'ai-triad-data' }) | Should -Match '^C:.a.b.ai-triad-data$'
    }
    It 'a root that cannot be built is skipped with a warning and the others survive (empty repo)' {
        $w = $null
        $roots = @(Get-DiskScanRoots -Repo '' -WarningVariable w -WarningAction SilentlyContinue)
        $roots | Should -Contain 'C:\rs'
        ($roots -join ';') | Should -Not -Match 'ai-triad-data'
        "$w" | Should -Match 'skipped'
    }
    It 'Invoke-DiskAlarm logs the skipped root as a WARN and still sends the folder list (a repo with no parent)' {
        $E = New-Env
        try {
            $script:Sent = [System.Collections.Generic.List[object]]::new()
            $list = $script:Sent; $fb = [long](90 * 1GB); $tb = [long](1000 * 1GB)
            $seen = [System.Collections.Generic.List[object]]::new()
            $folders = { param($r, $b) $seen.Add($r); [pscustomobject]@{ Top = @([pscustomobject]@{ Path = 'C:\tmp\big'; GB = 50.5 }); Unscanned = @(); Skipped = 0; Missing = @() } }.GetNewClosure()
            Invoke-DiskAlarm -ThresholdGB 100 -WorseByGB 10 -Repo '' -LogPath $E.Log -StatePath $E.State -GetDrive { param($d) @{ FreeBytes = $fb; TotalBytes = $tb } }.GetNewClosure() -GetFolders $folders -Send { param($to, $body) $list.Add($body); '{"ping":"p/1#1"}' }.GetNewClosure() | Out-Null
            $script:Sent[0] | Should -Match 'C:\\tmp\\big'
            (Get-Content -Raw $E.Log) | Should -Match 'WARN: scan root .* skipped'
            $seen.Count | Should -Be 1
            @($seen[0]) | Should -Contain 'C:\tmp'
        } finally { Remove-Item $E.Dir -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
