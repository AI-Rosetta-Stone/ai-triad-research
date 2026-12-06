# Tag: ingestion (t/1358)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    t/1358: the r5 runner's claims.jsonl keeps the model's per-claim fields t (type), s (speech act) and a (attribution), with an omitted s stored as
    'assertion' and an omitted a stored as 'document' (the document's own voice), never null. A stub model returns every value and every omission; no spend.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:In([scriptblock]$Block, [object[]]$ArgumentList = @()) { & (Get-Module AITriad) $Block @ArgumentList }
    $script:Small = 'gemini-3.5-flash-lite'; $script:Strong = 'gemini-3.1-pro-preview'
    $script:Prices = @{ $script:Small = @{ inputPer1M = 1; outputPer1M = 10 }; $script:Strong = @{ inputPer1M = 10; outputPer1M = 100 } }
    $script:Src = Join-Path $TestDrive 'sources'; $script:Sum = Join-Path $TestDrive 'summaries'
    New-Item -ItemType Directory -Force -Path $script:Sum | Out-Null
    $d = Join-Path $script:Src 'doc-a'; New-Item -ItemType Directory -Force -Path $d | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $d ('snap' + 'shot.md')), "# Findings`n`nReminders cut missed visits by 31 percent in a trial of 212 clinics. The trial did not measure overtime.`n")
    [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"T-doc-a","source_type":"pdf"}')
    [System.IO.File]::WriteAllText((Join-Path $script:Sum 'doc-a.json'), (@{ doc_id = 'doc-a'; pov_summaries = @{ saf = @{ key_points = @() } }; factual_claims = @() } | ConvertTo-Json -Depth 6))
    $script:Docs = @([pscustomobject]@{ doc = 'doc-a'; stratum = 'report' })
    # one reply with a claim for each value and each omission of t, s and a
    $script:Stub = {
        param($p, $s, $sc)
        $m = [regex]::Match($p, '(?m)^\[(s\d+)\] (?!\(context\))'); $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        $claims = @(
            @{ p = 'emp plain'; e = @($id); t = 'emp' },
            @{ p = 'norm hyp'; e = @($id); t = 'norm'; s = 'hyp' },
            @{ p = 'strat def'; e = @($id); t = 'strat'; s = 'def' },
            @{ p = 'emp assume'; e = @($id); t = 'emp'; s = 'assume' },
            @{ p = 'emp rep endorsed'; e = @($id); t = 'emp'; a = 'rep_endorsed' },
            @{ p = 'emp rep disputed'; e = @($id); t = 'emp'; a = 'rep_disputed' },
            @{ p = 'norm rep neutral'; e = @($id); t = 'norm'; a = 'rep_neutral' },
            @{ p = 'emp hyp rep neutral'; e = @($id); t = 'emp'; s = 'hyp'; a = 'rep_neutral' })
        [pscustomobject]@{ Text = (@{ claims = $claims } | ConvertTo-Json -Depth 5 -Compress); FinishedByLength = $false; Usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 50; ThoughtsTokens = 0 } }
    }
}

Describe 'claims.jsonl keeps the model''s type, speech act and attribution (t/1358)' -Tag 'ingestion' {
    BeforeAll {
        $out = Join-Path $TestDrive 'cf'
        $a = @{ Documents = $script:Docs; OutDir = $out; SourcesDir = $script:Src; SummariesDir = $script:Sum; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices
            MaxCalls = 100; MaxUsd = 10; ModelCaller = $script:Stub; Arms = @('baseline', 'A') }
        In { param($a) Invoke-R5PilotRun @a } @($a) | Out-Null
        $script:Lines = @(Get-Content -LiteralPath (Join-Path $out 'arms/A/claims.jsonl') | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $script:ByText = $script:Lines | Group-Object proposition -AsHashTable -AsString
    }
    It 'stores every claim of the stub reply (each of the eight in each window)' {
        foreach ($t in 'emp plain', 'norm hyp', 'strat def', 'emp assume', 'emp rep endorsed', 'emp rep disputed', 'norm rep neutral', 'emp hyp rep neutral') { $script:ByText.ContainsKey($t) | Should -BeTrue -Because $t }
    }
    It 'maps t to empirical, normative and strategic' {
        $script:ByText['emp plain'][0].type | Should -Be 'empirical'
        $script:ByText['norm hyp'][0].type | Should -Be 'normative'
        $script:ByText['strat def'][0].type | Should -Be 'strategic'
    }
    It 'maps s to hypothetical, definition and assumption, and stores an omitted s as assertion (not null)' {
        $script:ByText['norm hyp'][0].speech_act | Should -Be 'hypothetical'
        $script:ByText['strat def'][0].speech_act | Should -Be 'definition'
        $script:ByText['emp assume'][0].speech_act | Should -Be 'assumption'
        $script:ByText['emp plain'][0].speech_act | Should -Be 'assertion'
        $script:ByText['emp rep endorsed'][0].speech_act | Should -Be 'assertion'
    }
    It 'maps a to reported_endorsed, reported_disputed and reported_neutral, and stores an omitted a as document (own voice, not null)' {
        $script:ByText['emp rep endorsed'][0].attribution | Should -Be 'reported_endorsed'
        $script:ByText['emp rep disputed'][0].attribution | Should -Be 'reported_disputed'
        $script:ByText['norm rep neutral'][0].attribution | Should -Be 'reported_neutral'
        $script:ByText['emp plain'][0].attribution | Should -Be 'document'
        $script:ByText['norm hyp'][0].attribution | Should -Be 'document'
    }
    It 'keeps s and a independent when both are present' {
        $script:ByText['emp hyp rep neutral'][0].speech_act | Should -Be 'hypothetical'
        $script:ByText['emp hyp rep neutral'][0].attribution | Should -Be 'reported_neutral'
    }
    It 'no extracted claim has a null type, speech_act or attribution' {
        @($script:Lines | Where-Object { $null -eq $_.type -or $null -eq $_.speech_act -or $null -eq $_.attribution }).Count | Should -Be 0
    }
    It 'the baseline arm, whose stored summaries carry none of the three, writes them as null' {
        $base = Join-Path $TestDrive 'cf-base'
        $s2 = Join-Path $TestDrive 'sum2'; New-Item -ItemType Directory -Force -Path $s2 | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $s2 'doc-a.json'), (@{ doc_id = 'doc-a'; pov_summaries = @{ saf = @{ key_points = @(@{ point = 'Reminders cut missed visits.'; verbatim = 'Reminders cut missed visits by 31 percent in a trial of 212 clinics.' }) } }; factual_claims = @(@{ claim = 'A fact.' }) } | ConvertTo-Json -Depth 8))
        $a = @{ Documents = $script:Docs; OutDir = $base; SourcesDir = $script:Src; SummariesDir = $s2; SmallModel = $script:Small; StrongModel = $script:Strong; PriceTable = $script:Prices; MaxCalls = 5; MaxUsd = 1; ModelCaller = $script:Stub; Arms = @('baseline') }
        In { param($a) Invoke-R5PilotRun @a } @($a) | Out-Null
        $bl = @(Get-Content -LiteralPath (Join-Path $base 'arms/baseline/claims.jsonl') | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json })
        $bl.Count | Should -Be 2
        foreach ($c in $bl) { $c.PSObject.Properties.Name | Should -Contain 'type'; $c.type | Should -BeNullOrEmpty; $c.speech_act | Should -BeNullOrEmpty; $c.attribution | Should -BeNullOrEmpty }
    }
}
