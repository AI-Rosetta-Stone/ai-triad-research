# t/1593: operations/devops/scheduled/disk-alarm.ps1, with a stub drive, a stub folder scan and a stub chat endpoint. Nothing here touches the real disk
# state, the daemon or the real scan roots (the folder-size test uses a temp tree).
# Run: Invoke-Pester -Path tests/DiskAlarm.Tests.ps1

BeforeAll {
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
    $script:LogText = { param($E) Get-Content -Raw -LiteralPath $E.Log }
}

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
            New-Item -ItemType Junction -Path (Join-Path $root 'a/link') -Target $outside | Out-Null
            (Get-FolderBytes -Path (Join-Path $root 'a') -Deadline ([datetime]::UtcNow.AddMinutes(1))).Bytes | Should -Be 0
        } finally { Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $outside -Recurse -Force -ErrorAction SilentlyContinue }
    }
}
