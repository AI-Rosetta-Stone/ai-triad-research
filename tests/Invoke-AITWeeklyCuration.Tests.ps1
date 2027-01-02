# Tag: enrichment (t/3905)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Invoke-AITWeeklyCuration (t/3905 part b): own copies only, no AI call in preview, the weekly limit, and a rerun that
    never pays twice. Git, gh, the source check and the paid steps are mocked; one test runs the real probe step.
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $Script:IsoRoot = Enter-IsolatedDataRoot
    $Script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    Import-Module (Join-Path $Script:Root 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $Script:IsoRoot
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Invoke-AITWeeklyCuration' -Tag 'enrichment' {
    BeforeEach {
        $Script:Dir = Join-Path $TestDrive ([guid]::NewGuid())
        $Script:Data = Join-Path $Dir 'data'; $Script:Sources = Join-Path $Dir 'sources'; $Script:Kept = Join-Path $Dir 'kept'
        $null = New-Item -ItemType Directory -Force $Data, $Sources, (Join-Path $Kept 'data'), (Join-Path $Kept 'sources')
        $Script:Report = Join-Path $Dir 'report.txt'; Set-Content $Report 'report'
        $Script:Chosen = Join-Path $Dir 'chosen.json'
        $Script:Checked = @(
            [pscustomobject]@{ url = 'https://a.example/one'; pdfUrl = ''; status = 'accepted'; reason = '' }
            [pscustomobject]@{ url = 'https://a.example/two'; pdfUrl = ''; status = 'accepted'; reason = '' }
            [pscustomobject]@{ url = 'https://a.example/look'; pdfUrl = ''; status = 'needs_look'; reason = 'unknown publisher' }
            [pscustomobject]@{ url = 'https://a.example/no'; pdfUrl = ''; status = 'refused'; reason = 'already held' }
        )
        Mock -ModuleName AITriad Get-WeeklyProtectedRoots { @((Join-Path $Script:Kept 'data'), (Join-Path $Script:Kept 'sources')) }
        Mock -ModuleName AITriad Invoke-WeeklyGit { [pscustomobject]@{ Code = 0; Output = @("abc123`trefs/heads/main") } }
        Mock -ModuleName AITriad Invoke-WeeklyGh { [pscustomobject]@{ Code = 0; Output = @('[]') } }
        Mock -ModuleName AITriad Get-TopicNodePrefixMap { [pscustomobject]@{ Camps = @([pscustomobject]@{ Key = 'safetyist' }, [pscustomobject]@{ Key = 'skeptic' }) } }
        Mock -ModuleName AITriad Test-AITSourceList { [pscustomobject]@{ sources = $Script:Checked } }
        Mock -ModuleName AITriad Write-WeeklyReport { 'report.md' }
        # Each paid step spends 1 USD from the limit; the probe is refused.
        $Script:Steps = [System.Collections.Generic.List[string]]::new()
        $Script:CutOff = $null
        Mock -ModuleName AITriad Invoke-WeeklyStep {
            $Script:Steps.Add("$($Arguments.Step) $($Arguments['Url'])$($Arguments['DocId'])")
            if ($Arguments.Step -eq 'Probe') { return [pscustomobject]@{ ok = $false; docId = ''; refused = $true; error = 'spending limit' } }
            $State = Get-Content -Raw $env:AITRIAD_AI_SPEND_FILE | ConvertFrom-Json
            $State.spentUsd += 1; $State | ConvertTo-Json | Set-Content $env:AITRIAD_AI_SPEND_FILE
            $Id = if ($Arguments.Step -eq 'Import') { (Split-Path $Arguments.Url -Leaf) -replace '\?.*$' } else { $Arguments.DocId }
            [pscustomobject]@{ ok = $true; docId = $Id; refused = ($Arguments.Step -eq 'Summary' -and $Id -eq $Script:CutOff); error = '' }
        }
        function Script:Set-Chosen([object[]]$Items) { ConvertTo-Json -InputObject @($Items) | Set-Content $Script:Chosen }
        function Script:New-Item1([string]$Name, [switch]$Settled) { @{ url = "https://a.example/$Name"; pov = 'safetyist'; reason = 'r'; settled = [bool]$Settled } }
        function Script:Invoke-Run([hashtable]$More = @{}) {
            $Run = @{ ReportPath = $Script:Report; DataRoot = $Script:Data; SourcesRoot = $Script:Sources; ChosenPath = $Script:Chosen }
            foreach ($Key in $More.Keys) { $Run[$Key] = $More[$Key] }
            Invoke-AITWeeklyCuration @Run
        }
    }

    It 'refuses <Name>' -ForEach @(
        @{ Name = 'the configured data folder'; Path = 'kept/data' }
        @{ Name = 'a folder inside it'; Path = 'kept/data/sub' }
        @{ Name = 'a folder that holds it'; Path = 'kept' }
    ) {
        $null = New-Item -ItemType Directory -Force (Join-Path $Dir $Path)
        Set-Chosen (New-Item1 'one')
        { Invoke-Run @{ DataRoot = Join-Path $Dir $Path } } | Should -Throw '*configured folder*'
        $Steps.Count | Should -Be 0
    }

    It 'refuses a copy that is behind main' {
        Mock -ModuleName AITriad Invoke-WeeklyGit { [pscustomobject]@{ Code = [int]($Arguments[0] -eq 'merge-base'); Output = @("abc`tref") } }
        Set-Chosen (New-Item1 'one')
        { Invoke-Run } | Should -Throw '*behind main*'
        $Steps.Count | Should -Be 0
    }

    It 'refuses a real run when only the <Copy> copy is behind main' -ForEach @(@{ Copy = 'data' }, @{ Copy = 'sources' }) {
        $Script:Behind = Join-Path $Dir $Copy
        Mock -ModuleName AITriad Invoke-WeeklyGit { [pscustomobject]@{ Code = [int]($Arguments[0] -eq 'merge-base' -and $Path -eq $Script:Behind); Output = @("abc`tref") } }
        Set-Chosen (New-Item1 'one')
        { Invoke-Run } | Should -Throw "*$Copy copy is behind main*"
        $Steps.Count | Should -Be 0
    }

    It 'refuses while a curation pull request is open' {
        Mock -ModuleName AITriad Invoke-WeeklyGh { [pscustomobject]@{ Code = 0; Output = @('[{"headRefName":"curation/weekly-2026-W52"}]') } }
        Set-Chosen (New-Item1 'one')
        { Invoke-Run } | Should -Throw '*still open*'
        $Steps.Count | Should -Be 0
    }

    It 'makes no AI call and writes nothing in preview' {
        $Run = Invoke-AITWeeklyCuration -ReportPath $Report -DataRoot $Data -SourcesRoot $Sources -Preview
        $Run.Documents.url | Should -Be @('https://a.example/one', 'https://a.example/two')
        $Steps.Count | Should -Be 0
        Test-Path (Join-Path $Dir 'runs') | Should -BeFalse
        Should -Invoke -ModuleName AITriad Test-AITSourceList -ParameterFilter { $WhatIf }
    }

    It 'imports and summarizes the chosen documents and records their cost' {
        Set-Chosen (New-Item1 'one'), (New-Item1 'two')
        $Run = Invoke-Run
        $Run.Documents.state | Should -Be @('summarized', 'summarized')
        $Run.Documents.costUsd | Should -Be @(2, 2)
        $Run.SpentUsd | Should -Be 4
        $Steps[0] | Should -BeLike 'Probe*'
        (Get-Content -Raw $Run.RecordPath | ConvertFrom-Json).documents.Count | Should -Be 2
    }

    It 'starts no paid step when the test call is not refused' {
        Mock -ModuleName AITriad Invoke-WeeklyStep { $Script:Steps.Add($Arguments.Step); [pscustomobject]@{ ok = $true; docId = ''; refused = $false; error = '' } }
        Set-Chosen (New-Item1 'one')
        { Invoke-Run } | Should -Throw '*not refused*'
        $Steps | Should -Be @('Probe')
    }

    It 'never takes a refused source, and takes an unaccepted one only when settled' {
        Set-Chosen (New-Item1 'no' -Settled), (New-Item1 'look'), (New-Item1 'missing')
        $Run = Invoke-Run
        $Run.Documents.state | Should -Be @('refused', 'refused', 'refused')
        @($Steps | Where-Object { $_ -notlike 'Probe*' }).Count | Should -Be 0
        Set-Chosen (New-Item1 'look' -Settled)
        (Invoke-Run).Documents.Where({ $_.url -like '*look' }).state | Should -Be 'summarized'
    }

    It 'never takes an address the source check did not open: <Name>' -ForEach @(
        @{ Name = 'an accepted row''s pdfUrl'; Url = 'https://refused.example/paper.pdf' }
        @{ Name = 'the same address in another case'; Url = 'https://a.example/ONE' }
    ) {
        $Script:Checked[0].pdfUrl = 'https://refused.example/paper.pdf'
        Set-Chosen @{ url = $Url; pov = 'safetyist'; settled = $true }
        $Run = Invoke-Run
        $Run.Documents[0].state | Should -Be 'refused'
        @($Steps | Where-Object { $_ -notlike 'Probe*' }).Count | Should -Be 0
    }

    It 'stops at a refusal during an import that <Name>' -ForEach @(
        @{ Name = 'still made the document'; Ok = $true; State = 'incomplete'; Missing = @('metadata', 'summary') }
        @{ Name = 'failed'; Ok = $false; State = 'failed'; Missing = @() }
    ) {
        $Script:ImportOk = $Ok
        Mock -ModuleName AITriad Invoke-WeeklyStep {
            $Script:Steps.Add($Arguments.Step)
            if ($Arguments.Step -eq 'Probe') { return [pscustomobject]@{ ok = $false; docId = ''; refused = $true; error = 'spending limit' } }
            [pscustomobject]@{ ok = $Script:ImportOk; docId = $(if ($Script:ImportOk) { 'one' } else { '' }); refused = $true; error = 'spending limit' }
        }
        Set-Chosen (New-Item1 'one'), (New-Item1 'two')
        $Run = Invoke-Run 3>$null
        $Steps | Should -Be @('Probe', 'Import')
        $Run.Documents[0].state | Should -Be $State
        @($Run.Documents[0].missing) | Should -Be $Missing
        $Run.Documents[1].reason | Should -BeLike 'left out*'
    }

    It 'names the week by the US Eastern date' {
        # Monday 02:00 UTC is still Sunday evening in New York.
        InModuleScope AITriad { Get-WeeklyId -Now ([datetimeoffset]'2027-01-04T02:00:00Z') } | Should -Be '2026-W53'
        InModuleScope AITriad { Get-WeeklyId -Now ([datetimeoffset]'2027-01-04T06:00:00Z') } | Should -Be '2027-W01'
    }

    It 'removes an e-mail address written as <Form>' -ForEach @(
        @{ Form = 'plain'; Text = 'x?to=someone@example.org&a=1' }
        @{ Form = 'percent-encoded'; Text = 'x?to=someone%40example.org&a=1' }
    ) {
        InModuleScope AITriad -Parameters @{ Text = $Text } { Hide-WeeklyEmail $Text } | Should -BeExactly 'x?to=[e-mail removed]&a=1'
    }

    It 'refuses more than 12 chosen documents' {
        Set-Chosen (1..13 | ForEach-Object { New-Item1 "d$_" })
        { Invoke-Run } | Should -Throw '*limit is 12*'
    }

    It 'stops at a refusal, and a rerun redoes only the cut-off document with the money still counted' {
        $Script:CutOff = 'one'
        Set-Chosen (New-Item1 'one'), (New-Item1 'two')
        $First = Invoke-Run
        $First.Documents.state | Should -Be @('cut off', 'chosen')
        $First.Documents[1].reason | Should -BeLike 'left out*'
        $Script:CutOff = $null; $Steps.Clear()
        $Second = Invoke-Run
        $Second.Documents.state | Should -Be @('summarized', 'summarized')
        $Steps | Should -Not -Contain 'Import https://a.example/one'
        $Second.SpentUsd | Should -Be 5   # 2 before, then one summary and one more document
        $Steps.Clear()
        $null = Invoke-Run
        @($Steps | Where-Object { $_ -notlike 'Probe*' }).Count | Should -Be 0
    }

    It 'does not start a document when less is left than the dearest one so far' {
        Set-Chosen (New-Item1 'one'), (New-Item1 'two')
        $Run = Invoke-Run @{ BudgetUsd = 3 }
        $Run.Documents.state | Should -Be @('summarized', 'chosen')
        $Run.Documents[1].reason | Should -BeLike '*not enough*'
    }

    It 'keeps e-mail addresses out of the record' {
        $Script:Checked[0].url = 'https://a.example/one?to=someone@example.org'
        Set-Chosen @{ url = 'https://a.example/one?to=someone@example.org'; pov = 'safetyist' }
        $Run = Invoke-Run
        Get-Content -Raw $Run.RecordPath | Should -Not -BeLike '*someone@*'
    }

    It 'lists a half-done import as incomplete, with what is missing, and does not import it again' {
        Mock -ModuleName AITriad Invoke-WeeklyStep {
            $Script:Steps.Add($Arguments.Step)
            if ($Arguments.Step -eq 'Probe') { return [pscustomobject]@{ ok = $false; docId = ''; refused = $true; error = 'spending limit' } }
            $null = New-Item -ItemType Directory -Force (Join-Path $Script:Sources 'half-doc' 'raw')
            [pscustomobject]@{ ok = $false; docId = ''; refused = $false; error = 'no result, exit code 1' }
        }
        Set-Chosen (New-Item1 'one')
        $Run = Invoke-Run 3>$null
        $Run.Documents[0].state | Should -Be 'incomplete'
        $Run.Documents[0].docId | Should -Be 'half-doc'
        $Run.Documents[0].missing | Should -Be @('snapshot', 'metadata', 'summary')
        $Steps.Clear()
        $Again = Invoke-Run
        $Again.Documents[0].state | Should -Be 'incomplete'
        $Steps | Should -Be @('Probe')
    }

    It 'finds the import a killed run left, and only makes the missing summary' {
        Mock -ModuleName AITriad Invoke-WeeklyStep {
            if ($Arguments.Step -eq 'Probe') { return [pscustomobject]@{ ok = $false; docId = ''; refused = $true; error = 'spending limit' } }
            $Folder = Join-Path $Script:Sources 'killed-doc'
            $null = New-Item -ItemType Directory -Force $Folder
            Set-Content (Join-Path $Folder 'snapshot.md') 's'; Set-Content (Join-Path $Folder 'metadata.json') '{}'
            throw 'killed'
        }
        Set-Chosen (New-Item1 'one')
        { Invoke-Run } | Should -Throw '*killed*'
        Mock -ModuleName AITriad Invoke-WeeklyStep {
            $Script:Steps.Add("$($Arguments.Step) $($Arguments['DocId'])")
            [pscustomobject]@{ ok = $Arguments.Step -ne 'Probe'; docId = ''; refused = $Arguments.Step -eq 'Probe'; error = '' }
        }
        $Run = Invoke-Run 3>$null
        $Steps | Should -Be @('Probe ', 'Summary killed-doc')
        $Run.Documents[0].state | Should -Be 'summarized'
        @($Run.Documents[0].missing).Count | Should -Be 0
    }

    It 'lists a failed summary as incomplete and makes it on the next run' {
        Mock -ModuleName AITriad Invoke-WeeklyStep {
            $Script:Steps.Add($Arguments.Step)
            [pscustomobject]@{ ok = $Arguments.Step -eq 'Import'; docId = 'one'; refused = $Arguments.Step -eq 'Probe'; error = 'boom' }
        }
        Set-Chosen (New-Item1 'one')
        $Run = Invoke-Run
        $Run.Documents[0].state | Should -Be 'incomplete'
        $Run.Documents[0].missing | Should -Be @('summary')
        $Steps.Clear()
        $null = Invoke-Run
        $Steps | Should -Be @('Probe', 'Summary')
    }

    It 'ends a run with the report, and keeps the run result when the report fails' {
        Set-Chosen (New-Item1 'one')
        (Invoke-Run).ReportPath | Should -Be 'report.md'
        Mock -ModuleName AITriad Write-WeeklyReport { throw 'disk full' }
        $Run = Invoke-Run -WarningVariable Warned 3>$null
        $Run.ReportPath | Should -BeNullOrEmpty
        $Run.Documents[0].state | Should -Be 'summarized'
        Should -Invoke -ModuleName AITriad Write-WeeklyReport -Times 2
    }

    It 'makes the report again with no paid step, even from a copy that is behind main' {
        Set-Chosen (New-Item1 'one')
        $null = Invoke-Run
        $Steps.Clear()
        Mock -ModuleName AITriad Invoke-WeeklyGit { throw 'git must not be needed' }
        $Again = Invoke-AITWeeklyCuration -ReportPath $Report -DataRoot $Data -SourcesRoot $Sources -ReportOnly
        $Again.ReportPath | Should -Be 'report.md'
        $Again.SpentUsd | Should -Be 2
        $Steps.Count | Should -Be 0
    }

    It 'refuses a report for <Name>' -ForEach @(
        @{ Name = 'the configured data folder'; More = @{ DataRoot = 'kept/data' }; Message = '*configured folder*' }
        @{ Name = 'a week that never ran'; More = @{ Week = '2020-W01' }; Message = '*no run record*' }
        @{ Name = 'preview too'; More = @{ Preview = $true }; Message = '*-Preview and -ReportOnly*' }
    ) {
        $Run = @{ ReportPath = $Report; DataRoot = $Data; SourcesRoot = $Sources; ReportOnly = $true }
        foreach ($Key in $More.Keys) { $Run[$Key] = if ($Key -eq 'DataRoot') { Join-Path $Dir $More[$Key] } else { $More[$Key] } }
        { Invoke-AITWeeklyCuration @Run } | Should -Throw $Message
    }

    It 'keeps the gap list of a run, and replaces it when -ReportOnly is given another' {
        Script:Set-Chosen @((Script:New-Item1 'one'))
        $Gaps = Join-Path $Dir 'gaps.json'
        Set-Content $Gaps '[{ "id": "skp-1", "url": "" }]'
        $null = Script:Invoke-Run @{ GapsPath = $Gaps }
        $Kept = Join-Path $Dir 'runs' "$(InModuleScope AITriad { Get-WeeklyId }).gaps.json"
        Get-Content -Raw $Kept | Should -BeLike '*skp-1*'
        Set-Content $Gaps '[{ "id": "skp-2", "url": "" }]'
        $null = Invoke-AITWeeklyCuration -ReportPath $Report -DataRoot $Data -SourcesRoot $Sources -ReportOnly -GapsPath $Gaps
        Get-Content -Raw $Kept | Should -BeLike '*skp-2*'
    }

    It 'refuses a gap list that is <Name>, before any paid step' -ForEach @(
        @{ Name = 'not JSON'; Text = 'no'; Message = "*can't be read*" }
        @{ Name = 'without an id'; Text = '[{ "url": "" }]'; Message = '*has no id*' }
    ) {
        Script:Set-Chosen @((Script:New-Item1 'one'))
        $Gaps = Join-Path $Dir 'gaps.json'
        Set-Content $Gaps $Text
        { Script:Invoke-Run @{ GapsPath = $Gaps } } | Should -Throw $Message
        $Script:Steps.Count | Should -Be 0
    }

    It 'puts the environment back' {
        $Before = $env:AI_TRIAD_DATA_ROOT
        Set-Chosen (New-Item1 'one')
        $null = Invoke-Run
        $env:AI_TRIAD_DATA_ROOT | Should -Be $Before
        $env:AITRIAD_AI_SPEND_FILE | Should -BeNullOrEmpty
    }
}

Describe 'The weekly report' -Tag 'enrichment' {
    BeforeEach {
        $Script:Dir = Join-Path $TestDrive ([guid]::NewGuid())
        $Script:RunDir = Join-Path $Dir 'runs'; $Script:Data = Join-Path $Dir 'data'; $Script:Sources = Join-Path $Dir 'sources'
        $null = New-Item -ItemType Directory -Force $RunDir, (Join-Path $Data 'summaries'), (Join-Path $Sources 'doc-a')
        Set-Content (Join-Path $Sources 'doc-a' 'metadata.json') (@{ title = "A [title](http://evil) <b>`nsecond line" } | ConvertTo-Json)
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') (@{ unmapped_concepts = @(
                    @{ concept = 'Agents hide costs from someone@example.org'; suggested_pov = 'skeptic' }
                    @{ concept = 'A moved key point'; reason = "Hallucinated node ID 'x' not found in taxonomy" }
                ) } | ConvertTo-Json -Depth 4)
        $Documents = @(
            @{ url = 'https://a.example/one'; pov = 'skeptic'; state = 'summarized'; docId = 'doc-a'; reason = ''; missing = @(); costUsd = 0.25 }
            @{ url = 'https://a.example/big'; pov = 'skeptic'; state = 'failed'; docId = ''; reason = "import: `n  Goal:     x`n  Error:    Could not fetch (too-large).`n  Location: y"; missing = @(); costUsd = 0 }
            @{ url = 'https://a.example/half'; pov = 'skeptic'; state = 'incomplete'; docId = 'doc-half'; reason = 'the import did not finish'; missing = @('metadata', 'summary'); costUsd = 0 }
            @{ url = 'https://a.example/later'; pov = 'skeptic'; state = 'chosen'; docId = ''; reason = 'left out: not enough of the weekly limit left'; missing = @(); costUsd = 0 }
        )
        Set-Content (Join-Path $RunDir '2026-W53.json') (@{ week = '2026-W53'; budgetUsd = 5; spentUsd = 0.25; documents = $Documents } | ConvertTo-Json -Depth 4)
        Set-Content (Join-Path $RunDir '2026-W53.checked.json') (@{ sources = @(
                    @{ url = 'https://a.example/one'; status = 'accepted'; reason = '' }
                    @{ url = 'https://a.example/unused'; status = 'accepted'; reason = ''; title = 'The unused paper' }
                    @{ url = 'https://a.example/wall'; status = 'paywalled'; reason = 'subscription' }
                    @{ url = 'https://a.example/no'; status = 'refused'; reason = 'already held' }
                ) } | ConvertTo-Json -Depth 4)

        # Seven possible duplicates, given out of order: q7 is nearest and q1 farthest.
        $Script:Duplicates = @(1..7 | ForEach-Object { [pscustomobject]@{ NodeId = "q$_"; Label = "Label $_"; DocumentAlreadySource = ($_ -eq 7); Similarity = $_ / 10 } })
        $Script:Duplicates += [pscustomobject]@{ NodeId = 'words-only'; Label = 'No vector'; DocumentAlreadySource = $false; Similarity = $null }
        Mock -ModuleName AITriad Invoke-UnmappedConceptCuration {
            $Row = { param($Doc, $Index, $Claim) [pscustomobject]@{ GroupId = "g$Index"; DocId = $Doc; ConceptIndex = $Index; Concept = $Claim
                    Checks = @([pscustomobject]@{ Name = 'not_already_present'; Evidence = $Script:Duplicates }) } }
            $Old = & $Row 'older-doc' 0 'Agents hide costs'
            [pscustomobject]@{ Results = @((& $Row 'doc-a' 0 'Agents hide costs from someone@example.org'), $Old, (& $Row 'doc-a' 1 'A moved key point')) }
        }
        Mock -ModuleName AITriad Get-SummariesDir { Join-Path $Script:Data 'summaries' }
        Mock -ModuleName AITriad Test-TaxonomyIntegrity { [pscustomobject]@{ Checks = 9; Issues = 2 } }
        Mock -ModuleName AITriad Get-TaxonomyHealth { [pscustomobject]@{ OrphanNodes = @(1, 2, 3) } }
        # The data copy as a git repository whose main is what HEAD holds.
        function Script:Save-Main {
            param([string]$Subject, [string]$Add)
            if ($Add) { git -C $Script:Data add -- $Add }
            git -C $Script:Data -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=none commit -q --allow-empty -m $Subject
            git -C $Script:Data update-ref refs/remotes/origin/main HEAD
        }
        function Script:New-DataRepo {
            param([string]$Subject = 'start', [string]$Add)
            git init -q $Script:Data
            Script:Save-Main $Subject $Add
        }
        function Script:Get-Page {
            $Path = InModuleScope AITriad -Parameters @{ R = $Script:RunDir; D = $Script:Data; S = $Script:Sources } { Write-WeeklyReport -RunDir $R -Week '2026-W53' -DataRoot $D -SourcesRoot $S }
            Get-Content -Raw $Path
        }
    }

    It 'heads a waiting idea with the short name the summary saved, and keeps the claim' {
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') (@{ unmapped_concepts = @(
                    @{ concept = 'Agents hide costs from their users'; suggested_label = 'Hidden <b> Agent Costs'; suggested_pov = 'skeptic' }
                    @{ concept = 'A moved key point'; reason = "Hallucinated node ID 'x' not found in taxonomy" }
                ) } | ConvertTo-Json -Depth 4)
        $Page = Script:Get-Page
        $Page | Should -Match '\*\*1\. Hidden &lt;b> Agent Costs\*\*\r?\nAgents hide costs from '
        Get-Content -Raw (Join-Path $RunDir '2026-W53.duplicates.md') | Should -BeLike '*## 1. Hidden &lt;b> Agent Costs*'
    }

    It 'counts what the summary check removed, names an emptied camp and never prints the removed text' {
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') (@{ unmapped_concepts = @()
                pov_summaries = @{ skeptic = @{ key_points = @(@{ point = 'Kept sentence.' }) }; safetyist = @{ key_points = @() } }
                fidelity = @{ status = 'checked'; sentences = 6; not_checked = 0; removed = @(
                        @{ id = 'r1'; camp = 'skeptic'; action = 'sentence'; sentences = @(@{ n = 2; text = 'SECRET one.' }); key_point = @{ point = 'Kept sentence. SECRET one.' } }
                        @{ id = 'r2'; camp = 'safetyist'; action = 'point'; sentences = @(@{ n = 1; text = 'SECRET two.' }); key_point = @{ point = 'SECRET two. SECRET three.' } }
                    ) } } | ConvertTo-Json -Depth 8)
        $Page = Get-Page
        $Page | Should -Match '6 of 6 sentences checked, 2 flagged and removed; 1 key point\(s\) shortened, 1 dropped whole, taking 1 unflagged sentence\(s\) with them\. No key point is left for: safetyist\.'
        $Page | Should -Not -Match 'SECRET'
        $Page | Should -Not -Match 'held back'
    }

    It 'holds back only the document that is not fully checked, and says why' {
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') (@{ unmapped_concepts = @(); pov_summaries = @{}
                fidelity = @{ status = 'partial'; sentences = 5; not_checked = 2; removed = @() } } | ConvertTo-Json -Depth 5)
        (Get-Page) | Should -Match '\(`doc-a`\): 3 of 5 sentences checked, 0 flagged and removed; .*\*\*Held back:\*\* 2 of 5 sentences could not be checked\.'
    }

    It 'holds back a summary with no record of the check, or one that cannot be read' {
        (Get-Page) | Should -Match '\(`doc-a`\): \*\*held back\*\*, its summary has no record of the check\.'
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') 'not json'
        (Get-Page 3>$null) | Should -Match '\(`doc-a`\): \*\*held back\*\*, the record of the check could not be read\.'
    }

    It 'does not hold back a summary whose key points are copied sentences' {
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') (@{ unmapped_concepts = @(); pov_summaries = @{ skeptic = @{ key_points = @(@{ point = 'Copied.'; sentence_ids = @('s1') }) } } } | ConvertTo-Json -Depth 6)
        $Page = Get-Page
        $Page | Should -Match '\(`doc-a`\): not checked, its key points are sentences copied from the document\.'
        $Page | Should -Not -Match 'held back'
    }

    It 'says when no gap list was given' {
        Script:Get-Page | Should -BeLike '*## Targeted gaps?*No list of targeted gaps was given for this week.*'
    }

    It 'says of each targeted gap whether a key point of its document links it' {
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') (@{ pov_summaries = @{ skeptic = @{ key_points = @(@{ taxonomy_node_id = 'skp-1' }, @{ taxonomy_node_id = 'saf-7' }, @{ point = 'no node' }) } }
                unmapped_concepts = @() } | ConvertTo-Json -Depth 6)
        Set-Content (Join-Path $Data 'summaries' 'older-doc.json') (@{ pov_summaries = @{ skeptic = @{ key_points = @(@{ taxonomy_node_id = 'skp-5' }) } } } | ConvertTo-Json -Depth 6)
        # Older summaries with a camp, or everything, missing its key points.
        Set-Content (Join-Path $Data 'summaries' 'bare.json') '{ "pov_summaries": { "skeptic": {} } }'
        Set-Content (Join-Path $Data 'summaries' 'empty.json') '{ "doc_id": "empty" }'
        $Tax = New-Item -ItemType Directory -Force (Join-Path $Data 'taxonomy')
        Set-Content (Join-Path $Tax 'skeptic.json') (@{ nodes = @(@{ id = 'skp-1' }, @{ id = 'skp-5' }, @{ id = 'skp-6' }) } | ConvertTo-Json -Depth 3)
        Set-Content (Join-Path $Tax 'safetyist.json') (@{ nodes = @(@{ id = 'saf-7' }) } | ConvertTo-Json -Depth 3)
        Mock -ModuleName AITriad Get-TaxonomyDir { Join-Path $Script:Data 'taxonomy' }
        Mock -ModuleName AITriad Get-TopicFileByPrefix { [ordered]@{ skp = 'skeptic.json'; saf = 'safetyist.json' } }
        ConvertTo-Json @(
            @{ id = 'skp-1'; url = 'https://a.example/one' }
            @{ id = 'skp-1'; url = 'https://a.example/big' }
            @{ id = 'skp-2'; url = 'https://a.example/one' }
            @{ id = 'skp-3'; url = 'https://a.example/big' }
            @{ id = 'skp-4'; url = '' }
        ) | Set-Content (Join-Path $RunDir '2026-W53.gaps.json')
        $Page = Script:Get-Page
        $Page | Should -BeLike '*Linked: 1 of 4 targeted.*'
        # Uncited before the run and not targeted: skp-6 and saf-7, of which this week's document linked saf-7.
        $Page | Should -BeLike '*Comparison: 1 of 2 uncited ideas that were not targeted gained a link.*'
        $Page.Contains('- skp-1: `https://a.example/one` has a key point linked to it.') | Should -BeTrue
        $Page.Contains('- skp-2: `https://a.example/one` was imported but not linked.') | Should -BeTrue
        $Page.Contains('- skp-3: `https://a.example/big` was not summarized.') | Should -BeTrue
        $Page | Should -BeLike '*- skp-4: nothing found.*'
    }

    It 'still makes the report when the gap list is broken, and says so' {
        Set-Content (Join-Path $RunDir '2026-W53.gaps.json') 'not json'
        $Page = InModuleScope AITriad -Parameters @{ R = $Script:RunDir; D = $Script:Data; S = $Script:Sources } { Get-Content -Raw (Write-WeeklyReport -RunDir $R -Week '2026-W53' -DataRoot $D -SourcesRoot $S 3>$null) }
        $Page | Should -BeLike '*The gap list could not be read this run.*## Checks*'
    }

    It 'says that it could not check publication when the data copy is not a git repository, and what the week cost' {
        $Page = Get-Page 3>$null
        $Page | Should -Match 'Whether this week is published could not be checked'
        $Page | Should -Match 'Evidence index: could not be checked'
        $Page | Should -Match '\$0\.25 of the \$5\.00'
    }

    It 'says that nothing is published when main has none of the summaries' {
        Script:New-DataRepo
        $Page = Get-Page 3>$null
        $Page | Should -Match 'Nothing from this week is published'
        $Page | Should -Match 'Evidence index: this week''s documents are not in it'
    }

    It 'says what is published, under which pull request, and how many claims were left out, from the data' {
        $Summary = Join-Path $Data 'summaries' 'doc-a.json'
        $Block = @{ status = 'checked'; sentences = 1; not_checked = 0; removed = @() }
        Set-Content $Summary (@{ unmapped_concepts = @(); fidelity = $Block; factual_claims = @(@{ claim = 'kept' }) } | ConvertTo-Json -Depth 5)
        Script:New-DataRepo -Subject 'week 1 (#246)' -Add 'summaries/doc-a.json'
        # The run's own copy still holds the claim that was taken out before publishing.
        Set-Content $Summary (@{ unmapped_concepts = @(); fidelity = $Block; factual_claims = @(@{ claim = 'kept' }, @{ claim = 'left out' }) } | ConvertTo-Json -Depth 5)
        $Page = Get-Page 3>$null
        $Page.Contains('**Published.** The 1 summary is on main in the data repository (data pull request #246), after the check against their papers.') | Should -BeTrue
        $Page | Should -Match '1 claim\(s\) in these summaries were left out by hand before publishing\.'
        $Page | Should -Not -Match 'Nothing from this week is published'
        $Page | Should -Match 'Evidence index: it names 0 of the 1 published documents\. It has not been rebuilt'
        $Index = New-Item -ItemType Directory -Force (Join-Path $Data 'taxonomy' 'Origin')
        Set-Content (Join-Path $Index 'source_evidence_index.json') '{ "a": { "facts": [ { "doc_id": "doc-a" } ] } }'
        Script:Save-Main 'index' 'taxonomy'
        (Get-Page 3>$null) | Should -Match 'Evidence index: it names 1 of the 1 published documents\.\r?\n'
    }

    It 'says partly published when only some of the week''s summaries are on main' {
        $RunFile = Join-Path $RunDir '2026-W53.json'
        $Record = Get-Content -Raw $RunFile | ConvertFrom-Json
        $Record.documents += [pscustomobject]@{ url = 'https://a.example/two'; pov = 'skeptic'; state = 'summarized'; docId = 'doc-b'; reason = ''; missing = @(); costUsd = 0 }
        Set-Content $RunFile ($Record | ConvertTo-Json -Depth 4)
        $Block = @{ status = 'checked'; sentences = 1; not_checked = 0; removed = @() }
        foreach ($Id in 'doc-a', 'doc-b') { Set-Content (Join-Path $Data 'summaries' "$Id.json") (@{ unmapped_concepts = @(); fidelity = $Block } | ConvertTo-Json -Depth 5) }
        Script:New-DataRepo -Add 'summaries/doc-a.json'
        $Page = Get-Page 3>$null
        $Page.Contains('**Partly published.** 1 of 2 summaries are on main in the data repository, after the check against their papers.') | Should -BeTrue
    }

    It 'does not say a published summary was checked when its check is <Name>' -ForEach @(
        @{ Name = 'missing'; Block = $null }
        @{ Name = 'partial'; Block = @{ status = 'partial'; sentences = 2; not_checked = 1; removed = @() } }
    ) {
        $Summary = @{ unmapped_concepts = @() }
        if ($Block) { $Summary.fidelity = $Block }
        Set-Content (Join-Path $Data 'summaries' 'doc-a.json') ($Summary | ConvertTo-Json -Depth 5)
        Script:New-DataRepo -Add 'summaries/doc-a.json'
        $Page = Get-Page 3>$null
        $Page.Contains('**Published.** The 1 summary is on main in the data repository.') | Should -BeTrue
        $Page | Should -Not -Match 'after the check'
    }

    It 'fetches, so a summary merged from another clone is reported as published' {
        $Remote = Join-Path $Dir 'remote.git'; $Other = Join-Path $Dir 'other'
        git init -q --bare -b main $Remote
        Script:New-DataRepo
        git -C $Data remote add origin $Remote
        git -C $Data push -q origin HEAD:main
        git clone -q $Remote $Other 2>$null
        $null = New-Item -ItemType Directory -Force (Join-Path $Other 'summaries')
        Copy-Item (Join-Path $Data 'summaries' 'doc-a.json') (Join-Path $Other 'summaries' 'doc-a.json')
        git -C $Other add -- summaries/doc-a.json
        git -C $Other -c user.name=t -c user.email=t@t -c commit.gpgsign=false -c core.hooksPath=none commit -q -m 'Week (#7)'
        git -C $Other -c core.hooksPath=none push -q origin HEAD:main
        $Page = Get-Page 3>$null
        $Page.Contains('**Published.** The 1 summary is on main in the data repository (data pull request #7).') | Should -BeTrue
    }

    It 'puts each source in its own section' {
        $Page = Get-Page
        $Sections = @{}
        foreach ($Part in $Page -split '(?m)^## ') { $Sections[($Part -split "`n")[0] -replace ' \(\d+\)$'] = $Part }
        $Sections['Came in: imported and summarized'] | Should -Match 'doc-a'
        $Sections['Not finished for lack of budget'] | Should -Match 'later'
        $Sections['Incomplete or failed'] | Should -Match 'big`: Could not fetch \(too-large\)\.'
        $Sections['Incomplete or failed'] | Should -Match '`doc-half` is missing: metadata, summary'
        $Sections['Incomplete or failed'] | Should -Not -Match 'Location:'
        $Sections['Refused'] | Should -Match 'a\.example/no`: already held'
        $Sections['Not taken: needs a look or paywalled'] | Should -Match 'wall` \(paywalled\): subscription'
        $Sections['Not chosen, though accepted'] | Should -Match 'The unused paper, `https://a\.example/unused`: no reason for leaving it out was saved\.'
        $Sections['Not chosen, though accepted'] | Should -Not -Match 'a\.example/one'
    }

    It 'shows the five nearest ideas, nearest first, counts the rest and keeps them all in a second file' {
        $Page = Get-Page
        @([regex]::Matches($Page, '(?m)^- (q\d|words-only) ').ForEach({ $_.Groups[1].Value })) | Should -Be @('q7', 'q6', 'q5', 'q4', 'q3')
        $Page | Should -Match '- 3 more, in `2026-W53\.duplicates\.md`'
        $Page | Should -Match 'q7 Label 7 \(already lists this document as a source\)'
        $All = Get-Content -Raw (Join-Path $RunDir '2026-W53.duplicates.md')
        @([regex]::Matches($All, '(?m)^- (q\d|words-only) ').ForEach({ $_.Groups[1].Value })) | Should -Be @('q7', 'q6', 'q5', 'q4', 'q3', 'q2', 'q1', 'words-only')
    }

    It 'counts every supporting document, names the suggested camp and leaves moved key points out' {
        $Page = Get-Page
        $Page | Should -Match 'Suggested camp: skeptic\. Supported by 2 document\(s\), 1 of them from this week\.'
        $Page | Should -Match 'Not listed: 1 key point\(s\)'
        $Page | Should -Not -Match 'A moved key point'
    }

    It 'shows a long claim uncut, with the title of each source document' {
        $Script:Long = 'x' * 600
        Mock -ModuleName AITriad Invoke-UnmappedConceptCuration {
            [pscustomobject]@{ Results = @([pscustomobject]@{ GroupId = 'g0'; DocId = 'doc-a'; ConceptIndex = 0; Concept = $Script:Long
                        Checks = @([pscustomobject]@{ Name = 'not_already_present'; Evidence = @() }) }) }
        }
        $Page = Get-Page
        $Page | Should -Match ([regex]::Escape("**1. $Long**"))
        $Page | Should -Match '(?m)^Source: A .* second line \(`doc-a`\)$'
    }

    It 'holds no e-mail address and no live link or HTML from an imported page' {
        $Page = Get-Page
        $Page | Should -Not -Match 'someone@'
        $Page | Should -Match ([regex]::Escape('A \[title\](`http://evil)` &lt;b> second line'))
    }

    It 'leaves no live link for <Name>' -ForEach @(
        @{ Name = 'a link whose brackets are already escaped'; Text = 'a \[x\](http://evil) b'; Expected = 'a \\\[x\\\](`http://evil)` b' }
        @{ Name = 'a bare address'; Text = 'see https://evil.example/a and www.evil.example'; Expected = 'see `https://evil.example/a` and `www.evil.example`' }
        @{ Name = 'an address with a backtick before it'; Text = '`http://evil'; Expected = '''`http://evil`' }
    ) {
        InModuleScope AITriad -Parameters @{ Text = $Text } { ConvertTo-WeeklyReportText $Text } | Should -BeExactly $Expected
    }

    It 'holds no e-mail address from a source address' {
        $Path = Join-Path $RunDir '2026-W53.checked.json'
        Set-Content $Path ((Get-Content -Raw $Path) -replace 'a\.example/(no|wall|unused)', 'a.example/$1?to=someone@example.org')
        $Page = Get-Page
        $Page | Should -Match ([regex]::Escape('a.example/no?to=[e-mail removed]'))
        $Page | Should -Not -Match 'someone@'
    }

    It 'reports the checks, and says so when one did not run' {
        $Page = Get-Page
        $Page | Should -Match 'for the whole taxonomy, not for this week'
        $Page | Should -Match 'Integrity check: 9 checks, 2 issue\(s\)'
        $Page | Should -Match 'Health check: 3 idea\(s\)'
        $Page | Should -Match 'Evidence index: '
        Mock -ModuleName AITriad Test-TaxonomyIntegrity { throw 'broken' }
        (Get-Page 3>$null) | Should -Match 'Integrity check: \*\*did not run'
        Mock -ModuleName AITriad Get-TaxonomyHealth { throw 'broken' }
        Mock -ModuleName AITriad Invoke-UnmappedConceptCuration { throw 'broken' }
        $Page = Get-Page 3>$null
        $Page | Should -Match 'Health check: \*\*did not run'
        $Page | Should -Match 'This list could not be made'
    }
}

Describe 'The weekly probe step' -Tag 'enrichment' {
    It 'is refused at a limit of 0, in a real child session' {
        $Spend = Join-Path $TestDrive 'probe.json'
        Set-Content $Spend '{ "limitUsd": 0, "spentUsd": 0 }'
        $Saved = $env:AITRIAD_AI_SPEND_FILE
        try {
            $env:AITRIAD_AI_SPEND_FILE = $Spend
            $Answer = InModuleScope AITriad { Invoke-WeeklyStep @{ Step = 'Probe' } 3>$null }
        }
        finally { $env:AITRIAD_AI_SPEND_FILE = $Saved }
        $Answer.refused | Should -BeTrue
    }
}
