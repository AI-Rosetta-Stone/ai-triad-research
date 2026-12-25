#Requires -Version 7.0
# t/2755: the one loader of the pov-summary-* prompts.
BeforeAll {
    $script:Repo = Split-Path $PSScriptRoot -Parent
    Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psd1') -Force
}

Describe 'the summary prompts'' one loader' {
    It 'loads the real <_> prompt for a topic other than AI without throwing' -ForEach 'pov-summary-system', 'pov-summary-chunk-system', 'pov-summary-schema' {
        $Root = Join-Path $TestDrive 'pack-a'
        if (-not (Test-Path $Root)) { Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $Root -Recurse }
        $Old = $env:AI_TRIAD_DATA_ROOT
        try {
            $env:AI_TRIAD_DATA_ROOT = $Root
            InModuleScope AITriad -Parameters @{ Name = $_ } {
                (Get-AITriadTopicContext).TopicId | Should -Not -Be 'ai-policy'
                { Get-AITSummaryPrompt -Name $Name 3>$null } | Should -Not -Throw
                Get-AITSummaryPrompt -Name $Name 3>$null | Should -Not -Match 'accelerationis|safetyis|skeptic|\bacc-|\bsaf-|\bskp-'
            }
        }
        finally { $env:AI_TRIAD_DATA_ROOT = $Old }
    }

    It 'keeps what the document says apart from the camp''s reading for another topic only (t/3395): <Name>' -ForEach @(
        @{ Name = 'pov-summary-system'; New = @('THE DOCUMENT AND THE CAMP''S READING', '2-5 sentences that do ALL', 'Then give the camp''s reading', 'Part 1 must read on its own.'); Old = @('Sentences 2-4 add POV interpretation', '3-6 sentences that do ALL', 'Connect to the POV lens') }
        @{ Name = 'pov-summary-chunk-system'; New = @('THE DOCUMENT AND THE CAMP''S READING', 'conditions on when, where, or for whom something may be deployed', 'Part 1 must read on its own.'); Old = @('Sentences 2-4 add POV interpretation', 'platform design requirements imposed by regulatory/judicial action') }
        @{ Name = 'pov-summary-schema'; New = @('"point": "<2-5 sentences. First what the document says (1-3 sentences, no camp names), then \"For the ', 'camp, this could be a reason to ...\" (1-2 sentences; a view or a demand, not a statement of fact'); Old = @('"point": "<3-6 sentences') }
    ) {
        $Root = Join-Path $TestDrive 'pack-a'
        if (-not (Test-Path $Root)) { Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $Root -Recurse }
        $Load = { InModuleScope AITriad -Parameters @{ N = $Name } { param($N) Get-AITSummaryPrompt -Name $N 3>$null } }
        $Ai = & $Load
        $Old0 = $env:AI_TRIAD_DATA_ROOT
        try { $env:AI_TRIAD_DATA_ROOT = $Root; $Other = & $Load }
        finally { $env:AI_TRIAD_DATA_ROOT = $Old0 }
        foreach ($Text in $New) { $Other.Contains($Text) | Should -BeTrue -Because "another topic's prompt says: $Text"; $Ai.Contains($Text) | Should -BeFalse -Because "the AI topic's does not say: $Text" }
        foreach ($Text in $Old) { $Ai.Contains($Text) | Should -BeTrue -Because "the AI topic's prompt keeps: $Text"; $Other.Contains($Text) | Should -BeFalse -Because "another topic's does not say: $Text" }
    }

    It 'is the only code that loads these prompts' {
        $Direct = @(Get-ChildItem (Join-Path $script:Repo 'scripts' 'AITriad') -Recurse -Filter *.ps1 |
                Where-Object Name -NE 'SummaryPrompt.ps1' |
                Select-String -Pattern "Get-Prompt -Name 'pov-summary" | Where-Object { $_.Line -notmatch '^\s*Get-Prompt -Name ''pov-summary-system''\s*$' })
        $Direct | Should -BeNullOrEmpty
    }

    It 'asks the AI pack for the listed interpretation names' {
        InModuleScope AITriad {
            $Context = Get-AITriadTopicContext
            $P = Get-AITSummaryInterpretationPrompt -Manifest $Context.Manifest
            $P.INTERPRETATION_LEAD | Should -BeExactly 'three interpretation fields'
            $P.INTERPRETATION_BULLETS | Should -BeExactly ((@('Accelerationist', 'Safetyist', 'Skeptic') | ForEach-Object { "      • `"$_ Interpretation`": 1-3 sentences" }) -join "`n")
            @($P.INTERPRETATION_FIELDS -split "`n")[2] | Should -BeExactly '      "Skeptic Interpretation": "<2-5 sentences in plain language (write for a policy reporter — active voice, concrete examples, quotable sentences): how skeptics would interpret or use this concept>"'
        }
    }

    It 'asks another pack for the camp map' {
        InModuleScope AITriad -Parameters @{ Repo = $script:Repo } {
            $Manifest = Get-Content -Raw (Join-Path $Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a' 'topic.json') | ConvertFrom-Json -AsHashtable
            $P = Get-AITSummaryInterpretationPrompt -Manifest $Manifest
            $P.INTERPRETATION_LEAD | Should -Match 'interpretations'
            $Json = "{ $($P.INTERPRETATION_FIELDS) }" | ConvertFrom-Json
            @($Json.interpretations.PSObject.Properties.Name) | Should -Be @($Manifest.camps.key)
            ($P.Values -join ' ') | Should -Not -Match 'accelerationist|safetyist|skeptic'
        }
    }
}
