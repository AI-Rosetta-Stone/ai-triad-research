# Tag: ingestion (t/1453)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The PowerShell side of the JSON-lines bridges (t/1453#7): replies matched by echoed id (not order), UTF-16 text surviving the pipe (emoji round trip),
    restart once then halt, a stray id is a protocol fault. Runs against tests/fixtures/node-cli/mock-bridge.mjs (node); no real bridge, no model.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Mock = (Resolve-Path (Join-Path $PSScriptRoot 'fixtures' 'node-cli' 'mock-bridge.mjs')).Path
    $script:Node = (Get-Command node -ErrorAction SilentlyContinue)
    function script:EntityPass([string]$Mode = 'entity', [string]$Nfc = '0') {
        $env:MOCK_MODE = $Mode; $env:MOCK_NFC = $Nfc
        try {
            script:M { param($Node, $Mock, $Root) $s = Start-ClaimNodeCli -FilePath $Node -ArgumentList @($Mock) -TimeoutSeconds 20
                try { Invoke-ClaimEntityPass -Run (Get-ClaimEnrichRun -StoreRoot $Root -DocId 'doc-a') -Session $s -WarningAction SilentlyContinue } finally { Stop-ClaimNodeCli -Session $s } } @($script:Node.Source, $script:Mock, $script:Root)
        }
        finally { Remove-Item Env:MOCK_MODE, Env:MOCK_NFC -ErrorAction SilentlyContinue }
    }
    function script:EntityFault([string]$Fault) {
        $env:MOCK_FAULT = $Fault
        try { script:EntityPass } finally { Remove-Item Env:MOCK_FAULT -ErrorAction SilentlyContinue }
    }
    function script:Run([string]$Mode, [object[]]$Reqs, [int]$Timeout = 20, [string]$Marker = '') {
        $env:MOCK_MODE = $Mode; $env:MOCK_MARKER = $Marker
        try {
            script:M {
                param($Node, $Mock, $Reqs, $Timeout)
                $s = Start-ClaimNodeCli -FilePath $Node -ArgumentList @($Mock) -TimeoutSeconds $Timeout
                try { $r = Invoke-ClaimNodeCli -Session $s -Requests $Reqs; [pscustomobject]@{ Replies = $r; Restarts = $s.Restarts } }
                finally { Stop-ClaimNodeCli -Session $s }
            } @($script:Node.Source, $script:Mock, $Reqs, $Timeout) 3>$null
        }
        finally { Remove-Item Env:MOCK_MODE, Env:MOCK_MARKER -ErrorAction SilentlyContinue }
    }
}

Describe 'Claim node bridge client' -Tag 'ingestion' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
    It 'returns replies in request order, each matched to its id' {
        $r = script:Run 'echo' @(@{ id = 'a'; text = 'one' }, @{ id = 'b'; text = 'two' }, @{ id = 'c'; text = 'three' })
        @($r.Replies | ForEach-Object id) | Should -Be @('a', 'b', 'c')
        @($r.Replies | ForEach-Object echo) | Should -Be @('one', 'two', 'three')
        $r.Restarts | Should -Be 0
    }
    It 'skips a non-JSON stdout line (onnxruntime noise) and still returns the reply, without a restart' {
        $r = script:Run 'noise' @(@{ id = 'a'; text = 'one' })
        @($r.Replies | ForEach-Object echo) | Should -Be @('one')
        $r.Restarts | Should -Be 0
    }
    It 'answers a 40-request batch whose replies and stderr are far larger than a pipe buffer (no write/write deadlock)' {
        $reqs = @(1..40 | ForEach-Object { @{ id = "r$_"; text = ("t$_ " + ("z" * 60000)) } })
        $r = script:Run 'heavy' $reqs 30
        @($r.Replies).Count | Should -Be 40
        @($r.Replies | ForEach-Object { $_.echo.Substring(0, $_.echo.IndexOf(' ')) }) | Should -Be @(1..40 | ForEach-Object { "t$_" })
        $r.Restarts | Should -Be 0
    }
    It 'matches replies by id when the child answers a batch in reverse order' {
        $env:MOCK_BATCH = '3'
        try { $r = script:Run 'reverse' @(@{ id = 'a'; text = 'one' }, @{ id = 'b'; text = 'two' }, @{ id = 'c'; text = 'three' }) } finally { Remove-Item Env:MOCK_BATCH -ErrorAction SilentlyContinue }
        @($r.Replies | ForEach-Object id) | Should -Be @('a', 'b', 'c')
        @($r.Replies | ForEach-Object echo) | Should -Be @('one', 'two', 'three')
    }
    It 'carries UTF-16 text through the pipe: an emoji (two code units) and an accent give the same length as .NET sees' {
        $text = 'caf' + [char]0xE9 + ' ' + [char]::ConvertFromUtf32(0x1F600) + ' end'
        $r = script:Run 'echo' @(@{ id = 'd1'; text = $text })
        $r.Replies[0].echo | Should -BeExactly $text
        $r.Replies[0].text_length | Should -Be $text.Length      # JS length is UTF-16 units, as .NET's
        $text.Length | Should -Be 11
    }
    It 'restarts the child once when it dies and resends the unanswered request' {
        $marker = Join-Path $TestDrive 'died.marker'
        $r = script:Run 'die_once' @(@{ id = 'a'; text = 'x' }) 20 $marker
        $r.Restarts | Should -Be 1
        $r.Replies[0].id | Should -Be 'a'
    }
    It 'halts with a resumable error when the child fails twice' {
        { script:Run 'die_always' @(@{ id = 'a'; text = 'x' }) } | Should -Throw '*failed twice*exit code 3*'
    }
    It 'treats a silent child as a failure after the timeout (restart once, then halt)' {
        { script:Run 'slow' @(@{ id = 'a'; text = 'x' }) 2 } | Should -Throw '*failed twice*'
    }
    It 'a reply whose id nobody asked for is a protocol fault, not retried' {
        { script:Run 'unknown_id' @(@{ id = 'a'; text = 'x' }) } | Should -Throw '*no pending request*'
    }
    It 'resolves a bare command name to its full path (Windows npx.cmd by name fails relative to the working directory)' {
        $s = script:M { param($n) $x = Start-ClaimNodeCli -FilePath 'node' -ArgumentList @('-e', 'process.stdin.resume()'); try { $x.Spec.FilePath } finally { Stop-ClaimNodeCli -Session $x } } @($script:Node.Name)
        [System.IO.Path]::IsPathRooted($s) | Should -BeTrue
        { script:M { Start-ClaimNodeCli -FilePath 'definitely-not-a-command-xyz' } } | Should -Throw '*not on PATH*'
    }
    It 'the production launch uses an absolute script path and lib/ as the working directory' {
        $l = script:M { Get-ClaimBridgeLaunch -Bridge entities -DataPath 'C:/x/entities.json' -Statuses 'approved,proposed' }
        $l.FilePath | Should -Be 'npx.cmd'
        [System.IO.Path]::IsPathRooted($l.ArgumentList[1]) | Should -BeTrue
        $l.ArgumentList[1] | Should -Match '(?i)lib.entities.cli.ts$'
        $l.WorkingDirectory | Should -Match 'lib$'
        @($l.ArgumentList | Select-Object -Skip 2) | Should -Be @('--entities', 'C:/x/entities.json', '--statuses', 'approved,proposed')
        $t = script:M { Get-ClaimBridgeLaunch -Bridge translation -DataPath 'C:/d' }
        @($t.ArgumentList | Select-Object -Skip 2) | Should -Be @('--dictionary', 'C:/d')
    }
    It 'refuses duplicate or empty request ids before sending anything' {
        { script:Run 'echo' @(@{ id = 'a'; text = '1' }, @{ id = 'a'; text = '2' }) } | Should -Throw '*unique*'
    }
}

Describe 'E4 entity pass over the bridge' -Tag 'ingestion' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
    BeforeEach {
        $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $d = Join-Path $script:Root 'doc-a'; $r = Join-Path $d 'runs/run-1'; New-Item -ItemType Directory -Force -Path $r | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d 'current.json'), '{"run_id":"run-1"}'); [System.IO.File]::WriteAllText((Join-Path $r 'manifest.json'), '{"run_id":"run-1","doc_id":"doc-a","enrich_current":{}}')
        # an emoji before the second sentence shifts UTF-16 offsets by 2 relative to code points
        $script:Canon = 'Alpha Corp shipped Beta. ' + [char]::ConvertFromUtf32(0x1F600) + ' Later Alpha Corp left.'
        [System.IO.File]::WriteAllText((Join-Path $r 'canonical.txt'), $script:Canon)
        $s2 = $script:Canon.IndexOf(' Later') + 1
        $cl = @(@{ claim_id = 'doc-a@a#0'; evidence = @(@{ segment_id = 's1'; start = 0; end = 24 }) }, @{ claim_id = 'doc-a@b#0'; evidence = @(@{ segment_id = 's2'; start = $s2; end = $script:Canon.Length }) }, @{ claim_id = 'doc-a@c#0'; evidence = @(@{ segment_id = 's3'; start = $null; end = $null }) })
        [System.IO.File]::WriteAllText((Join-Path $r 'claims.jsonl'), ((($cl | ForEach-Object { $_ | ConvertTo-Json -Compress -Depth 6 }) -join "`n") + "`n"))
    }
    It 'maps each hit to the claims whose evidence span contains it, with UTF-16 offsets that index canonical.txt (emoji before the second span)' {
        $res = script:EntityPass
        $res.Hits | Should -Be 3
        @($res.Rows | ForEach-Object { "$($_.claim_id)|$($_.mention)|$($_.entity_id)" }) | Should -Be @('doc-a@a#0|Alpha Corp|ent-1', 'doc-a@a#0|Beta|ent-2', 'doc-a@b#0|Alpha Corp|ent-1')
        foreach ($r in $res.Rows) { $script:Canon.Substring($r.start, $r.end - $r.start) | Should -BeExactly $r.mention }
        $res.SkippedClaims | Should -Be 1
        $res.Rows[0].method | Should -Be 'alias'; $res.Rows[0].candidate | Should -BeFalse; $res.Rows[0].resolver_version | Should -Be 'alias:test1'
        $res.Rows[0].entity_type | Should -Be 'organization'
        (Get-Content -Raw (Join-Path $script:Root 'doc-a/runs/run-1/manifest.json') | ConvertFrom-Json).enrich_current.entities | Should -Match '^enrich/entities\.[0-9a-f]{12}\.jsonl$'
    }
    It 'stops on a per-line error reply from the bridge and writes no entities file' {
        { script:EntityFault 'error' } | Should -Throw '*mock refusal*'
        @(Get-ChildItem (Join-Path $script:Root 'doc-a/runs/run-1') -Recurse -Filter 'entities*' -ErrorAction SilentlyContinue).Count | Should -Be 0
    }
    It 'throws when a reply has hits but no resolver_version or config_hash' {
        { script:EntityFault 'nofields' } | Should -Throw '*resolver_version*'
    }
    It 'throws when a hit''s quote is not canonical.txt at [start, end) (the offset contract) and writes nothing' {
        { script:EntityFault 'badoffset' } | Should -Throw '*not canonical.txt at those offsets*'
        @(Get-ChildItem (Join-Path $script:Root 'doc-a/runs/run-1') -Recurse -Filter 'entities*' -ErrorAction SilentlyContinue).Count | Should -Be 0
    }
    It 'skips a document whose canonical.txt is not NFC with a WARN and writes no file (the run goes on)' {
        $dec = 'Alpha Corp met Cafe' + [char]0x301 + ' staff.'
        [System.IO.File]::WriteAllText((Join-Path $script:Root 'doc-a/runs/run-1/canonical.txt'), $dec)
        $res = script:EntityPass
        $res.Warnings.skipped | Should -Be 'canonical_not_nfc'
        $res.File | Should -BeNullOrEmpty
        @($res.Rows).Count | Should -Be 0
        @(Get-ChildItem (Join-Path $script:Root 'doc-a/runs/run-1') -Recurse -Filter 'entities*' -ErrorAction SilentlyContinue).Count | Should -Be 0
    }
    It 'refuses a reply marked nfc_changed (the offsets would be into another string)' {
        { script:EntityPass 'entity' '1' } | Should -Throw '*not NFC*'
    }
    It 'refuses a reply that has no hits array or no resolver_version instead of inventing an empty result' {
        { script:EntityPass 'echo' } | Should -Throw '*no hits array*'
    }
}
