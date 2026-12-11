# Tag: ingestion (t/1245)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The two R4 experiment options (t/1245), -OutlineInWindow and -OverlapTokens, on a mock model at $0. Pins that they are OFF by default and that an
    off run is byte-identical to r5 (same prompts, same config hash, no manifest key), and what each option adds when on.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    function script:M([scriptblock]$Block, [object[]]$Args2 = @()) { & (Get-Module AITriad) $Block @Args2 }
    $script:Price = @{ 'gemini-3.5-flash-lite' = @{ inputPer1M = 1.0; outputPer1M = 1.0 } }
    $script:Seen = [System.Collections.Generic.List[string]]::new()
    $script:Mock = {
        param($Prompt, $System, $Schema)
        $script:Seen.Add([string]$Prompt)
        $usage = [pscustomobject]@{ InputTokens = 100; OutputTokens = 10; ThoughtsTokens = 0; CachedTokens = 0 }
        $reply = { param($o) [pscustomobject]@{ Text = ($o | ConvertTo-Json -Depth 6 -Compress); FinishedByLength = $false; Usage = $usage } }
        if ((($Schema | ConvertTo-Json -Depth 6 -Compress) -match '"action"')) { return (& $reply @{ action = 'drop' }) }
        $m = [regex]::Match([string]$Prompt, '(?m)^\[(s\d+)\] (?!\(context\))')
        $id = if ($m.Success) { $m.Groups[1].Value } else { 's1' }
        & $reply @{ claims = @(@{ p = "The report says item $id matters."; e = @($id); t = 'emp' }) }
    }
    function script:NewSources([string]$Root, [string]$Doc = 'doc-a') {
        $d = Join-Path $Root $Doc; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $secs = foreach ($n in 1..3) { "## Section $n`n`n" + ((1..3 | ForEach-Object { "Paragraph $n.$_ explains one distinct point about the policy and its effects on firms." }) -join "`n`n") }
        $body = $secs -join "`n`n"
        [System.IO.File]::WriteAllText((Join-Path $d 'snapshot.md'), "<!--`n  AI Triad Research Project - Document Snapshot`n  Title      : A Report`n  Source     : `n  Type       : pdf`n  Captured   : 2026-12-01`n-->`n`n$body`n")
        [System.IO.File]::WriteAllText((Join-Path $d 'metadata.json'), '{"title":"A Report","source_type":"pdf"}')
    }
    function script:RunDoc([string]$Tag, [hashtable]$Extra) {
        $root = Join-Path $TestDrive $Tag; $src = Join-Path $root 'sources'; $store = Join-Path $root 'claims-v2'
        script:NewSources $src; $script:Seen.Clear()
        $led = script:M { param($p) New-ClaimLedger -Path $p -RunId 'run-1' -CapUsd 1000 -CapCalls 500 } @((Join-Path $root 'ledger/ledger.jsonl'))
        $h = @{ DocId = 'doc-a'; StoreRoot = $store; Ledger = $led; Caller = $script:Mock; Model = 'gemini-3.5-flash-lite'; JudgeRate = 0.10; SourcesDir = $src; WindowTokens = 40; PriceTable = $script:Price
            ArchiveRoot = (Join-Path $root 'archive'); RunId = '20261206T120000Z-aaaaaa' }
        foreach ($k in $Extra.Keys) { $h[$k] = $Extra[$k] }
        $r = script:M { param($P) Invoke-ClaimDocumentRun @P -WarningAction SilentlyContinue 6>$null } @($h)
        [pscustomobject]@{ R = $r; Prompts = @($script:Seen | Where-Object { $_ -notmatch '^$' }) ; Manifest = $r.Manifest }
    }
}

Describe 'R4 options are off by default and an off run is byte-identical to r5 (t/1245)' {
    It 'passes the same prompts and the same config hash with and without the explicit off values, and the manifest has no experiment key' {
        $a = script:RunDoc 'a' @{}
        $b = script:RunDoc 'b' @{ OverlapTokens = 0 }
        $a.Prompts.Count | Should -BeGreaterThan 2
        ($b.Prompts -join "`n--`n") | Should -BeExactly ($a.Prompts -join "`n--`n")
        $b.Manifest.config_sha256 | Should -Be $a.Manifest.config_sha256
        $a.Manifest.PSObject.Properties['experiment'] | Should -BeNullOrEmpty
        ($a.Prompts -join "`n") | Should -Not -Match 'Document outline|Earlier text'
    }
    It 'sends exactly the prompts r5 sent: the sha256 of all 10 window prompts of the fixture was measured on origin/main c36ff0ea before the options existed' {
        $empty = { param($Prompt, $System, $Schema) $script:Seen.Add([string]$Prompt); $u = [pscustomobject]@{ InputTokens = 1; OutputTokens = 1; ThoughtsTokens = 0; CachedTokens = 0 }; [pscustomobject]@{ Text = '{"claims":[]}'; FinishedByLength = $false; Usage = $u } }
        $a = script:RunDoc 'g' @{ Caller = $empty }
        $a.Prompts.Count | Should -Be 10
        $joined = $a.Prompts -join "`n--`n"
        ([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($joined))) -replace '-', '').ToLowerInvariant() | Should -Be 'fb1abd51c2cca679abe2992985d28ae99ddcf5ccabfaae9746a2bf38058952a5'
    }
    It 'pins the r5 prompt shape: the Document line, the Section line, then the segment lines' {
        $a = script:RunDoc 'c' @{}
        $a.Prompts[0] | Should -Match '^Document: Title: A Report'
        $a.Prompts[0] | Should -Match '(?m)^\[s\d+\] '
    }
}

Describe 'Get-ClaimDocumentOutline' {
    It 'lists heading segments only, with their ids, and caps at MaxLines with a count of what is left out' {
        $segs = @(
            @{ id = 's1'; kind = 'heading'; text = 'Introduction' }, @{ id = 's2'; kind = 'sentence'; text = 'A sentence.' },
            @{ id = 's3'; kind = 'heading'; text = "Methods   and`n data" }, @{ id = 's4'; kind = 'heading'; text = 'Results' })
        $o = script:M { param($s) Get-ClaimDocumentOutline -Segments $s } @(, $segs)
        $o | Should -BeLike 'Document outline*'
        @($o -split "`n")[1..3] | Should -Be @('[s1] Introduction', '[s3] Methods and data', '[s4] Results')
        $o | Should -Not -Match 's2'
        $two = script:M { param($s) Get-ClaimDocumentOutline -Segments $s -MaxLines 2 } @(, $segs)
        @($two -split "`n")[1..3] | Should -Be @('[s1] Introduction', '[s3] Methods and data', '(+1 more headings not shown)')
        script:M { Get-ClaimDocumentOutline -Segments @(@{ id = 's1'; kind = 'sentence'; text = 'x' }) } | Should -BeExactly ''
    }
}

Describe 'Get-ClaimOverlapText' {
    BeforeAll {
        $script:Segs = 1..6 | ForEach-Object { @{ id = "s$_"; kind = 'sentence'; text = ('w' * 40) + " $_" } }   # about 11 tokens each
        $script:Win = @{ index = 1; owned = @('s5'); context_before = @('s4'); context_after = @('s6') }
    }
    It 'takes whole segments just before the first context segment, in reading order, with no ids, up to the budget' {
        $o = script:M { param($w, $s) Get-ClaimOverlapText -Window $w -Segments $s -Tokens 25 } @($script:Win, $script:Segs)
        $o | Should -BeLike 'Earlier text*do not cite):*'
        @($o -split "`n")[1..2] | Should -Be @((('w' * 40) + ' 2'), (('w' * 40) + ' 3'))   # s2 and s3 fit (22 of 25 tokens), in reading order
        ($o -split "`n").Count | Should -Be 3
        $o | Should -Not -Match '\[s\d+\]'
        $o | Should -Not -Match ' 4'                    # s4 is already the window's context, not repeated
    }
    It 'is empty with a zero budget, at the start of the document, and when one segment alone is over the budget' {
        script:M { param($w, $s) Get-ClaimOverlapText -Window $w -Segments $s -Tokens 0 } @($script:Win, $script:Segs) | Should -BeExactly ''
        script:M { param($s) Get-ClaimOverlapText -Window @{ owned = @('s1'); context_before = @() } -Segments $s -Tokens 100 } @(, $script:Segs) | Should -BeExactly ''
        script:M { param($w, $s) Get-ClaimOverlapText -Window $w -Segments $s -Tokens 3 } @($script:Win, $script:Segs) | Should -BeExactly ''
    }
}

Describe 'R4 options on (t/1245)' {
    It '-OutlineInWindow puts the outline after the Document line in every window call and records the experiment, changing the config hash' {
        $base = script:RunDoc 'o0' @{}
        $on = script:RunDoc 'o1' @{ OutlineInWindow = $true }
        $on.Prompts.Count | Should -Be $base.Prompts.Count
        foreach ($p in $on.Prompts) { $p | Should -Match '(?m)^Document outline \(headings only' }
        $on.Prompts[0] | Should -Match '(?s)Document: Title: A Report.*Document outline.*\n\n\[s\d+\]'
        $on.Manifest.experiment.outline_in_window | Should -BeTrue
        $on.Manifest.config_sha256 | Should -Not -Be $base.Manifest.config_sha256
    }
    It '-OverlapTokens adds earlier text with no ids to windows after the first, records it, and every claim still cites an owned segment' {
        $on = script:RunDoc 'v1' @{ OverlapTokens = 60 }
        @($on.Prompts | Where-Object { $_ -match 'Earlier text \(read-only' }).Count | Should -BeGreaterThan 0
        $on.Prompts[0] | Should -Not -Match 'Earlier text'
        $on.Manifest.experiment.overlap_tokens | Should -Be 60
        @($on.R.Claims).Count | Should -BeGreaterThan 0
        $on.Manifest.checks.passed | Should -BeTrue
    }
}
