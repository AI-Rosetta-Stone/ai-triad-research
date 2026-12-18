# Tag: ingestion (t/1298)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The FIRE path's 'no summary' failure carries its cause (CL p/70#382, #386): the stage, parse_failed, the reply length (so an empty reply is
    distinguishable from prose) and the first 200 characters, and the raw reply is kept as <doc>-fire.debug-raw.txt beside the summaries.
    Also the batch density metric falls back to the snapshot's words (no metadata.json in the corpus has word_count).
#>

BeforeAll {
    # t/2238, t/2241: point the data root at a throwaway directory BEFORE anything else, and prove it after the import (a mock that does not take must not reach real data).
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
}

AfterAll {
    Exit-IsolatedDataRoot
}

Describe 'Invoke-SummaryPipeline FIRE failure cause' -Tag 'ingestion' {
    BeforeAll {
        function script:RunFire([string]$Reply, [string]$Dir, [string]$Doc) {
            InModuleScope AITriad -Parameters @{ Reply = $Reply; Dir = $Dir; Doc = $Doc } {
                Mock Test-FireRequired { @{ ShouldFire = $false; Reason = 'test' } }
                Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = $Reply; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed'; parse_failed = $true } } }
                Mock Get-SummariesDir { $Dir }
                Invoke-SummaryPipeline -SnapshotText 'A short document body.' -DocId $Doc -Metadata ([pscustomobject]@{ title = 'T' }) -ApiKey 'k' -TaxonomyVersion 'test' `
                    -SystemPromptTemplate 'System prompt.' -OutputSchema '{}' -TaxonomyJsonOverride 'x' -IterativeExtraction -WarningAction SilentlyContinue -Model 'gemini-test'  # model-lint:allow-nonselect (mock-only backend id)
            }
        }
    }
    It 'says parse_failed with length 0 for an EMPTY reply, and keeps an empty debug file' {
        $d = Join-Path $TestDrive 'a'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $r = RunFire '' $d 'empty-doc'
        $r.Success | Should -BeFalse
        $r.Error | Should -Match 'No summary produced: FIRE initial extraction parse_failed \(empty reply, 0 character\(s\)\)'
        $r.Stage | Should -Be 'fire-initial-extraction'; $r.TerminationReason | Should -Be 'parse_failed'; $r.ReplyLength | Should -Be 0; $r.ReplyHead | Should -Be ''
        Test-Path -LiteralPath (Join-Path $d 'empty-doc-fire.debug-raw.txt') | Should -BeTrue
        (Get-Item -LiteralPath (Join-Path $d 'empty-doc-fire.debug-raw.txt')).Length | Should -Be 0
    }
    It 'says parse_failed with the length and the head for a PROSE reply, and saves the raw reply' {
        $d = Join-Path $TestDrive 'b'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $prose = 'I am sorry, but this document is about music and contains no claims that fit the taxonomy. ' * 5
        $r = RunFire $prose $d 'prose-doc'
        $r.Error | Should -Match "No summary produced: FIRE initial extraction parse_failed \(reply was not valid JSON, $($prose.Length) character\(s\)\)"
        $r.ReplyLength | Should -Be $prose.Length
        $r.ReplyHead.Length | Should -Be 200; $r.ReplyHead | Should -BeLike 'I am sorry*'
        (Get-Content -Raw -LiteralPath (Join-Path $d 'prose-doc-fire.debug-raw.txt')) | Should -Match 'document is about music'
    }
    It 'defaults the reason to parse_failed when the FIRE stats carry no termination_reason' {
        $d = Join-Path $TestDrive 'd'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $r = InModuleScope AITriad -Parameters @{ Dir = $d } {
            Mock Test-FireRequired { @{ ShouldFire = $false; Reason = 'test' } }
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = 'oops'; Backend = 'gemini-test'; FireStats = @{ some_other_key = 1 } } }
            Mock Get-SummariesDir { $Dir }
            Invoke-SummaryPipeline -SnapshotText 'A short document body.' -DocId 'nostat-doc' -Metadata ([pscustomobject]@{ title = 'T' }) -ApiKey 'k' -TaxonomyVersion 'test' `
                -SystemPromptTemplate 'System prompt.' -OutputSchema '{}' -TaxonomyJsonOverride 'x' -IterativeExtraction -WarningAction SilentlyContinue -Model 'gemini-test'  # model-lint:allow-nonselect mocked pipeline, no call
        }
        $r.TerminationReason | Should -Be 'parse_failed'
        $r.Error | Should -Match 'FIRE initial extraction parse_failed'
    }
    It 'tells a whitespace-only reply from an empty one' {
        $d = Join-Path $TestDrive 'c'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        (RunFire "  `n " $d 'ws-doc').Error | Should -Match 'whitespace-only reply, 4 character\(s\)'
    }
}

Describe 'Get-BatchDocumentMetric word count' -Tag 'ingestion' {
    BeforeAll {
        $script:Src = Join-Path $TestDrive 'sources'
        foreach ($id in 'with-meta', 'no-meta') {
            $dir = Join-Path $script:Src $id; New-Item -ItemType Directory -Force -Path $dir | Out-Null
            [System.IO.File]::WriteAllText((Join-Path $dir ('snap' + 'shot.md')), "one two three four five six seven eight nine ten`n`nand more words here.`n")
        }
        [System.IO.File]::WriteAllText((Join-Path $script:Src 'with-meta/metadata.json'), '{"word_count": 500}')
        [System.IO.File]::WriteAllText((Join-Path $script:Src 'no-meta/metadata.json'), '{"title":"T"}')
    }
    It 'uses metadata word_count when present' {
        $m = InModuleScope AITriad -Parameters @{ Src = $script:Src } { Get-BatchDocumentMetric -Result ([pscustomobject]@{ DocId = 'with-meta'; TotalPoints = 5; FactualCount = 5; UnmappedCount = 0; ElapsedSecs = 1; ChunkCount = 1 }) -SourcesDir $Src }
        $m.word_count | Should -Be 500; $m.word_count_source | Should -Be 'metadata'; $m.claims_per_1k | Should -Be 20
    }
    It 'falls back to the snapshot words counted the way the summary pipeline counts them, so the density is not null' {
        $m = InModuleScope AITriad -Parameters @{ Src = $script:Src } { Get-BatchDocumentMetric -Result ([pscustomobject]@{ DocId = 'no-meta'; TotalPoints = 3; FactualCount = 1; UnmappedCount = 0; ElapsedSecs = 1; ChunkCount = 1 }) -SourcesDir $Src }
        $m.word_count_source | Should -Be 'snapshot'
        $expected = InModuleScope AITriad -Parameters @{ Src = $script:Src } { ((Read-SnapshotForModel -Path (Join-Path $Src 'no-meta' ('snap' + 'shot.md')) -CallerName t) -split '\s+').Count }
        $m.word_count | Should -Be $expected; $m.word_count | Should -BeGreaterThan 10
        $m.claims_per_1k | Should -Not -BeNullOrEmpty
    }
}

Describe 'Invoke-PipelineFireExtractionWithRetry (t/2399)' -Tag 'ingestion' {
    BeforeAll {
        function script:Ok { @{ Summary = [pscustomobject]@{ factual_claims = @() }; RawText = '{}'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'all_confident' } } }
        function script:Bad([string]$Reply = 'not json') { @{ Summary = $null; RawText = $Reply; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed'; parse_failed = $true } } }
    }
    It 'a first-time success is one call and adds no key to FireStats' {
        InModuleScope AITriad {
            Mock Invoke-IterativeExtraction { @{ Summary = [pscustomobject]@{ x = 1 }; RawText = '{}'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'all_confident' } } }
            $r = Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -DocId 'd'  # model-lint:allow-nonselect mocked
            Should -Invoke Invoke-IterativeExtraction -Times 1 -Exactly
            $r.FireStats.ContainsKey('parse_attempts') | Should -BeFalse
            $r.Summary.x | Should -Be 1
        }
    }
    It 'a parse failure is retried once, WARNs once naming the document, and a later success is returned with the try count' {
        InModuleScope AITriad {
            $script:Calls = 0
            Mock Invoke-IterativeExtraction {
                $script:Calls++
                if ($script:Calls -eq 1) { @{ Summary = $null; RawText = 'oops'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed'; parse_failed = $true } } }
                else { @{ Summary = [pscustomobject]@{ x = 2 }; RawText = '{}'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'all_confident' } } }
            }
            $w = @(Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -DocId 'my-doc' 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })  # model-lint:allow-nonselect mocked
            $r = Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -DocId 'my-doc' -WarningAction SilentlyContinue  # model-lint:allow-nonselect mocked
            @($w).Count | Should -Be 1
            "$($w[0])" | Should -Match "'my-doc' was not valid JSON \(4 character\(s\)\); retrying \(attempt 2 of 2\)"
            $script:Calls | Should -Be 3   # 2 calls for the first invocation (fail, ok), 1 for the second (ok, no retry needed)
            $r.Summary.x | Should -Be 2
        }
    }
    It 'every attempt failing returns the last result with FireStats.parse_attempts and parse_retries, after exactly MaxAttempts calls' {
        InModuleScope AITriad {
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = 'still not json'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed'; parse_failed = $true } } }
            $r = Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -DocId 'd' -MaxAttempts 3 -WarningAction SilentlyContinue  # model-lint:allow-nonselect mocked
            Should -Invoke Invoke-IterativeExtraction -Times 3 -Exactly
            $r.Summary | Should -BeNullOrEmpty
            $r.FireStats.parse_attempts | Should -Be 3
            $r.FireStats.parse_retries | Should -Be 2
        }
    }
    It 'every attempt is made with the same Model, Temperature, MaxTokens, prompt and system instruction' {
        InModuleScope AITriad {
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = 'x'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed' } } }
            $null = Invoke-PipelineFireExtractionWithRetry -Prompt 'the-prompt' -SystemInstruction 'the-system' -Model 'gemini-test' -ApiKey 'the-key' -Temperature 0.37 -MaxTokens 12345 -DocId 'd' -WarningAction SilentlyContinue  # model-lint:allow-nonselect mocked
            Should -Invoke Invoke-IterativeExtraction -Times 2 -Exactly -ParameterFilter { $Prompt -ceq 'the-prompt' -and $SystemInstruction -ceq 'the-system' -and $Model -ceq 'gemini-test' -and $ApiKey -ceq 'the-key' -and $Temperature -eq 0.37 -and $MaxTokens -eq 12345 }
        }
    }
    It 'the exhausted-attempts message is a WARNING (not verbose) and names the document and the attempt count' {
        InModuleScope AITriad {
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = 'abc'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed' } } }
            $w = @(Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -DocId 'give-up-doc' 3>&1 | Where-Object { $_ -is [System.Management.Automation.WarningRecord] })  # model-lint:allow-nonselect mocked
            @($w).Count | Should -Be 2
            "$($w[1])" | Should -Match "'give-up-doc' was not valid JSON after 2 attempt\(s\) \(3 character\(s\) on the last\); the document is reported failed"
        }
    }
    It 'MaxAttempts 1 does not retry' {
        InModuleScope AITriad {
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = 'x'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed' } } }
            $null = Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -MaxAttempts 1 -WarningAction SilentlyContinue  # model-lint:allow-nonselect mocked
            Should -Invoke Invoke-IterativeExtraction -Times 1 -Exactly
        }
    }
    It 'a null summary with another termination reason is NOT retried' {
        InModuleScope AITriad {
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = ''; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'no_claims' } } }
            $r = Invoke-PipelineFireExtractionWithRetry -Prompt 'p' -SystemInstruction 's' -Model 'gemini-test' -ApiKey 'k' -DocId 'd'  # model-lint:allow-nonselect mocked
            Should -Invoke Invoke-IterativeExtraction -Times 1 -Exactly
            $r.FireStats.ContainsKey('parse_attempts') | Should -BeFalse
        }
    }
    It 'the pipeline reports a document that fails every attempt as failed, with ParseAttempts, after two billed calls' {
        $d = Join-Path $TestDrive 'retry'; New-Item -ItemType Directory -Force -Path $d | Out-Null
        $r = InModuleScope AITriad -Parameters @{ Dir = $d } {
            Mock Test-FireRequired { @{ ShouldFire = $false; Reason = 'test' } }
            Mock Invoke-IterativeExtraction { @{ Summary = $null; RawText = 'prose'; Backend = 'gemini-test'; FireStats = @{ termination_reason = 'parse_failed'; parse_failed = $true } } }
            Mock Get-SummariesDir { $Dir }
            $x = Invoke-SummaryPipeline -SnapshotText 'A short document body.' -DocId 'retry-doc' -Metadata ([pscustomobject]@{ title = 'T' }) -ApiKey 'k' -TaxonomyVersion 'test' `
                -SystemPromptTemplate 'System prompt.' -OutputSchema '{}' -TaxonomyJsonOverride 'x' -IterativeExtraction -WarningVariable pw -WarningAction SilentlyContinue -Model 'gemini-test'  # model-lint:allow-nonselect mocked
            Should -Invoke Invoke-IterativeExtraction -Times 2 -Exactly
            (@($pw) | ForEach-Object { "$_" }) -join ' | ' | Should -Match "'retry-doc' was not valid JSON"
            $x
        }
        $r.Success | Should -BeFalse
        $r.ParseAttempts | Should -Be 2
        $r.Stage | Should -Be 'fire-initial-extraction'
    }
}