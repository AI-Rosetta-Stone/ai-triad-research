# Tag: unit (t/3449)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    # Stands in for the program: writes the file it is asked for (its last argument).
    function global:ffmpeg { Set-Content -LiteralPath $args[-1] -Value 'x' }

    # Runs the command on a made-up debate; returns the voice of each turn in order, the printed voice list and the warnings.
    function script:Get-SpokenVoice([string[]]$Speakers, $Povers, [hashtable]$VoiceMap) {
        $script:Said = [System.Collections.Generic.List[string]]::new()
        Mock Invoke-RestMethod -ModuleName AITriad { $script:Said.Add(($Body | ConvertFrom-Json).voice); Set-Content -LiteralPath $OutFile -Value 'x' }
        $session = [ordered]@{ transcript = @($Speakers | ForEach-Object { @{ type = 'statement'; speaker = $_; content = "$_ speaks." } }) }
        if ($Povers) { $session.active_povers = @($Povers) }
        $file = Join-Path $TestDrive 'debate.json'
        $session | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $file
        $more = if ($VoiceMap) { @{ VoiceMap = $VoiceMap } } else { @{} }
        $out = @(Convert-DebateToAudio -Path $file -ApiKey 'not-a-key' @more 6>&1 3>&1)
        [pscustomobject]@{
            Said    = $script:Said -join ' '
            Printed = ("$($out -match '^  Voices: ')").Trim()
            Warned  = @($out | Where-Object { $_ -is [System.Management.Automation.WarningRecord] } | ForEach-Object Message)
        }
    }
}

AfterAll { Remove-Item function:global:ffmpeg -ErrorAction SilentlyContinue }

Describe 'Convert-DebateToAudio voices' -Tag 'unit' {
    It 'keeps the voices of the AI topic''s debaters, the user and the moderator' {
        $r = script:Get-SpokenVoice @('accelerationist', 'safetyist', 'skeptic', 'user', 'moderator', 'system') @('accelerationist', 'safetyist', 'skeptic')
        $r.Said | Should -BeExactly 'onyx nova shimmer echo alloy alloy'
        $r.Printed | Should -BeExactly 'Voices: Accelerationist=onyx, Safetyist=nova, Skeptic=shimmer, Moderator=alloy'
        $r.Warned | Should -BeNullOrEmpty
    }
    It 'gives each debater of another topic a voice of its own, and prints it' {
        $r = script:Get-SpokenVoice @('local-power', 'moderator', 'grid-first', 'local-power') @('grid-first', 'local-power')   # the list's order, not who speaks first
        $r.Said | Should -BeExactly 'nova alloy onyx nova'
        $r.Printed | Should -BeExactly 'Voices: grid-first=onyx, local-power=nova, Moderator=alloy'
        $r.Warned | Should -BeNullOrEmpty
    }
    It 'finds the debaters by who speaks when the debate has no list of them' {
        (script:Get-SpokenVoice @('user', 'local-power', 'grid-first')).Said | Should -BeExactly 'echo onyx nova'
    }
    It 'never gives out a voice that -VoiceMap or a camp the AI topic also has already uses' {
        $r = script:Get-SpokenVoice @('grid-first', 'skeptic', 'local-power', 'moderator') @('grid-first', 'skeptic', 'local-power') @{ 'grid-first' = 'nova'; system = 'onyx' }
        $r.Said | Should -BeExactly 'nova shimmer fable onyx'
        $r.Printed | Should -BeExactly 'Voices: grid-first=nova, Skeptic=shimmer, local-power=fable, Moderator=onyx'
    }
    It 'warns, with their names, when there are more debaters than voices' {
        $many = 1..9 | ForEach-Object { "camp-$_" }
        $r = script:Get-SpokenVoice $many $many
        $r.Said | Should -BeExactly 'onyx nova shimmer fable ash coral sage alloy alloy'
        $r.Printed | Should -BeLike '*, camp-7=sage, camp-8=alloy, camp-9=alloy, Moderator=alloy'
        $r.Warned | Should -Be @("Convert-DebateToAudio: no voice is left for camp-8, camp-9, so the moderator's is used. Pass -VoiceMap to choose.")
    }
}
