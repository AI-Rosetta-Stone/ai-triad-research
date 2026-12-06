# Tag: ingestion (t/1433)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The v2 run store (t/1433, t/1412 step B; amendment 2 B1 to B6): claim ids, spans, traceability, the run directory, manifest.checks,
    current.json that never moves to a failed run, and retention. Mock data only, no model call.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Canon = 'Alpha holds. Beta also holds. Gamma differs.'
    $script:CanonSha = script:M { param($t) Get-ClaimSha256Hex -Text $t } @($script:Canon)
    # An evidence entry over canonical[start, end).
    function script:Ev([int]$s, [int]$e) {
        $h = script:M { param($t) Get-ClaimSha256Hex -Text $t } @($script:Canon.Substring($s, $e - $s))
        [ordered]@{ segment_id = "s$s"; start = $s; end = $e; text_sha256 = $h }
    }
    function script:Rec([string]$Prop, $Evidence) {
        [pscustomobject]@{ claim_id = $null; doc_id = 'doc-a'; proposition = $Prop; proposition_sha256 = (script:M { param($p) Get-ClaimPropositionSha256 -Proposition $p } @($Prop))
            evidence = @($Evidence); provenance = [pscustomobject]@{ window_id = 'w1'; call_id = 'c1' } }
    }
    # A run with N claims of which Bad are untraceable (wrong hash).
    function script:Run([string]$Store, [string]$Id, [int]$N = 20, [int]$Bad = 0, [hashtable]$Extra = @{}) {
        $recs = 1..$N | ForEach-Object { $e = script:Ev 0 12; if ($_ -le $Bad) { $e.text_sha256 = 'bad' }; script:Rec "p$_ distinct" @($e) }
        $recs = @($recs | ForEach-Object -Begin { $i = 0 } -Process { $_.evidence[0].segment_id = "s$i"; $i++; $_ })
        $p = @{ StoreRoot = $Store; DocId = 'doc-a'; RunId = $Id; CanonicalText = $script:Canon; CanonicalSha256 = $script:CanonSha; Claims = $recs; JudgeRate = 1.0; ArchiveRoot = $script:Arch }
        foreach ($k in $Extra.Keys) { $p[$k] = $Extra[$k] }
        script:M { param($p) Write-ClaimRun @p -WarningAction SilentlyContinue } @($p)
    }
}

Describe 'Assert-ClaimDocIdV2' -Tag 'ingestion' {
    It 'refuses <Id> (it would break a claim id)' -ForEach @(@{ Id = 'a@b' }, @{ Id = 'a#b' }, @{ Id = 'a,b' }, @{ Id = 'a b' }, @{ Id = '' }) {
        { script:M { param($d) Assert-ClaimDocIdV2 -DocId $d } @($Id) } | Should -Throw
    }
    It 'accepts letters, digits, dot, underscore and hyphen' {
        { script:M { param($d) Assert-ClaimDocIdV2 -DocId $d } @('A-b_c.1-2026') } | Should -Not -Throw
    }
}

Describe 'Get-ClaimSpanKey' -Tag 'ingestion' {
    It '<Name>' -ForEach @(
        @{ Name = 'sorts and joins'; Spans = @(@{ start = 300; end = 410 }, @{ start = 120; end = 260 }); Key = '120-260,300-410' }
        @{ Name = 'merges overlapping spans'; Spans = @(@{ start = 10; end = 50 }, @{ start = 40; end = 90 }); Key = '10-90' }
        @{ Name = 'merges touching spans'; Spans = @(@{ start = 10; end = 50 }, @{ start = 50; end = 90 }); Key = '10-90' }
        @{ Name = 'keeps a gap'; Spans = @(@{ start = 10; end = 50 }, @{ start = 51; end = 90 }); Key = '10-50,51-90' }
        @{ Name = 'ignores an unplaced span'; Spans = @(@{ start = $null; end = $null }, @{ start = 5; end = 9 }); Key = '5-9' }
        @{ Name = 'is unplaced when none is placed'; Spans = @(@{ start = $null; end = $null }); Key = 'unplaced' }
    ) {
        (script:M { param($s) Get-ClaimSpanKey -Spans $s } @(, @($Spans | ForEach-Object { [pscustomobject]$_ }))) | Should -BeExactly $Key
    }
}

Describe 'ConvertTo-ClaimRecordV2' -Tag 'ingestion' {
    BeforeAll {
        $script:Store = script:M { Convert-SnapshotToSegmentStore -Text "First point holds. Second point holds too.`n`nThird point is separate." -Metadata @{ title = 'T' } -DocId 'doc-a' }
        $script:Claim = [pscustomobject]@{ proposition = 'Two things hold.'; evidence = @('s1', 's2'); type = 'empirical'; speech_act = 'assertion'; attribution = 'document'
            unresolved = @(); flags = @(); hard_check_failures = @('x'); repaired = $true; status = 'unjudged'; window_index = 3 }
    }
    It 'carries offsets and the text hash of each cited segment, the full-word enums and the window id' {
        $r = script:M { param($c, $s) ConvertTo-ClaimRecordV2 -Claim $c -DocId 'doc-a' -Segments $s.segments -Provenance @{ run_id = 'r1'; model_resolved = 'm-1' } } @($script:Claim, $script:Store)
        $r.evidence.Count | Should -Be 2
        $seg1 = $script:Store.segments | Where-Object id -eq 's1'
        $r.evidence[0].start | Should -Be $seg1.start
        $r.evidence[0].end | Should -Be $seg1.end
        $r.evidence[0].text_sha256 | Should -Be (script:M { param($t) Get-ClaimSha256Hex -Text $t } @($seg1.text))
        $r.type | Should -Be 'empirical'; $r.attribution | Should -Be 'document'
        $r.provenance.window_id | Should -Be 'w3'; $r.provenance.run_id | Should -Be 'r1'; $r.provenance.model_resolved | Should -Be 'm-1'
        $r.repaired | Should -BeTrue; @($r.hard_check_failures) | Should -Be @('x')
        $r.PSObject.Properties['camp'] | Should -BeNullOrEmpty
        script:M { param($r, $c) Test-ClaimTraceable -Record $r -CanonicalText $c } @($r, $script:Store.canonical_text) | Should -BeTrue
    }
    It 'flags unplaced_span for an unknown segment and the claim is not traceable' {
        $c = $script:Claim.PSObject.Copy(); $c.evidence = @('s1', 'zzz')
        $r = script:M { param($c, $s) ConvertTo-ClaimRecordV2 -Claim $c -DocId 'doc-a' -Segments $s.segments } @($c, $script:Store)
        $r.flags | Should -Contain 'unplaced_span'
        $r.evidence[1].start | Should -BeNullOrEmpty
        script:M { param($r, $t) Test-ClaimTraceable -Record $r -CanonicalText $t } @($r, $script:Store.canonical_text) | Should -BeFalse
    }
}

Describe 'New-ClaimRecordsV2' -Tag 'ingestion' {
    It 'builds <doc>@<span_key>#<ordinal>, counting ordinals per span_key in extraction order' {
        $a = script:Rec 'First claim' @(script:Ev 0 12); $b = script:Rec 'Second claim on the same span' @(script:Ev 0 12); $c = script:Rec 'Elsewhere' @(script:Ev 13 33)
        $r = script:M { param($x) New-ClaimRecordsV2 -Records $x -DocId 'doc-a' } @(, @($a, $b, $c))
        @($r.Claims.claim_id) | Should -Be @('doc-a@0-12#0', 'doc-a@0-12#1', 'doc-a@13-33#0')
    }
    It 'drops the second of two claims with the same span_key and proposition, with reason duplicate' {
        $a = script:Rec 'The same claim.' @(script:Ev 0 12); $b = script:Rec '  THE  same claim. ' @(script:Ev 0 12)
        $r = script:M { param($x) New-ClaimRecordsV2 -Records $x -DocId 'doc-a' } @(, @($a, $b))
        @($r.Claims).Count | Should -Be 1
        @($r.Dropped)[0].reason | Should -Be 'duplicate'
    }
    It 'gives the same ids on a rerun with identical spans and different wording' {
        $r1 = script:M { param($x) New-ClaimRecordsV2 -Records $x -DocId 'doc-a' } @(, @((script:Rec 'Wording one' @(script:Ev 0 12))))
        $r2 = script:M { param($x) New-ClaimRecordsV2 -Records $x -DocId 'doc-a' } @(, @((script:Rec 'Wording two entirely' @(script:Ev 0 12))))
        $r1.Claims[0].claim_id | Should -Be $r2.Claims[0].claim_id
    }
    It 'refuses a document id that is not safe' {
        { script:M { param($x) New-ClaimRecordsV2 -Records $x -DocId 'a@b' } @(, @()) } | Should -Throw
    }
}

Describe 'Test-ClaimTraceable' -Tag 'ingestion' {
    It 'is false when the canonical text no longer matches the stored hash' {
        $r = script:Rec 'X' @(script:Ev 0 12)
        script:M { param($r, $t) Test-ClaimTraceable -Record $r -CanonicalText $t } @($r, $script:Canon) | Should -BeTrue
        script:M { param($r, $t) Test-ClaimTraceable -Record $r -CanonicalText $t } @($r, ('Z' + $script:Canon.Substring(1))) | Should -BeFalse
    }
    It 'is false for an offset outside the text and for no evidence' {
        $r = script:Rec 'X' @(@{ segment_id = 's'; start = 0; end = 999; text_sha256 = 'h' })
        script:M { param($r, $t) Test-ClaimTraceable -Record $r -CanonicalText $t } @($r, $script:Canon) | Should -BeFalse
        $none = script:Rec 'Y' @()
        script:M { param($r, $t) Test-ClaimTraceable -Record $r -CanonicalText $t } @($none, $script:Canon) | Should -BeFalse
    }
}

Describe 'Write-ClaimRun' -Tag 'ingestion' {
    BeforeEach { $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $script:Root | Out-Null; $script:Docs = Join-Path $script:Root 'claims-v2'; $script:Arch = Join-Path $script:Root 'archive-outside' }
    It 'writes the run files under runs/<run_id>, with current.json only at the document root' {
        $m = script:Run $script:Docs '20261206T000000Z-aaaaaa'
        $d = Join-Path $script:Docs 'doc-a'
        foreach ($f in 'canonical.txt', 'claims.jsonl', 'dropped.jsonl', 'calls.jsonl', 'windows.jsonl', 'manifest.json') { Test-Path (Join-Path $d "runs/20261206T000000Z-aaaaaa/$f") | Should -BeTrue }
        (Get-ChildItem $d -File).Name | Should -Be @('current.json')
        ([System.IO.File]::ReadAllText((Join-Path $d 'current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T000000Z-aaaaaa'
        $m.checks.passed | Should -BeTrue; $m.spec_version | Should -Be 'r5.2'
        ([System.IO.File]::ReadAllText((Join-Path $d 'runs/20261206T000000Z-aaaaaa/canonical.txt'))) | Should -BeExactly $script:Canon
        @([System.IO.File]::ReadAllLines((Join-Path $d 'runs/20261206T000000Z-aaaaaa/claims.jsonl'))).Count | Should -Be 20
    }
    It 'passes a clean run at exactly 0.95 and moves current.json' {
        $m = script:Run $script:Docs 'r-0950' 20 1
        $m.checks.traceable_rate | Should -Be 0.95
        $m.checks.passed | Should -BeTrue
    }
    It 'does not pass at 0.94 and leaves current.json on the previous run' {
        script:Run $script:Docs '20261206T000001Z-good01' | Out-Null
        $m = script:Run $script:Docs '20261206T000002Z-bad094' 50 3
        $m.checks.traceable_rate | Should -Be 0.94
        $m.checks.passed | Should -BeFalse
        ([System.IO.File]::ReadAllText((Join-Path $script:Docs 'doc-a/current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T000001Z-good01'
        Test-Path (Join-Path $script:Docs 'doc-a/runs/20261206T000002Z-bad094/manifest.json') | Should -BeTrue    # written, not deleted
    }
    It 'a failed first run leaves no current.json at all' {
        script:Run $script:Docs 'r1' 10 5 | Out-Null
        Test-Path (Join-Path $script:Docs 'doc-a/current.json') | Should -BeFalse
    }
    It 'fault <Name> sets passed false, keeps the previous run current, and records the fault' -ForEach @(
        @{ Name = 'abort'; Extra = @{ Aborted = 'user stop' }; Sub = 'aborted' }
        @{ Name = 'cap halt'; Extra = @{ CapHalted = $true }; Sub = 'cap' }
        @{ Name = 'canonical hash failure'; Extra = @{ CanonicalSha256 = ('0' * 64) }; Sub = 'canonical_sha256' }
    ) {
        script:Run $script:Docs '20261206T000001Z-good01' | Out-Null
        $m = script:Run $script:Docs '20261206T000002Z-fault1' 20 0 $Extra
        $m.checks.passed | Should -BeFalse
        $m.checks.traceable_rate | Should -Be 1
        ($m.faults -join ' ') | Should -Match $Sub
        ([System.IO.File]::ReadAllText((Join-Path $script:Docs 'doc-a/current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T000001Z-good01'
    }
    It 'refuses to overwrite an existing run' {
        script:Run $script:Docs 'same-run' | Out-Null
        { script:Run $script:Docs 'same-run' } | Should -Throw -ExpectedMessage '*immutable*'
    }
    It 'keeps current plus the newest other run: a third run moves the oldest to the archive and deletes nothing' {
        script:Run $script:Docs '20261206T000001Z-run001' | Out-Null
        script:Run $script:Docs '20261206T000002Z-run002' | Out-Null
        script:Run $script:Docs '20261206T000003Z-run003' | Out-Null
        $runs = (Get-ChildItem (Join-Path $script:Docs 'doc-a/runs') -Directory).Name | Sort-Object
        $runs | Should -Be @('20261206T000002Z-run002', '20261206T000003Z-run003')
        Test-Path (Join-Path $script:Arch 'doc-a/20261206T000001Z-run001/manifest.json') | Should -BeTrue
        ([System.IO.File]::ReadAllText((Join-Path $script:Docs 'doc-a/current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T000003Z-run003'
    }
    It 'never archives the current run when a later run failed' {
        script:Run $script:Docs '20261206T000001Z-good01' | Out-Null
        script:Run $script:Docs '20261206T000002Z-fail02' 10 5 | Out-Null
        script:Run $script:Docs '20261206T000003Z-fail03' 10 5 | Out-Null
        $runs = (Get-ChildItem (Join-Path $script:Docs 'doc-a/runs') -Directory).Name | Sort-Object
        $runs | Should -Contain '20261206T000001Z-good01'
        $runs.Count | Should -Be 2
    }
}

Describe 'archive root rules and the pinned manifest names (t/1433#2, t/1423#8)' -Tag 'ingestion' {
    BeforeEach { $script:Root = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $script:Root | Out-Null; $script:Docs = Join-Path $script:Root 'claims-v2'; $script:Arch = Join-Path $script:Root 'archive-outside' }
    It 'a third run with no ArchiveRoot stops before writing anything' {
        script:Run $script:Docs '20261206T000001Z-run001' | Out-Null
        script:Run $script:Docs '20261206T000002Z-run002' | Out-Null
        { script:Run $script:Docs '20261206T000003Z-run003' 20 0 @{ ArchiveRoot = '' } } | Should -Throw -ExpectedMessage '*no -ArchiveRoot*'
        Test-Path (Join-Path $script:Docs 'doc-a/runs/20261206T000003Z-run003') | Should -BeFalse
        @(Get-ChildItem (Join-Path $script:Docs 'doc-a/runs') -Directory).Count | Should -Be 2
        ([System.IO.File]::ReadAllText((Join-Path $script:Docs 'doc-a/current.json')) | ConvertFrom-Json).run_id | Should -Be '20261206T000002Z-run002'
    }
    It 'refuses an ArchiveRoot inside the served git repo, and inside the store' {
        $repo = Join-Path $script:Root 'repo'; New-Item -ItemType Directory -Path $repo | Out-Null
        & git -C $repo init -q 2>&1 | Out-Null
        $store = Join-Path $repo 'claims/v2'
        script:Run $store '20261206T000001Z-run001' | Out-Null
        script:Run $store '20261206T000002Z-run002' | Out-Null
        { script:Run $store '20261206T000003Z-run003' 20 0 @{ ArchiveRoot = (Join-Path $repo 'claims-v2-archive') } } | Should -Throw -ExpectedMessage '*inside the served data repo*'
        { script:Run $store '20261206T000003Z-run003' 20 0 @{ ArchiveRoot = (Join-Path $store 'old') } } | Should -Throw -ExpectedMessage '*inside the served data repo*'
        @(Get-ChildItem (Join-Path $store 'doc-a/runs') -Directory).Count | Should -Be 2
    }
    It 'accepts an ArchiveRoot outside the repo' {
        $repo = Join-Path $script:Root 'repo'; New-Item -ItemType Directory -Path $repo | Out-Null
        & git -C $repo init -q 2>&1 | Out-Null
        $store = Join-Path $repo 'claims/v2'
        1..3 | ForEach-Object { script:Run $store ("20261206T00000{0}Z-run00{0}" -f $_) | Out-Null }
        Test-Path (Join-Path $script:Arch 'doc-a/20261206T000001Z-run001/manifest.json') | Should -BeTrue
    }
    It 'writes judge_rate, audit {n, accepted, wilson_lower, passed} and stance_shipped by those exact names' {
        $m = script:Run $script:Docs 'r-a' 20 0 @{ JudgeRate = 0.10; Audit = @{ n = 40; accepted = 38; wilson_lower = 0.83; passed = $true }; StanceShipped = $true }
        $j = [System.IO.File]::ReadAllText((Join-Path $script:Docs 'doc-a/runs/r-a/manifest.json')) | ConvertFrom-Json
        $j.judge_rate | Should -Be 0.1
        $j.audit.n | Should -Be 40; $j.audit.accepted | Should -Be 38; $j.audit.wilson_lower | Should -Be 0.83; $j.audit.passed | Should -BeTrue
        $j.stance_shipped | Should -BeTrue
        'aborted', 'finished_at', 'canonical_sha256', 'checks', 'enrich_current' | ForEach-Object { $j.PSObject.Properties[$_] | Should -Not -BeNullOrEmpty }
        $j.checks.passed | Should -BeTrue
    }
    It 'audit is null at judge_rate 1.0 even if one is passed; stance_shipped defaults false' {
        $m = script:Run $script:Docs 'r-b' 20 0 @{ Audit = @{ n = 1; accepted = 1; wilson_lower = 0.2; passed = $false } }
        $j = [System.IO.File]::ReadAllText((Join-Path $script:Docs 'doc-a/runs/r-b/manifest.json')) | ConvertFrom-Json
        $j.judge_rate | Should -Be 1
        $j.audit | Should -BeNullOrEmpty
        $j.stance_shipped | Should -BeFalse
    }
    It 'refuses a judge_rate other than 0.10 or 1.0' {
        { script:Run $script:Docs 'r-c' 20 0 @{ JudgeRate = 0.5 } } | Should -Throw -ExpectedMessage '*D-40*'
    }
}

Describe 'the manifest fixture shared with the read layer (t/1423#8)' -Tag 'ingestion' {
    It 'has exactly the keys Write-ClaimRun writes, so a rename fails this suite and the reader suite that copies the fixture' {
        $root = Join-Path $TestDrive 'fx'; $arch = Join-Path $TestDrive 'fx-arch'
        $m = script:Run (Join-Path $root 'claims-v2') 'r-fx' 20 0 @{ ArchiveRoot = $arch; JudgeRate = 0.10; Audit = @{ n = 1; accepted = 1; wilson_lower = 0.9; passed = $true } }
        $made = ([System.IO.File]::ReadAllText((Join-Path $root 'claims-v2/doc-a/runs/r-fx/manifest.json')) | ConvertFrom-Json).PSObject.Properties.Name | Sort-Object
        $fix = ([System.IO.File]::ReadAllText((Join-Path $PSScriptRoot 'fixtures/claims-v2/manifest.sample.json')) | ConvertFrom-Json)
        ($fix.PSObject.Properties.Name | Sort-Object) | Should -Be $made
        $fix.checks.PSObject.Properties.Name | Sort-Object | Should -Be @('passed', 'traceable_rate')
        $fix.audit.PSObject.Properties.Name | Sort-Object | Should -Be @('accepted', 'n', 'passed', 'wilson_lower')
    }
}

Describe 'New-ClaimRunId' -Tag 'ingestion' {
    It 'sorts by time and is a plain file name' {
        $a = script:M { New-ClaimRunId -Now ([datetime]'2026-12-06T10:00:00Z') }
        $b = script:M { New-ClaimRunId -Now ([datetime]'2026-12-06T10:00:01Z') }
        $a | Should -Match '^[A-Za-z0-9._-]+$'
        ($a, $b | Sort-Object)[0] | Should -Be $a
    }
}
