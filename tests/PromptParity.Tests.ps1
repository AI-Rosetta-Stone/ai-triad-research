# Tag: baseline (t/1953, platform separation phase 0)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Prompt parity: every file in scripts/AITriad/Prompts/ rendered through Get-Prompt
    with fixed inputs must equal its committed snapshot, character for character.
.DESCRIPTION
    Fixed inputs: each {{KEY}} placeholder that is not a fragment gets the literal
    '<<KEY>>'; fragment placeholders (Prompts/<name>.fragment.prompt) resolve as in
    production. Snapshots live in tests/snapshots/prompts/<file>.txt (UTF-8, no BOM,
    LF). A prompt with no snapshot fails. To refresh after a deliberate prompt edit:
    $env:AITRIAD_UPDATE_SNAPSHOTS = '1' and re-run this file (review the diff).
    t/1953; proves the AI topic is unchanged as the platform is separated (t/1931).
#>

BeforeDiscovery {
    $script:PromptsDirD = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts'
    $script:PromptFiles = @(Get-ChildItem -LiteralPath $script:PromptsDirD -Filter '*.prompt' -File |
        Sort-Object Name | ForEach-Object { @{ File = $_.Name } })
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: no AI data; the built-in AI topic on an empty root
    $null = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:PromptsDir = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Prompts'
    $script:SnapDir = Join-Path $PSScriptRoot 'snapshots' 'prompts'

    function script:Render-ParityPrompt {
        param([string]$File)
        $Name = $File -replace '\.prompt$', ''
        $Raw = Get-Content -LiteralPath (Join-Path $script:PromptsDir $File) -Raw -Encoding UTF8
        $Repl = @{}
        foreach ($M in [regex]::Matches($Raw, '\{\{([A-Za-z0-9_-]+)\}\}')) {
            $Key = $M.Groups[1].Value
            # A platform topic token (t/2744) is the renderer's to fill, not a caller's value (t/2755).
            if ($Key -cnotin 'TOPIC_NAME', 'TOPIC_DOMAIN', 'CAMP_COUNT' -and -not (Test-Path -LiteralPath (Join-Path $script:PromptsDir "$Key.fragment.prompt"))) {
                $Repl[$Key] = "<<$Key>>"
            }
        }
        $Text = InModuleScope AITriad -Parameters @{ N = $Name; R = $Repl; Empty = "$TestDrive" } {
            param($N, $R, $Empty)
            $script:PromptCache = @{}; $script:PromptFragmentCache = @{}
            # The interpretation blocks are filled by the real loader's builder, so the snapshot holds the AI topic's text (t/2755).
            $Built = Get-AITSummaryInterpretationPrompt -Manifest (Get-AITriadTopicManifestForRead -DataRoot $Empty) -DataRoot $Empty
            $Built += Get-AITSummaryPointPrompt -TopicId 'ai-policy'   # t/3395: the key-point and claim-sentence text the loader fills
            foreach ($K in $Built.Keys) { if ($R.ContainsKey($K)) { $R[$K] = $Built[$K] } }
            Get-Prompt -Name $N -Replacements $R -AllowUnresolved
        }
        return ($Text -replace "`r`n", "`n")
    }
}

Describe 'Prompt parity (t/1953)' {
    It 'renders <File> identically to its snapshot' -ForEach $script:PromptFiles {
        $Text = Render-ParityPrompt -File $File
        $Snap = Join-Path $script:SnapDir "$File.txt"
        if ($env:AITRIAD_UPDATE_SNAPSHOTS -eq '1') {
            [System.IO.File]::WriteAllText($Snap, $Text, [System.Text.UTF8Encoding]::new($false))
        }
        Test-Path -LiteralPath $Snap | Should -BeTrue -Because "prompt '$File' has no snapshot in tests/snapshots/prompts"
        $Expected = ([System.IO.File]::ReadAllText($Snap, [System.Text.UTF8Encoding]::new($false))) -replace "`r`n", "`n"
        $Text | Should -BeExactly $Expected
    }

    It 'has no snapshot without a prompt file' {
        $Prompts = @(Get-ChildItem -LiteralPath $script:PromptsDir -Filter '*.prompt' -File | ForEach-Object { "$($_.Name).txt" })
        $Orphans = @(Get-ChildItem -LiteralPath $script:SnapDir -Filter '*.txt' -File | Where-Object { $Prompts -notcontains $_.Name } | ForEach-Object Name)
        $Orphans | Should -BeNullOrEmpty
    }
}

AfterAll { Exit-IsolatedDataRoot }
