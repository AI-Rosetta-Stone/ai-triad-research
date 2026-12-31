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
    $Script:Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    Import-Module (Join-Path $Script:Root 'scripts' 'AITriad' 'AITriad.psd1') -Force -WarningAction SilentlyContinue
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

    It 'puts the environment back' {
        $Before = $env:AI_TRIAD_DATA_ROOT
        Set-Chosen (New-Item1 'one')
        $null = Invoke-Run
        $env:AI_TRIAD_DATA_ROOT | Should -Be $Before
        $env:AITRIAD_AI_SPEND_FILE | Should -BeNullOrEmpty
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
