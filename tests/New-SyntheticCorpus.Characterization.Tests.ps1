# Tag: ingestion (t/3652)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Characterization pins for New-SyntheticCorpus (t/3652), before its complexity refactor.
.NOTES
    Each scenario runs the command on fixture prompts and is pinned whole: every message with its colour, verbose line and
    warning in order; the error; each Python and AI call with its arguments; the result; and every file left in the
    synthetic folder. The expected lines are in fixtures/new-synthetic-corpus/expected.txt.
    Python, the AI call, prices, the clock and the random model pick are stand-ins. Names that start with 'p-' run the
    real ForEach-Object -Parallel workers, which load a stand-in module folder.
    Re-record (only on the ORIGINAL code) with $env:SC_RECORD_FILE set to a file path.
#>

BeforeDiscovery {
    $script:ScenarioNames = @(
        'pilot', 'full', 'full-one-pov', 'no-mode', 'script-missing', 'python3', 'python-notes', 'python-fails', 'no-prompts', 'no-synthetic-folder'
        'hundred-prompts', 'over-a-hundred', 'groups', 'two-models', 'options'
        'answers', 'usage', 'short-hash', 'rate-line', 'rate-line-throws', 'rate-line-skipped-by-failure'
        'resume-corpus', 'resume-bad-corpus', 'resume-checkpoints', 'resume-checkpoints-empty', 'reset-checkpoint', 'all-done'
        'cap-refused', 'cap-equal', 'cap-forced', 'cap-default-long', 'cap-default-at-limit', 'cap-default-over-limit', 'cap-halts', 'cap-halts-replace', 'cap-counts-remaining'
        'merge', 'merge-same-hash', 'merge-no-entries', 'replace', 'replace-resumes'
        'p-answers', 'p-usage', 'p-short-hash', 'p-groups', 'p-two-models', 'p-resume', 'p-merge', 'p-halts', 'p-halts-replace', 'p-all-done'
    )
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    . (Join-Path $PSScriptRoot 'HostCapture.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot

    $FixtureDir = Join-Path $PSScriptRoot 'fixtures' 'new-synthetic-corpus'
    InModuleScope AITriad -Parameters @{ FixtureDir = $FixtureDir; TestDir = $PSScriptRoot; RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path } {
        param($FixtureDir, $TestDir, $RepoRoot)
        . (Join-Path $FixtureDir 'NewSyntheticCorpusFixtures.ps1')
        . (Join-Path $FixtureDir 'StandInApi.ps1')
        . (Join-Path $TestDir 'HostCapture.ps1')
        foreach ($Name in 'New-ScPrompt', 'New-ScEntry', 'Set-ScCorpus', 'Set-ScCheckpoint', 'Set-ScWorkerModule', 'Format-ScText', 'Get-ScFileLine', 'Invoke-ScScenario', 'Invoke-ScApi', 'Get-HostCaptureParts') {
            Set-Item "function:script:$Name" (Get-Item "function:$Name").ScriptBlock
        }
        # Module functions, not mocks: they write to the error stream as the real command does.
        function script:Invoke-ScPython {
            param([string]$As, [string[]]$Rest)
            [System.AppDomain]::CurrentDomain.GetData('ScCalls').Enqueue("$As|$($Rest -join ' ')")
            foreach ($Note in $script:ScPythonNotes) { Write-Error $Note }
            $global:LASTEXITCODE = $script:ScPythonExit
            $script:ScPromptJson.Substring(0, 5); $script:ScPromptJson.Substring(5)
        }
        function script:python { Invoke-ScPython 'PYTHON' $args }
        function script:python3 { Invoke-ScPython 'PYTHON3' $args }
        $script:ScFixtureDir = $FixtureDir
        $script:ScRepoRoot = $RepoRoot
        $script:ScKeep = @{ RepoRoot = $script:RepoRoot; ModuleRoot = $script:ModuleRoot }
    }

    $script:Expected = @{}
    $ExpectedFile = Join-Path $FixtureDir 'expected.txt'
    if (Test-Path $ExpectedFile) {
        $Current = $null
        foreach ($Line in [System.IO.File]::ReadAllLines($ExpectedFile)) {
            if ($Line -match '^### (\S+)$') { $Current = $Matches[1]; $script:Expected[$Current] = [System.Collections.Generic.List[string]]::new() }
            elseif ($Current) { $script:Expected[$Current].Add($Line) }
        }
    }
    if ($env:SC_RECORD_FILE) { [System.IO.File]::WriteAllText($env:SC_RECORD_FILE, '') }
}

AfterAll {
    [System.AppDomain]::CurrentDomain.SetData('ScCalls', $null)
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'New-SyntheticCorpus characterization (t/3652)' -Tag 'ingestion' {

    BeforeEach {
        Register-HostCaptureMock
        InModuleScope AITriad -Parameters @{ Drive = (Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))) } {
            param($Drive)
            $script:ScDrive = $Drive
            $script:ScSynthetic = Join-Path $Drive 'synthetic'
            $null = New-Item -ItemType Directory -Path $script:ScSynthetic
            $script:RepoRoot = $script:ScKeep.RepoRoot; $script:ModuleRoot = $script:ScKeep.ModuleRoot
            $script:ScPythonExit = 0; $script:ScPythonNotes = @()
            $script:ScNow = [datetime]::new(2026, 1, 2, 3, 4, 5, [System.DateTimeKind]::Utc)
            [System.AppDomain]::CurrentDomain.SetData('ScCalls', [System.Collections.Concurrent.ConcurrentQueue[string]]::new())

            Mock Get-TaxonomyDir { $script:ScDrive }
            Mock Get-Date { $script:ScNow.ToLocalTime() }
            Mock Get-Random { [System.AppDomain]::CurrentDomain.GetData('ScCalls').Enqueue("RANDOM|$Minimum|$Maximum"); $Maximum - 1 }
            Mock Get-ClaimModelPrice { if ($Model -eq 'gemini-3.5-flash-lite') { [pscustomobject]@{ InputPer1M = 1.0; OutputPer1M = 10.0 } } else { [pscustomobject]@{ InputPer1M = 3.0; OutputPer1M = 4.0 } } }
            # Each call takes three seconds of the stand-in clock.
            Mock Invoke-AIApi { $script:ScNow = $script:ScNow.AddSeconds(3); Invoke-ScApi -SystemInstruction $SystemInstruction -Prompt $Prompt -Model $Model -Temperature $Temperature -JsonMode ([bool]$JsonMode) -MaxTokens $MaxTokens }
        }
    }

    It 'does the same as the original: <_>' -ForEach $script:ScenarioNames {
        $Name = $_
        $Actual = @(InModuleScope AITriad -Parameters @{ Name = $Name } {
                param($Name)
                $Pilot = @{ PilotNodes = 'acc-beliefs-001', 'saf-desires-002' }
                $Workers = $Pilot + @{ Concurrency = 2 }
                $Ample = @{ MaxCostUsd = 5 }
                $Pair = @((New-ScPrompt 'acc-beliefs-001' 'hash-0001'), (New-ScPrompt 'saf-desires-002' 'hash-0002'))
                $Answers = @('two', 'null', 'no-text', 'empty', 'garbage', 'json-null', 'truncated', 'strings', 'objects', 'single', 'other-shape', 'some-blank', 'none', 'throws')
                $AnswerPrompts = @($Answers | ForEach-Object { New-ScPrompt "acc-$_-001" "hash-$_" $_ })
                $UsagePrompts = @('no-usage', 'null-usage', 'bad-usage', 'thoughts', 'no-thoughts' | ForEach-Object { New-ScPrompt "acc-$_-001" "hash-$_" $_ })
                $GroupPrompts = @(
                    (New-ScPrompt 'skp-beliefs-001' 'hash-0001' -Archetype 'b-arch' -Audience 'policy makers')
                    (New-ScPrompt 'acc-beliefs-001' 'hash-0002' -Archetype 'b-arch')
                    (New-ScPrompt 'acc-beliefs-001' 'hash-0003' -Archetype 'a-arch' -Audience 'press')
                    (New-ScPrompt 'saf-beliefs-001' 'hash-0004' -Archetype 'b-arch' -Audience 'policy makers' -Count 3)
                )
                # The first prompt costs 1 USD, so the second would cross a 1 USD cap.
                $DearPrompts = @((New-ScPrompt 'acc-beliefs-001' 'hash-0001' 'dear'), (New-ScPrompt 'acc-beliefs-002' 'hash-0002'), (New-ScPrompt 'acc-beliefs-003' 'hash-0003' -Archetype 'z-later'))
                $Old = @((New-ScEntry 'acc-beliefs-001' 'old-hash-1' 'Old one.'), (New-ScEntry 'acc-beliefs-009' 'old-hash-9' 'Other node.'), (New-ScEntry 'acc-beliefs-001' '' 'No hash.'))

                if ($Name -like 'p-*') { Set-ScWorkerModule }
                switch ($Name) {
                    'pilot' { Invoke-ScScenario $Pilot $Pair }
                    'full' { Invoke-ScScenario @{ Full = $true } $Pair }
                    'full-one-pov' { Invoke-ScScenario @{ Full = $true; Pov = 'saf' } $Pair }
                    'no-mode' { Invoke-ScScenario @{} $Pair }
                    'script-missing' { $script:RepoRoot = $script:ScDrive; Invoke-ScScenario $Pilot $Pair }
                    'python3' { Mock Get-Command { $null } -ParameterFilter { "$Name" -eq 'python' }; Invoke-ScScenario $Pilot $Pair }
                    'python-notes' { $script:ScPythonNotes = 'note one', 'note two'; Invoke-ScScenario $Pilot $Pair }
                    'python-fails' { $script:ScPythonNotes = @('no such file'); $script:ScPythonExit = 3; Invoke-ScScenario $Pilot $Pair }
                    'no-prompts' { Invoke-ScScenario $Pilot @() }
                    'no-synthetic-folder' { Remove-Item $script:ScSynthetic; Invoke-ScScenario $Pilot $Pair }
                    { $_ -in 'hundred-prompts', 'over-a-hundred' } {
                        $Many = @(1..$(if ($Name -eq 'hundred-prompts') { 100 } else { 101 }) | ForEach-Object { New-ScPrompt 'acc-beliefs-001' "hash-$_" })
                        Set-ScCorpus 'acc' @($Many | Select-Object -Skip 1 | ForEach-Object { New-ScEntry $_.node_id $_.prompt_hash 'Done.' })
                        Invoke-ScScenario $Pilot $Many | Where-Object { $_ -notmatch 'skipped \(already|"Done\."' }
                    }
                    'groups' { Invoke-ScScenario ($Pilot + $Ample) $GroupPrompts }
                    'two-models' { Invoke-ScScenario ($Pilot + @{ Models = 'gemini-3.5-flash-lite', 'gemini-3.5-flash' }) $Pair }
                    'options' { Invoke-ScScenario ($Pilot + @{ Temperature = 0.25; MaxCostUsd = 5; CandidatesPerNode = 7 }) $Pair }

                    'answers' { Invoke-ScScenario ($Pilot + $Ample) $AnswerPrompts }
                    'usage' { Invoke-ScScenario ($Pilot + $Ample) $UsagePrompts }
                    'short-hash' { Invoke-ScScenario $Pilot @((New-ScPrompt 'acc-beliefs-001' 'short'), (New-ScPrompt 'acc-beliefs-002' 'hash-0002')) }
                    'rate-line' { Invoke-ScScenario ($Pilot + $Ample) @(@(1..21 | ForEach-Object { New-ScPrompt 'acc-beliefs-001' "hash-00$_" 'none' })) }
                    'rate-line-throws' { Invoke-ScScenario ($Pilot + $Ample) @(1..20 | ForEach-Object { New-ScPrompt 'acc-beliefs-001' "hash-00$_" $(if ($_ -eq 20) { 'throws' } else { 'none' }) }) }
                    'rate-line-skipped-by-failure' { Invoke-ScScenario ($Pilot + $Ample) @(1..20 | ForEach-Object { New-ScPrompt 'acc-beliefs-001' "hash-00$_" $(if ($_ -eq 20) { 'garbage' } else { 'none' }) }) }

                    'resume-corpus' { Set-ScCorpus 'acc' @((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Done.')); Invoke-ScScenario $Pilot $Pair }
                    'resume-bad-corpus' { '{ broken' | Set-Content (Join-Path $script:ScSynthetic 'corpus_acc.json'); Set-ScCorpus 'saf' @((New-ScEntry 'saf-desires-002' 'hash-0002' 'Done.')); Invoke-ScScenario $Pilot $Pair }
                    'resume-checkpoints' {
                        Set-ScCheckpoint 'arch_' @(
                            '{"prompt_hash":"hash-0001","node_id":"acc-beliefs-001","entries":[{"node_id":"acc-beliefs-001","statement":"Saved one.","prompt_hash":"hash-0001"},{"node_id":"acc-beliefs-001","statement":"Saved two.","prompt_hash":"hash-0001"}]}'
                            '', '{ broken', '{"prompt_hash":"abc","node_id":"skp-beliefs-001","entries":[{"node_id":"skp-beliefs-001","statement":"Short hash.","prompt_hash":"abc"}]}')
                        Set-ScCheckpoint 'seq' @('{"prompt_hash":"","node_id":"saf-beliefs-007","entries":[{"node_id":"saf-beliefs-007","statement":"No hash.","prompt_hash":""}]}', '{"node_id":"saf-beliefs-008"}', '{"prompt_hash":"hash-0008","node_id":"saf-beliefs-010","entries":null}')
                        Invoke-ScScenario $Pilot $Pair
                    }
                    'resume-checkpoints-empty' { Set-ScCheckpoint 'seq' @(''); Invoke-ScScenario $Pilot $Pair }
                    'reset-checkpoint' {
                        Set-ScCheckpoint 'seq' @('{"prompt_hash":"hash-0001","node_id":"acc-beliefs-001","entries":[{"node_id":"acc-beliefs-001","statement":"Saved.","prompt_hash":"hash-0001"}]}')
                        Set-ScCheckpoint 'arch_' @('{ broken')
                        Invoke-ScScenario ($Pilot + @{ ResetCheckpoint = $true }) $Pair
                    }
                    'all-done' { Set-ScCorpus 'acc' @((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Done.'), (New-ScEntry 'acc-beliefs-001' 'hash-0002' 'Done.')); Invoke-ScScenario $Pilot $Pair }

                    'cap-refused' { Invoke-ScScenario ($Pilot + @{ MaxCostUsd = 0.01 }) @(1..9 | ForEach-Object { New-ScPrompt 'acc-beliefs-001' "hash-000$_" -Count 40 }) }
                    # 200 output tokens at 100 USD per million is 0.02 USD, exactly the cap.
                    'cap-equal' { Mock Get-ClaimModelPrice { [pscustomobject]@{ InputPer1M = 0.0; OutputPer1M = 100.0 } }; Invoke-ScScenario ($Pilot + @{ MaxCostUsd = 0.02 }) @(New-ScPrompt 'acc-beliefs-001' 'hash-0001' 'none') }
                    'cap-forced' { Invoke-ScScenario ($Pilot + @{ MaxCostUsd = 0.05; Force = $true }) @(1..3 | ForEach-Object { New-ScPrompt 'acc-beliefs-001' "hash-000$_" 'null-usage' -Count 25 }) }
                    'cap-default-long' { $Long = New-ScPrompt 'acc-beliefs-001' 'hash-0001' -Count 50; $Long.system = 'S' * 400000; $Long.user = 'none ' + ('U' * 200000); Invoke-ScScenario $Pilot @($Long, (New-ScPrompt 'acc-beliefs-002' 'hash-0002' -Count 3)) | ForEach-Object { $_ -replace 'S{99,}', '<S>' -replace 'U{99,}', '<U>' } }
                    # The default cap must stay in -MaxCostUsd's own range: 1000 USD is allowed, more is refused.
                    'cap-default-at-limit' { Mock Get-ClaimModelPrice { [pscustomobject]@{ InputPer1M = 0.0; OutputPer1M = 1111111.1 } }; Invoke-ScScenario $Pilot @((New-ScPrompt 'acc-beliefs-001' 'hash-0001' 'none'), (New-ScPrompt 'acc-beliefs-001' 'hash-0002' 'none'), (New-ScPrompt 'acc-beliefs-001' 'hash-0003' 'none')) }
                    'cap-default-over-limit' { Mock Get-ClaimModelPrice { [pscustomobject]@{ InputPer1M = 0.0; OutputPer1M = 5000000.0 } }; Invoke-ScScenario $Pilot $Pair }
                    'cap-halts' { Invoke-ScScenario ($Pilot + @{ MaxCostUsd = 1 }) $DearPrompts }
                    'cap-halts-replace' { Set-ScCorpus 'acc' $Old; Invoke-ScScenario ($Pilot + @{ MaxCostUsd = 1; ReplaceExisting = $true }) $DearPrompts }
                    'cap-counts-remaining' { Set-ScCorpus 'acc' @((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Done.')); Invoke-ScScenario ($Pilot + @{ MaxCostUsd = 0.03 }) @((New-ScPrompt 'acc-beliefs-001' 'hash-0001' -Count 100), (New-ScPrompt 'acc-beliefs-001' 'hash-0002' -Count 25)) }

                    'merge' { Set-ScCorpus 'acc' $Old; Invoke-ScScenario $Pilot $Pair }
                    # The saved entry has the prompt's hash but the checkpoint holds newer entries for it.
                    'merge-same-hash' {
                        Set-ScCorpus 'acc' (@((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Replaced by the checkpoint.')) + $Old)
                        Set-ScCheckpoint 'seq' @('{"prompt_hash":"hash-0001","node_id":"acc-beliefs-001","entries":[{"node_id":"acc-beliefs-001","statement":"From the checkpoint.","prompt_hash":"hash-0001"}]}')
                        Invoke-ScScenario $Pilot $Pair
                    }
                    'merge-no-entries' { '{"pov":"acc"}' | Set-Content (Join-Path $script:ScSynthetic 'corpus_acc.json'); Invoke-ScScenario $Pilot $Pair }
                    'replace' { Set-ScCorpus 'acc' $Old; Invoke-ScScenario ($Pilot + @{ ReplaceExisting = $true }) $Pair }
                    'replace-resumes' { Set-ScCorpus 'acc' (@((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Current.')) + $Old); Set-ScCorpus 'skp' @((New-ScEntry 'skp-beliefs-003' 'hash-0002' 'Same hash, other node.')); Invoke-ScScenario ($Pilot + @{ ReplaceExisting = $true }) $Pair }

                    'p-answers' { Invoke-ScScenario ($Workers + $Ample) $AnswerPrompts }
                    'p-usage' { Invoke-ScScenario ($Workers + $Ample) $UsagePrompts }
                    'p-short-hash' { Invoke-ScScenario $Workers @((New-ScPrompt 'acc-beliefs-001' 'short'), (New-ScPrompt 'acc-beliefs-002' 'hash-0002')) }
                    'p-groups' { Invoke-ScScenario ($Workers + $Ample) $GroupPrompts -Unordered }
                    'p-two-models' { Invoke-ScScenario ($Workers + @{ Models = 'gemini-3.5-flash-lite', 'gemini-3.5-flash'; Temperature = 0.25 }) $Pair }
                    'p-resume' { Set-ScCorpus 'acc' @((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Done.')); Set-ScCheckpoint 'arch_' @('{"prompt_hash":"hash-0009","node_id":"saf-desires-002","entries":[{"node_id":"saf-desires-002","statement":"Saved.","prompt_hash":"hash-0009"}]}'); Invoke-ScScenario $Workers $Pair }
                    'p-merge' { Set-ScCorpus 'acc' $Old; Invoke-ScScenario ($Workers + @{ ReplaceExisting = $true }) $Pair }
                    'p-halts' { Invoke-ScScenario ($Workers + @{ MaxCostUsd = 1 }) @($DearPrompts | Select-Object -First 2) }
                    'p-halts-replace' { $Halting = @($DearPrompts | Select-Object -First 2); foreach ($P in $Halting) { $P.archetype = 'odd/arch name'; $P.audience = 'press' }; Invoke-ScScenario ($Workers + @{ MaxCostUsd = 1; ReplaceExisting = $true }) $Halting }
                    'p-all-done' { Set-ScCorpus 'acc' @((New-ScEntry 'acc-beliefs-001' 'hash-0001' 'Done.'), (New-ScEntry 'acc-beliefs-001' 'hash-0002' 'Done.')); Invoke-ScScenario $Workers $Pair }
                }
            })

        if ($env:SC_RECORD_FILE) {
            [System.IO.File]::AppendAllText($env:SC_RECORD_FILE, "### $Name`n" + (($Actual | ForEach-Object { "$_`n" }) -join ''))
            Set-ItResult -Skipped -Because 'recording'
            return
        }
        $script:Expected.ContainsKey($Name) | Should -BeTrue -Because 'every scenario has expected lines'
        ($Actual -join "`n") | Should -BeExactly ($script:Expected[$Name] -join "`n")
    }
}
