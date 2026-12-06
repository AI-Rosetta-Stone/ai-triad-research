# Tag: ingestion (t/1358 follow-up)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Every claim the r5 runner drops is recorded in arms/<arm>/dropped.jsonl with its evidence ids EXACTLY as the model wrote them (before id normalization),
    the drop reason and the window, so a drop count (for example claim_dropped_no_owned_evidence) can be broken down by what the model cited. Stub model, no spend.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
    $script:Small = 'gemini-3.5-flash-lite'; $script:Strong = 'gemini-3.1-pro-preview'
    $script:Prices = @{ $script:Small = @{ inputPer1M = 1; outputPer1M = 10 }; $script:Strong = @{ inputPer1M = 10; outputPer1M = 100 } }
    $script:Src = Join-Path $TestDrive 'sources'; $script:Sum = Join-Path $TestDrive 'summaries'
    New-Item -ItemType Directory -Force -Path $script:Sum | Out-Null
    foreach ($id in 'doc-a', 'doc-b') {
        $d = Join-Path $script:Src $id; New-Item -ItemType Directory -Force -Path $d | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), "# Findings`n`nReminders cut missed visits by 31 percent in a trial of 212 clinics. The trial did not measure overtime.`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T-' + $id + '","source_type":"pdf"}')
        [System.IO.File]::WriteAllText((Join-Path $script:Sum "$id.json"), (@{ doc_id = $id; pov_summaries = @{ saf = @{ key_points = @() } }; factual_claims = @() } | ConvertTo-Json -Depth 6))
    }
    $script:Docs = @([pscustomobject]@{ doc = 'doc-a'; stratum = 'report' }, [pscustomobject]@{ doc = 'doc-b'; stratum = 'paper' })
    # one reply per window: a kept claim (bracketed owned id), an unknown id, a nested bracket, an off-schema claim (no t), and an empty list
    $script:Stub = {
        param($p, $s, $sc)
        $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        $claims = @(
            @{ p = 'kept'; e = @("[$id]"); t = 'emp' },
            @{ p = 'unknown id'; e = @('s99'); t = 'emp' },
            @{ p = 'nested'; e = @("[[$id]]"); t = 'norm' },
            @{ p = 'off schema'; e = @("[$id]", 's97') },   # a bracketed OWNED id (normalization rewrites it) on an off-schema claim (no t)
            @{ p = 'no ids'; e = @(); t = 'emp' })
        [pscustomobject]@{ Text = (@{ claims = $claims } | ConvertTo-Json -Depth 5 -Compress); FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 50 } }
    }
    function script:RunD([string]$Out, [string[]]$Ids, [hashtable]$Extra = @{}) {
        $a = @{ Documents = $script:Docs; OutDir = $Out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
            MaxCalls = 100; MaxUsd = 10; ModelCaller = $script:Stub; Arms = @('A'); DocumentIds = $Ids }
        foreach ($k in $Extra.Keys) { $a[$k] = $Extra[$k] }
        In { param($a) Invoke-R5PilotRun @a } @($a)
    }
    function script:Dropped([string]$Out) { @(Get-Content -LiteralPath (Join-Path $Out 'arms/A/dropped.jsonl') | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json }) }
}

Describe 'dropped.jsonl: every dropped claim with its raw evidence ids and the reason (t/1358 follow-up)' -Tag 'ingestion' {
    BeforeAll {
        $script:Out = Join-Path $TestDrive 'dd'
        RunD $script:Out @('doc-a') | Out-Null
        $script:Drops = Dropped $script:Out
    }
    It 'records the dropped claims, not the kept one, with the doc and the window' {
        @($script:Drops | Where-Object proposition -eq 'kept').Count | Should -Be 0
        @($script:Drops | ForEach-Object { $_.proposition } | Sort-Object -Unique) | Should -Be @('nested', 'no ids', 'off schema', 'unknown id')
        $script:Drops | ForEach-Object { $_.doc | Should -Be 'doc-a'; $_.window | Should -BeGreaterOrEqual 0 }
    }
    It 'keeps the evidence ids exactly as the model wrote them (brackets and all), even for the id forms that normalization rewrites' {
        (@($script:Drops | Where-Object proposition -eq 'unknown id')[0].evidence_raw) | Should -Be @('s99')
        (@($script:Drops | Where-Object proposition -eq 'nested')[0].evidence_raw)[0] | Should -Match '^\[\[s\d+\]\]$'
        $raw = @((@($script:Drops | Where-Object proposition -eq 'off schema')[0]).evidence_raw)
        $raw.Count | Should -Be 2; $raw[0] | Should -Match '^\[s\d+\]$'; $raw[1] | Should -Be 's97'     # the bracket is still there: the raw ids are taken before normalization
    }
    It 'gives the reason: no_owned_evidence for a claim citing nothing owned (also an empty list), claim_invalid with the message for an off-schema claim' {
        (@($script:Drops | Where-Object proposition -eq 'unknown id')[0]).reason | Should -Be 'no_owned_evidence'
        (@($script:Drops | Where-Object proposition -eq 'nested')[0]).reason | Should -Be 'no_owned_evidence'
        $inv = @($script:Drops | Where-Object proposition -eq 'off schema')[0]
        $inv.reason | Should -Be 'claim_invalid'; $inv.detail | Should -Match 'off-schema'
        (@($script:Drops | Where-Object proposition -eq 'no ids')[0]).reason | Should -Be 'claim_invalid'    # an empty evidence list is off-schema (e must hold at least one id)
    }
    It 'a merge keeps the other document''s lines and replaces the replaced document''s lines' {
        $out = Join-Path $TestDrive 'dd-merge'
        RunD $out @('doc-a') | Out-Null
        $a1 = @(Dropped $out | Where-Object doc -eq 'doc-a').Count
        RunD $out @('doc-b') @{ Merge = $true } | Out-Null
        @(Dropped $out | Where-Object doc -eq 'doc-a').Count | Should -Be $a1
        @(Dropped $out | Where-Object doc -eq 'doc-b').Count | Should -BeGreaterThan 0
        RunD $out @('doc-a') @{ Merge = $true; Replace = @('doc-a') } | Out-Null
        @(Dropped $out | Where-Object doc -eq 'doc-a').Count | Should -Be $a1          # replaced, not doubled
        @(Dropped $out | Where-Object doc -eq 'doc-b').Count | Should -BeGreaterThan 0
    }
    It 'records the window each drop came from (a document with several windows): one claim_invalid and one no_owned_evidence drop per window, each with its own window index' {
        $d = Join-Path $script:Src 'doc-long'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $paras = 1..40 | ForEach-Object { "Paragraph $_ opens here. " + ('It says that this matters for reason number {0}. ' -f $_) * 12 }
        [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), ("# Long`n`n" + ($paras -join "`n`n") + "`n"))
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T-doc-long","source_type":"pdf"}')
        [System.IO.File]::WriteAllText((Join-Path $script:Sum 'doc-long.json'), (@{ doc_id = 'doc-long'; pov_summaries = @{ saf = @{ key_points = @() } }; factual_claims = @() } | ConvertTo-Json -Depth 6))
        $stub = {
            param($p, $s, $sc)
            $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
            $claims = @(@{ p = 'keep'; e = @($id); t = 'emp' }, @{ p = 'bad ids'; e = @('zz-unknown'); t = 'emp' }, @{ p = 'off schema'; e = @($id) })
            [pscustomobject]@{ Text = (@{ claims = $claims } | ConvertTo-Json -Depth 5 -Compress); FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 50 } }
        }
        $out = Join-Path $TestDrive 'dd-long'
        $a = @{ Documents = @([pscustomobject]@{ doc = 'doc-long'; stratum = 'report' }); OutDir = $out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
            MaxCalls = 5000; MaxUsd = 500; ModelCaller = $stub; Arms = @('A') }
        In { param($a) Invoke-R5PilotRun @a } @($a) | Out-Null
        $drops = Dropped $out
        $windows = @($drops | ForEach-Object { [int]$_.window } | Sort-Object -Unique)
        $summary = (($drops | ForEach-Object { "w$($_.window) $($_.reason) '$($_.proposition)' [$(@($_.evidence_raw) -join ',')]" }) -join '; ')
        $windows.Count | Should -BeGreaterThan 2
        $windows[0] | Should -Be 0; $windows[-1] | Should -Be ($windows.Count - 1)          # consecutive window indexes, not all 0
        foreach ($w in $windows) {
            @($drops | Where-Object { [int]$_.window -eq $w -and $_.reason -eq 'claim_invalid' }).Count | Should -Be 1 -Because "window $w ($summary)"
            @($drops | Where-Object { [int]$_.window -eq $w -and $_.reason -eq 'no_owned_evidence' }).Count | Should -Be 1 -Because "window $w ($summary)"
        }
    }
}
