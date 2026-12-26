# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Add-DebaterVoice {
    <#
    .SYNOPSIS
        Gives each debater of a saved debate that has no voice yet one that nobody else in the debate has (t/3449).
    .DESCRIPTION
        Adds to -Voices and returns the debaters' names, as the voice table writes them. The debaters are the session's active_povers, in that
        order, then anyone else who speaks besides the user and the moderator. When the voices run out, the rest get the moderator's voice
        and a warning names them.
    #>
    [CmdletBinding()]
    [OutputType([string[]])]
    param(
        [Parameter(Mandatory)][hashtable]$Voices,
        [Parameter(Mandatory)]$Session,
        [Parameter(Mandatory)][object[]]$Entries
    )
    Set-StrictMode -Version Latest
    $Listed = if ($Session.PSObject.Properties['active_povers']) { @($Session.active_povers) } else { @() }
    $Debaters = @(@($Listed) + @($Entries.speaker) | Where-Object { $_ -and $_ -notin 'user', 'system', 'moderator' } | Select-Object -Unique)
    $Taken = @($Voices['user'], $Voices['system']) + @($Debaters | Where-Object { $Voices[$_] } | ForEach-Object { $Voices[$_] })
    $Free = [System.Collections.Generic.Queue[string]]::new([string[]]@('onyx', 'nova', 'shimmer', 'fable', 'ash', 'coral', 'sage' | Where-Object { $_ -notin $Taken }))
    $Without = @()
    foreach ($Debater in $Debaters | Where-Object { -not $Voices[$_] }) {
        if ($Free.Count) { $Voices[$Debater] = $Free.Dequeue() } else { $Voices[$Debater] = $Voices['system']; $Without += $Debater }
    }
    if ($Without) { Write-Warning "Convert-DebateToAudio: no voice is left for $($Without -join ', '), so the moderator's is used. Pass -VoiceMap to choose." }
    foreach ($Debater in $Debaters) { @($Voices.Keys) -eq $Debater | Select-Object -First 1 }
}
