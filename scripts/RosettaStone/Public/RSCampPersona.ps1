# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3179 (contract t/3149#9): a person approves one camp's debater voice. No model call.

function Set-RSCampPersona {
    <#
    .SYNOPSIS
        Saves one camp's approved debater voice in a new topic and commits it. Stage 5 is approved when every camp has one.
    .DESCRIPTION
        The voice is checked first: the fields a debate needs, this camp's key and label, and none of the real names the topic
        keeps off its voices. Code sets pov and label, not the person or the model.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$Camp, [Parameter(Mandatory)][object]$Persona,
        [Parameter(Mandatory)][string]$Path
    )
    Set-StrictMode -Version Latest
    $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    $Goal = 'Save a debater voice'
    $Manifest = Read-RSStageFile -Pack $Pack -Relative 'topic.json'
    $Flow = Get-RSTopicFlow -Path $Pack
    if ($null -eq $Manifest -or $null -eq $Flow -or [string]$Flow['stages']['3']['state'] -cne 'approved') {
        Stop-RSTopic -Code 'InvalidInput' -Goal $Goal -Problem 'The camps are not approved yet.' -Location 'Set-CampPersona' -NextSteps @('Run Set-TopicCamp first')
    }
    $Entry = @($Manifest['camps']) | Where-Object { $_['key'] -ceq $Camp } | Select-Object -First 1
    if (-not $Entry) {
        Stop-RSTopic -Code 'InvalidInput' -Goal $Goal -Problem "No camp of this topic is called '$Camp'." -Location 'Set-CampPersona' -NextSteps @("Use one of: $(@($Manifest['camps'] | ForEach-Object { $_['key'] }) -join ', ')")
    }

    $Document = ConvertTo-Json -InputObject $Persona -Depth 20 | ConvertFrom-Json -AsHashtable -Depth 20
    $Document['pov'] = $Camp
    $Document['label'] = [string]$Entry['label']
    $Document.Remove('tag')
    $Missing = [System.Collections.Generic.List[string]]::new()
    $Filled = { param($Value) $Value -is [string] -and $Value.Trim() }
    $Listed = { param($Value) @($Value).Count -gt 0 -and -not @(@($Value) | Where-Object { -not (& $Filled $_) }).Count }
    if (-not (& $Filled $Document['personality'])) { $Missing.Add('personality') }
    foreach ($Name in 'disposition', 'style', 'reasoning', 'evidence', 'signature', 'prose_style', 'voice_hygiene', 'prose_style_short', 'voice_hygiene_short') {
        if (-not ($Document['voice'] -is [System.Collections.IDictionary] -and (& $Filled $Document['voice'][$Name]))) { $Missing.Add("voice.$Name") }
    }
    foreach ($Name in 'anti_patterns', 'value_hierarchy', 'epistemic_stance') { if (-not (& $Listed $Document[$Name])) { $Missing.Add($Name) } }
    foreach ($Name in 'hardcoded', 'softcoded') {
        if (-not ($Document['boundaries'] -is [System.Collections.IDictionary] -and (& $Listed $Document['boundaries'][$Name]))) { $Missing.Add("boundaries.$Name") }
    }
    if ($Missing.Count) {
        Stop-RSTopic -Code 'InvalidInput' -Goal $Goal -Problem "The voice for '$Camp' is missing: $($Missing -join ', ')." -Location 'Set-CampPersona' -NextSteps @('Fill those fields and save again')
    }

    $Json = (ConvertTo-Json -InputObject $Document -Depth 20) -replace "`r`n", "`n"
    $Names = @(if ($Flow.Contains('namesToAvoid')) { $Flow['namesToAvoid'] }) + @(Get-RSKeyTextAuthor -Pack $Pack)
    foreach ($Name in @($Names | Where-Object { $_ -and $_.Trim().Length -ge 3 })) {
        $Whole = '(?i)(?<![\p{L}\p{N}])' + [regex]::Escape($Name.Trim()) + '(?![\p{L}\p{N}])'
        # A person's surname alone names them too. It is matched with its capital, so the ordinary word still passes.
        $Surname = Get-RSSurname -Name $Name
        $Alone = if ($Surname) { '(?<![\p{L}\p{N}])' + [regex]::Escape($Surname) + '(?![\p{L}\p{N}])' }
        if ($Json -cmatch $Whole -or ($Alone -and $Json -cmatch $Alone)) {
            Stop-RSTopic -Code 'InvalidInput' -Goal $Goal -Problem "The voice for '$Camp' names a real person or organisation from the topic's list. A voice names no one." -Location 'Set-CampPersona' -NextSteps @('Take the name out and save again')
        }
    }

    $Relative = [string]$Entry['persona']
    if (-not $Relative) { $Relative = "personas/$Camp.soul.json" }
    if (-not $PSCmdlet.ShouldProcess($Pack, "save the voice of '$Camp'")) { return }
    Write-RSStageFile -Pack $Pack -Relative $Relative -Json ($Json + "`n")

    $Waiting = @(@($Manifest['camps']) | Where-Object {
            $File = if ($_['persona']) { [string]$_['persona'] } else { "personas/$($_['key']).soul.json" }
            -not [System.IO.File]::Exists([System.IO.Path]::Combine($Pack, $File))
        } | ForEach-Object { [string]$_['key'] })
    # Saving a voice again is the person's decision on any flag against the old one.
    $Unflag = { param($Flow) if ($Flow.Contains('flagged')) { $Flow['flagged'] = @($Flow['flagged'] | Where-Object { -not ($_['kind'] -ceq 'persona' -and $_['camp'] -ceq $Camp) }) } }
    if (-not $Waiting.Count) {
        $Saved = Complete-RSStageApproval -Pack $Pack -Stage 5 -Files @($Relative) -Message 'Approve the debater voices' -StageChange $Unflag
        return [pscustomobject]@{ Path = $Pack; Camp = $Camp; File = $Relative; State = 'approved'; Waiting = @(); Commit = $Saved.Commit; Note = $Saved.Note }
    }
    $null = Update-RSSetupFlow -Path $Pack -Change {
        param($Flow)
        $Stage = Get-RSSetupStage -Flow $Flow -Stage 5
        if ($Stage['state'] -ceq 'not_started') { $Stage['state'] = 'in_progress' }
        & $Unflag $Flow
    }
    $Commit = Save-RSPackCommit -Path $Pack -Files @('setup/flow.json', $Relative) -Message "Approve the debater voice of $Camp"
    [pscustomobject]@{ Path = $Pack; Camp = $Camp; File = $Relative; State = 'in_progress'; Waiting = $Waiting; Commit = $Commit.Commit; Note = $Commit.Note }
}

function Get-RSSurname {
    # The last word of a name that reads as a person's: two or three capitalised words, none of them an organisation's word.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Name)
    Set-StrictMode -Version Latest
    $Words = @($Name.Trim() -split '\s+')
    if ($Words.Count -lt 2 -or $Words.Count -gt 3) { return }
    if (@($Words | Where-Object { $_ -cnotmatch '^\p{Lu}' }).Count) { return }
    $Organisation = 'Institute|Council|Foundation|Agency|Commission|Association|Alliance|Cent(er|re)|University|Energy|Power|Network|Group|Project|Union|Society|Fund|Forum|Coalition|Office|Department|Administration|Initiative|Labs?|Company|Corporation|Inc\.?|Action|Club|Policy|Research|Watch|First|Now'
    if (@($Words | Where-Object { $_ -cmatch "^($Organisation)$" }).Count) { return }
    if ($Words[-1].Length -ge 4) { $Words[-1] }
}

function Get-RSKeyTextAuthor {
    # The authors of the key texts a person typed into the camp profiles; a voice names none of them.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Pack)
    foreach ($Key in @(Get-RSCampKey -Pack $Pack)) {
        $Doc = Read-RSStageFile -Pack $Pack -Relative "camps/$Key.profile.json"
        foreach ($Text in @(if ($Doc) { $Doc['keyTexts'] })) { if ($Text -and $Text['author']) { [string]$Text['author'] } }
    }
}
