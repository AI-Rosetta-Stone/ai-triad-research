# Tag: ingestion (t/1799)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Test-ClaimSnapshotTrace and Get-SnapshotBlobSha256 (t/1799): a recorded snapshot_sha256 must equal the sources blob's LF or CRLF form, BOM kept.
.DESCRIPTION
    Two throwaway git repos (data and sources) in TestDrive; nothing outside them is touched.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
    function script:Sha([byte[]]$b) { -join ([System.Security.Cryptography.SHA256]::HashData($b) | ForEach-Object { $_.ToString('x2') }) }
    function script:GitX([string]$Repo, [string[]]$a) { & git -C $Repo -c user.name=t -c user.email=t@example.com -c core.autocrlf=false @a 2>&1 | Out-Null; if ($LASTEXITCODE -ne 0) { throw "git $($a -join ' ') failed" } }
    $script:Bom = [byte[]](0xEF, 0xBB, 0xBF)
    function script:Utf8([string]$t) { [System.Text.UTF8Encoding]::new($false).GetBytes($t) }
    function script:New-Repos([string]$Root, [hashtable]$Docs) {
        # $Docs: id -> @{ Snapshot = bytes committed to sources; Recorded = the snapshot_sha256 in the manifest }
        $data = Join-Path $Root 'data'; $src = Join-Path $Root 'src'
        foreach ($r in $data, $src) { New-Item -ItemType Directory -Force -Path $r | Out-Null; script:GitX $r @('init', '-q', '-b', 'main') }
        foreach ($id in $Docs.Keys) {
            if ($Docs[$id].ContainsKey('Snapshot')) { New-Item -ItemType Directory -Force -Path (Join-Path $src $id) | Out-Null; [System.IO.File]::WriteAllBytes((Join-Path (Join-Path $src $id) 'snapshot.md'), $Docs[$id].Snapshot) }
            $run = Join-Path $data "claims/v2/$id/runs/r1"; New-Item -ItemType Directory -Force -Path $run | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $data "claims/v2/$id/current.json"), '{"run_id":"r1"}')
            $m = if ($Docs[$id].ContainsKey('Recorded')) { @{ snapshot_sha256 = $Docs[$id].Recorded } } else { @{ other = 1 } }
            [System.IO.File]::WriteAllText((Join-Path $run 'manifest.json'), ($m | ConvertTo-Json))
        }
        foreach ($r in $data, $src) { script:GitX $r @('add', '-A'); script:GitX $r @('commit', '-q', '-m', 'x') }
        [pscustomobject]@{ Data = $data; Src = $src }
    }
}

Describe 'Get-SnapshotBlobSha256' -Tag 'ingestion' {
    It 'folds CRLF to LF, keeps the BOM, and the CRLF form is the LF form with CRLF line ends' {
        $lf = [byte[]](script:Utf8 "a`nb`n")
        $crlf = [byte[]](script:Utf8 "a`r`nb`r`n")
        $h = script:In { param($b) Get-SnapshotBlobSha256 -Bytes $b } @(, $crlf)
        $h | Should -BeExactly (script:Sha $lf)
        (script:In { param($b) Get-SnapshotBlobSha256 -Bytes $b -LineEnding CRLF } @(, $lf)) | Should -BeExactly (script:Sha $crlf)
        $withBom = [byte[]](@(0xEF, 0xBB, 0xBF) + $lf)
        (script:In { param($b) Get-SnapshotBlobSha256 -Bytes $b } @(, $withBom)) | Should -BeExactly (script:Sha $withBom)
        (script:In { param($b) Get-SnapshotBlobSha256 -Bytes $b } @(, $withBom)) | Should -Not -BeExactly $h
    }
    It 'leaves a lone CR alone and handles an empty file' {
        $b = [byte[]](script:Utf8 "a`rb")
        (script:In { param($x) Get-SnapshotBlobSha256 -Bytes $x } @(, $b)) | Should -BeExactly (script:Sha $b)
        (script:In { param($x) Get-SnapshotBlobSha256 -Bytes $x } @(, [byte[]]@())) | Should -BeExactly (script:Sha ([byte[]]@()))
    }
}

Describe 'Test-ClaimSnapshotTrace' -Tag 'ingestion' {
    It 'matches a recorded hash of the LF form, of the CRLF form, and of the BOM form (the BOM is kept), and reports each unmatched document with a reason' {
        $lf = [byte[]](script:Utf8 "one`ntwo`n")
        $bomLf = [byte[]]($script:Bom + $lf)
        $docs = @{
            'doc-lf'   = @{ Snapshot = $lf; Recorded = (script:Sha $lf) }
            'doc-crlf' = @{ Snapshot = $lf; Recorded = (script:Sha ([byte[]](script:Utf8 "one`r`ntwo`r`n"))) }
            'doc-bom'  = @{ Snapshot = $bomLf; Recorded = (script:Sha ([byte[]]($script:Bom + [byte[]](script:Utf8 "one`r`ntwo`r`n")))) }
            'doc-nobomhash' = @{ Snapshot = $bomLf; Recorded = (script:Sha ([byte[]](script:Utf8 "one`r`ntwo`r`n"))) }   # a hash with the BOM stripped does not match (the t/1799 false alarm)
            'doc-nosnap' = @{ Recorded = (script:Sha $lf) }
            'doc-norec' = @{ Snapshot = $lf }
        }
        $r = script:New-Repos (Join-Path $TestDrive 'a') $docs
        $res = Test-ClaimSnapshotTrace -DataRepo $r.Data -SourcesRepo $r.Src -DataRef main -SourcesRef main -WarningAction SilentlyContinue
        $res.Documents | Should -Be 6
        $res.Matched | Should -Be 3
        $res.ByForm.Lf | Should -Be 1
        $res.ByForm.Crlf | Should -Be 2
        @($res.Unmatched | ForEach-Object DocId | Sort-Object) | Should -Be @('doc-nobomhash', 'doc-norec', 'doc-nosnap')
        ($res.Unmatched | Where-Object DocId -eq 'doc-nosnap').Reason | Should -BeLike 'no doc-nosnap/snapshot.md*'
        ($res.Unmatched | Where-Object DocId -eq 'doc-norec').Reason | Should -BeLike '*records no snapshot_sha256*'
        ($res.Unmatched | Where-Object DocId -eq 'doc-nobomhash').Reason | Should -BeLike 'matches neither*'
    }
    It 'is read-only and -DocId limits the check' {
        $lf = [byte[]](script:Utf8 "x`n")
        $r = script:New-Repos (Join-Path $TestDrive 'b') @{ 'd1' = @{ Snapshot = $lf; Recorded = (script:Sha $lf) }; 'd2' = @{ Snapshot = $lf; Recorded = 'bad' } }
        $res = Test-ClaimSnapshotTrace -DataRepo $r.Data -SourcesRepo $r.Src -DataRef main -SourcesRef main -DocId d1
        $res.Documents | Should -Be 1; $res.Unmatched.Count | Should -Be 0
        (& git -C $r.Data status --short) | Should -BeNullOrEmpty
        (& git -C $r.Src status --short) | Should -BeNullOrEmpty
    }
    It 'refuses a missing repo and a ref git cannot read, with an ActionableError' {
        { Test-ClaimSnapshotTrace -DataRepo (Join-Path $TestDrive 'nope') -SourcesRepo $TestDrive } | Should -Throw '*No folder at*'
        $r = script:New-Repos (Join-Path $TestDrive 'c') @{ 'd1' = @{ Snapshot = [byte[]](script:Utf8 "x`n"); Recorded = 'h' } }
        { Test-ClaimSnapshotTrace -DataRepo $r.Data -SourcesRepo $r.Src -DataRef nosuchref } | Should -Throw '*could not list claims/v2*'
    }
}
