#Requires -Version 7.0
# t/2755: the one loader of the pov-summary-* prompts.
BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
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

    It 'asks another topic for sentence numbers and leaves the AI topic''s request as it was (t/3437): <Name>' -ForEach @(
        @{ Name = 'pov-summary-system'; Old = '3-6 sentences that do ALL' }
        @{ Name = 'pov-summary-chunk-system'; Old = 'Sentences 2-4 add POV interpretation' }
        @{ Name = 'pov-summary-schema'; Old = '"point": "<3-6 sentences' }
    ) {
        $Root = Join-Path $TestDrive 'pack-a'
        if (-not (Test-Path $Root)) { Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $Root -Recurse }
        $Load = { InModuleScope AITriad -Parameters @{ N = $Name } { param($N) Get-AITSummaryPrompt -Name $N 3>$null } }
        $Ai = & $Load
        $Old0 = $env:AI_TRIAD_DATA_ROOT
        try { $env:AI_TRIAD_DATA_ROOT = $Root; $Other = & $Load }
        finally { $env:AI_TRIAD_DATA_ROOT = $Old0 }
        $Other.Contains('"sentences"') | Should -BeTrue
        $Ai.Contains('"sentences"') | Should -BeFalse
        $Ai.Contains($Old) | Should -BeTrue
        $Other.Contains($Old) | Should -BeFalse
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

AfterAll { Exit-IsolatedDataRoot }
