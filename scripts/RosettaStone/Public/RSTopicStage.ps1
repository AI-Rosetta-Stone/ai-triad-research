# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3177 (contract t/3149#9): approving stages 1 and 2, and clearing a flag. No model call. AITriad's Set-TopicIssue,
# Set-TopicSubtopic and Resolve-TopicFlag are the names people type; they call these.

function Set-RSTopicIssue {
    <#
    .SYNOPSIS
        Approves stage 1: the issue sentence, the topic id, the domain phrase, the scope and the budget. -BudgetUsd alone changes the budget.
    .DESCRIPTION
        The topic id cannot change once stage 1 is approved. Changing the issue or the scope later flags what was drafted from the
        older text (sub-topics, camps and their unsourced starting points); -WhatIf lists those and saves nothing.
    .PARAMETER Path
        The topic pack.
    #>
    [CmdletBinding(SupportsShouldProcess, DefaultParameterSetName = 'Budget')]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [Parameter(Mandatory, ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][ValidateLength(1, 300)][string]$Issue,
        [Parameter(Mandatory, ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string]$TopicId,
        [Parameter(Mandatory, ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][ValidateLength(1, 60)][string]$DomainPhrase,
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string[]]$ScopeIn = @(),
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string[]]$ScopeOut = @(),
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][string]$CoreProposition = '',
        [Parameter(ParameterSetName = 'Issue', ValueFromPipelineByPropertyName)][Alias('Tensions')][string[]]$Tension = @(),
        [Parameter(Mandatory, ParameterSetName = 'Budget')][Parameter(ParameterSetName = 'Issue')][ValidateRange(0.0, [double]::MaxValue)][double]$BudgetUsd,
        [Parameter(ParameterSetName = 'Issue')][AllowEmptyString()][string]$DraftUpdatedAt
    )
    process {
        Set-StrictMode -Version Latest
        $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
        $HasBudget = $PSBoundParameters.ContainsKey('BudgetUsd')

        if ($PSCmdlet.ParameterSetName -eq 'Budget') {
            if (-not $PSCmdlet.ShouldProcess($Pack, "set the topic's budget to $BudgetUsd USD")) { return }
            $Flow = Update-RSSetupFlow -Path $Pack -Change { param($Flow) $Flow['budgetUsd'] = $BudgetUsd }
            return [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicBudgetSaved'; Path = $Pack; BudgetUsd = $BudgetUsd; Revision = [long]$Flow['revision'] }
        }

        Assert-RSStageEditable -Pack $Pack -Stage 1 -Command 'Set-TopicIssue' -DraftUpdatedAt $(if ($PSBoundParameters.ContainsKey('DraftUpdatedAt')) { $DraftUpdatedAt } else { $null })
        if (-not (Test-RSTopicId -TopicId $TopicId)) {
            Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the issue' -Problem "'$TopicId' cannot be a topic id." -Location 'Set-TopicIssue' `
                -NextSteps @('Use 3 to 40 lowercase letters, digits and hyphens, starting with a letter and not ending with a hyphen, and not a reserved word such as api or public')
        }
        $Flow = Read-RSSetupFlow -Path $Pack
        $Manifest = Read-RSStageFile -Pack $Pack -Relative 'topic.json'
        $Old = Read-RSStageFile -Pack $Pack -Relative 'setup/scope.json'
        $Pending = if ($Flow.Contains('pending')) { $Flow['pending'] } else { @{} }
        $OldId = if ($Manifest) { [string]$Manifest['topic']['id'] } elseif ((Get-RSSetupStage -Flow $Flow -Stage 1).Contains('approved')) { [string]$Pending['topicId'] } else { '' }
        if ($OldId -and $OldId -cne $TopicId) {
            Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the issue' -Problem "The topic id is '$OldId' and cannot change once stage 1 is approved." -Location 'Set-TopicIssue' -NextSteps @("Pass -TopicId '$OldId'")
        }

        $Scope = [ordered]@{ schemaVersion = 1; in = @($ScopeIn); out = @($ScopeOut); tensions = @($Tension) }
        if ($CoreProposition) { $Scope['coreProposition'] = $CoreProposition }
        $ScopeJson = ConvertTo-RSStageJson -Data $Scope -Schema 'setup-scope.schema.json' -Goal 'Save the issue'

        # What was drafted from the older issue or scope. The first approval has nothing older.
        $OldIssue = if ($Manifest) { [string]$Manifest['topic']['issue'] } else { [string]$Pending['issue'] }
        $Changed = $Old -and ($OldIssue -cne $Issue -or (@($Old['in']) -join "`n") -cne (@($ScopeIn) -join "`n") -or (@($Old['out']) -join "`n") -cne (@($ScopeOut) -join "`n"))
        $Flag = @()
        if ($Changed) {
            $Flag = @(
                if ([System.IO.File]::Exists([System.IO.Path]::Combine($Pack, 'setup', 'subtopics.json'))) { @{ kind = 'subtopics'; id = 'subtopics' } }
                foreach ($Camp in @(Get-RSCampKey -Pack $Pack)) { @{ kind = 'camp'; id = $Camp; camp = $Camp }; Get-RSCampFlagItem -Pack $Pack -Camp $Camp }
            )
        }
        if (-not $PSCmdlet.ShouldProcess($Pack, "approve the issue '$Issue' (topic id $TopicId)")) { return Get-RSFlagPreview -Pack $Pack -Stage 1 -Item $Flag }

        $Files = @('setup/scope.json')
        Write-RSStageFile -Pack $Pack -Relative 'setup/scope.json' -Json $ScopeJson
        if ($Manifest) {
            $Manifest['topic']['issue'] = $Issue
            $Manifest['topic']['framing']['domainPhrase'] = $DomainPhrase
            Save-RSTopicManifestFile -Pack $Pack -Manifest $Manifest
            $Files += 'topic.json'
        }
        Complete-RSStageApproval -Pack $Pack -Stage 1 -Flag $Flag -Files $Files -Message 'Approve the issue and scope' -StageChange {
            param($Flow)
            if (-not $Manifest) {
                if (-not $Flow.Contains('pending')) { $Flow['pending'] = [ordered]@{} }
                $Flow['pending']['topicId'] = $TopicId
                $Flow['pending']['issue'] = $Issue
                $Flow['pending']['domainPhrase'] = $DomainPhrase
            }
            if ($HasBudget) { $Flow['budgetUsd'] = $BudgetUsd }
        }
    }
}

function Set-RSTopicSubtopic {
    <#
    .SYNOPSIS
        Approves stage 2: the topic's list of sub-topics. Each keeps a stable id through later renames.
    .DESCRIPTION
        Takes the sub-topics as objects with label, description and tensions (and id, for one the pack already has), from the
        pipeline or -Subtopic. The list given replaces the stored one.
    .PARAMETER Path
        The topic pack.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [Parameter(Mandatory, ValueFromPipeline)][object[]]$Subtopic,
        [AllowEmptyString()][string]$DraftUpdatedAt
    )
    begin {
        Set-StrictMode -Version Latest
        $All = [System.Collections.Generic.List[object]]::new()
    }
    process { foreach ($One in $Subtopic) { $All.Add($One) } }
    end {
        $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
        Assert-RSStageEditable -Pack $Pack -Stage 2 -Command 'Set-TopicSubtopic' -DraftUpdatedAt $(if ($PSBoundParameters.ContainsKey('DraftUpdatedAt')) { $DraftUpdatedAt } else { $null })
        if ((Get-RSSetupStage -Flow (Read-RSSetupFlow -Path $Pack) -Stage 1)['state'] -cne 'approved') {
            Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the sub-topics' -Problem 'The issue is not approved yet.' -Location 'Set-TopicSubtopic' -NextSteps @('Run Set-TopicIssue first')
        }
        $Stored = Read-RSStageFile -Pack $Pack -Relative 'setup/subtopics.json'
        $Old = @(if ($Stored) { $Stored['subtopics'] })
        $Field = { param($Object, $Name)
            if ($Object -is [System.Collections.IDictionary]) { $Object[$Name] } elseif ($Object.PSObject.Properties[$Name]) { $Object.$Name } }

        $Ids = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
        $Labels = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $List = foreach ($One in $All) {
            $Label = [string](& $Field $One 'label')
            if (-not $Labels.Add($Label)) {
                Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the sub-topics' -Problem "Two sub-topics are called '$Label'." -Location 'Set-TopicSubtopic' -NextSteps @('Rename or remove one of them')
            }
            # The id survives a rename: the caller's, else the stored one with this label, else one made from the label.
            $Id = [string](& $Field $One 'id')
            if (-not $Id) { $Id = [string](@($Old | Where-Object { $_['label'] -eq $Label } | Select-Object -First 1 | ForEach-Object { $_['id'] })) }
            if (-not $Id) {
                $Stem = ([regex]::Replace($Label.ToLowerInvariant(), '[^a-z0-9]+', '-')).Trim('-')
                if ($Stem.Length -gt 40) {
                    $NormalizedLabel = $Stem
                    $Stem = $Stem.Substring(0, 40)
                    # Cut only when character 40 splits a word. A word that ends at
                    # character 40 (or a hyphen there) is already a clean boundary.
                    $SplitWord = ($Stem[$Stem.Length - 1] -ne '-') -and ($NormalizedLabel[$Stem.Length] -ne '-')
                    if ($SplitWord) {
                        $LastHyphen = $Stem.LastIndexOf('-')
                        if ($LastHyphen -gt 0) { $Stem = $Stem.Substring(0, $LastHyphen) }
                    }
                    $Stem = $Stem.TrimEnd('-')
                }
                if (-not $Stem) { $Stem = 'subtopic' }
                $Id = $Stem
                $N = 2
                while ($Ids.Contains($Id) -or @($Old | Where-Object { $_['id'] -ceq $Id }).Count) { $Id = "$Stem-$N"; $N++ }
            }
            if (-not $Ids.Add($Id)) {
                Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the sub-topics' -Problem "Two sub-topics have the id '$Id'." -Location 'Set-TopicSubtopic' -NextSteps @('Remove the repeated one')
            }
            [ordered]@{ id = $Id; label = $Label; description = [string](& $Field $One 'description'); tensions = @(@(& $Field $One 'tensions') | Where-Object { $_ }) }
        }
        $Json = ConvertTo-RSStageJson -Data ([ordered]@{ schemaVersion = 1; subtopics = @($List) }) -Schema 'setup-subtopics.schema.json' -Goal 'Save the sub-topics'
        if (-not $PSCmdlet.ShouldProcess($Pack, "approve $($All.Count) sub-topics")) { return Get-RSFlagPreview -Pack $Pack -Stage 2 }

        $Files = @('setup/subtopics.json')
        Write-RSStageFile -Pack $Pack -Relative 'setup/subtopics.json' -Json $Json
        $Manifest = Read-RSStageFile -Pack $Pack -Relative 'topic.json'
        if ($Manifest) {
            $Manifest['topic']['subtopics'] = @($List | ForEach-Object { $_['label'] })
            Save-RSTopicManifestFile -Pack $Pack -Manifest $Manifest
            $Files += 'topic.json'
        }
        Complete-RSStageApproval -Pack $Pack -Stage 2 -Files $Files -Message 'Approve the sub-topics' -StageChange { param($Flow) }
    }
}

function Resolve-RSTopicFlag {
    <#
    .SYNOPSIS
        Removes one "drafted from an earlier version" flag, once the person has decided about the item.
    .PARAMETER Path
        The topic pack.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)][string]$Kind,
        [Parameter(Mandatory, ValueFromPipelineByPropertyName)][string]$Id,
        [Parameter(ValueFromPipelineByPropertyName)][string]$Camp = ''
    )
    process {
        Set-StrictMode -Version Latest
        $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
        $Match = { param($Flag) $Flag['kind'] -ceq $Kind -and $Flag['id'] -ceq $Id -and (-not $Camp -or $Flag['camp'] -ceq $Camp) }
        $Flow = Read-RSSetupFlow -Path $Pack
        if ($null -eq $Flow -or -not @($Flow['flagged'] | Where-Object { & $Match $_ }).Count) {
            Stop-RSTopic -Code 'InvalidInput' -Goal 'Clear a flag' -Problem "Nothing is flagged as $Kind '$Id'." -Location 'Resolve-TopicFlag' -NextSteps @('List the flags with Get-TopicStatus')
        }
        if (-not $PSCmdlet.ShouldProcess($Pack, "clear the flag on $Kind '$Id'")) { return }
        $Saved = Update-RSSetupFlow -Path $Pack -Change { param($Flow) $Flow['flagged'] = @($Flow['flagged'] | Where-Object { -not (& $Match $_) }) }
        [pscustomobject]@{ PSTypeName = 'RosettaStone.TopicFlags'; Path = $Pack; Flagged = @($Saved['flagged']); Revision = [long]$Saved['revision'] }
    }
}

# Palette slots in their fixed order, with the light-theme colour (exports use it) and the symbol each starts with
# (docs/ux/new-topic-flow.md section 10; campPalette.css).
$script:RSCampPalette = @(
    @{ slot = 'orange'; color = '#b84e13'; glyph = 'diamond' }
    @{ slot = 'blue'; color = '#2b5fad'; glyph = 'triangle' }
    @{ slot = 'purple'; color = '#7b4fa6'; glyph = 'circle' }
    @{ slot = 'rose'; color = '#b3245c'; glyph = 'square' }
    @{ slot = 'olive'; color = '#5f7312'; glyph = 'star' }
)

function Set-RSTopicCamp {
    <#
    .SYNOPSIS
        Approves stage 3: the topic's camps. Writes topic.json and each camp's profile.
    .DESCRIPTION
        Takes two to five camps with key, prefix, label, role, description and proponents (shortLabel, slot and keyTexts when the person
        gives them), from the pipeline or -Camp. Colour and symbol come from the palette, never from the camp object. The list replaces
        the stored one. A camp's key and prefix cannot change once a node uses them. Changing a camp's description, profile or role
        flags what was drafted from the older text; -WhatIf lists it and saves nothing.
    .PARAMETER Path
        The topic pack.
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$Path,
        [Parameter(Mandatory, ValueFromPipeline)][object[]]$Camp,
        [switch]$PolicyActions,
        [switch]$FactCheck,
        [AllowEmptyString()][string]$DraftUpdatedAt
    )
    begin {
        Set-StrictMode -Version Latest
        $All = [System.Collections.Generic.List[object]]::new()
    }
    process { foreach ($One in $Camp) { $All.Add($One) } }
    end {
        $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
        Assert-RSStageEditable -Pack $Pack -Stage 3 -Command 'Set-TopicCamp' -DraftUpdatedAt $(if ($PSBoundParameters.ContainsKey('DraftUpdatedAt')) { $DraftUpdatedAt } else { $null })
        $Flow = Read-RSSetupFlow -Path $Pack
        foreach ($Before in 1, 2) {
            if ((Get-RSSetupStage -Flow $Flow -Stage $Before)['state'] -cne 'approved') {
                Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the camps' -Problem "Stage $Before is not approved yet." -Location 'Set-TopicCamp' -NextSteps @('Approve the issue and the sub-topics first')
            }
        }
        $Old = Read-RSStageFile -Pack $Pack -Relative 'topic.json'
        $Pending = if ($Flow.Contains('pending')) { $Flow['pending'] } else { @{} }
        $OldCamps = @(if ($Old) { $Old['camps'] })
        $Field = { param($Object, $Name)
            if ($Object -is [System.Collections.IDictionary]) { $Object[$Name] } elseif ($Object.PSObject.Properties[$Name]) { $Object.$Name } }

        # A key or prefix that a node already uses stays, with its camp (ADR-0005 section 1).
        if ($Old) {
            $Taxonomy = [System.IO.Path]::Combine($Pack, (Get-RSTaxonomyRelativeDir -Manifest $Old))
            foreach ($Entry in $OldCamps) {
                $Doc = Read-RSStageFile -Pack $Taxonomy -Relative ([string]$Entry['taxonomyFile'])
                if (-not ($Doc -and @($Doc['nodes']).Count)) { continue }
                if (-not @($All | Where-Object { [string](& $Field $_ 'key') -ceq $Entry['key'] -and [string](& $Field $_ 'prefix') -ceq $Entry['prefix'] }).Count) {
                    Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the camps' -Problem "The camp '$($Entry['key'])' has nodes, so it cannot be removed and its key and prefix '$($Entry['prefix'])' cannot change." `
                        -Location 'Set-TopicCamp' -NextSteps @('Keep its key and prefix; its label, role and description can change')
                }
            }
        }

        $Used = [System.Collections.Generic.HashSet[string]]::new()
        foreach ($Entry in $OldCamps) {
            if ($Entry['slot'] -and @($All | Where-Object { [string](& $Field $_ 'key') -ceq $Entry['key'] }).Count) { $null = $Used.Add([string]$Entry['slot']) }
        }
        foreach ($One in $All) { $Asked = [string](& $Field $One 'slot'); if ($Asked) { $null = $Used.Add($Asked) } }

        $Camps = [System.Collections.Generic.List[object]]::new()
        $Profiles = [ordered]@{}
        $Flag = [System.Collections.Generic.List[object]]::new()
        foreach ($One in $All) {
            $Key = [string](& $Field $One 'key')
            if ($Key -cnotmatch '^[a-z][a-z0-9_]{1,29}\z') {
                Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the camps' -Problem "'$Key' cannot be a camp key." -Location 'Set-TopicCamp' -NextSteps @('Use 2 to 30 lowercase letters, digits and underscores, starting with a letter')
            }
            $Was = $OldCamps | Where-Object { $_['key'] -ceq $Key } | Select-Object -First 1
            $Entry = if ($Was) { $Was } else { [ordered]@{ key = $Key } }
            $OldDescription = if ($Was) { [string]$Was['description'] } else { '' }
            $OldRole = if ($Was) { [string]$Was['role'] } else { '' }
            foreach ($Name in 'prefix', 'label', 'role', 'description') { $Entry[$Name] = [string](& $Field $One $Name) }
            $Short = [string](& $Field $One 'shortLabel')
            if ($Short) { $Entry['shortLabel'] = $Short }
            $Asked = [string](& $Field $One 'slot')
            if (-not $Asked) { $Asked = [string]$Entry['slot'] }
            if (-not $Asked) { $Asked = [string](@($script:RSCampPalette | Where-Object { -not $Used.Contains($_.slot) } | Select-Object -First 1).slot); $null = $Used.Add($Asked) }
            $Swatch = $script:RSCampPalette | Where-Object { $_.slot -ceq $Asked } | Select-Object -First 1
            if ($Swatch -and [string]$Entry['slot'] -cne $Asked) {
                $Entry['slot'] = $Asked
                $Entry['color'] = $Swatch.color
                $Entry['glyph'] = $Swatch.glyph
            }
            if (-not $Entry['taxonomyFile']) { $Entry['taxonomyFile'] = "$Key.json" }
            if (-not $Entry['persona']) { $Entry['persona'] = "personas/$Key.soul.json" }
            $Camps.Add($Entry)

            $Stored = Read-RSStageFile -Pack $Pack -Relative "camps/$Key.profile.json"
            $Proponents = @(& $Field $One 'proponents')
            $Texts = & $Field $One 'keyTexts'
            if ($null -eq $Texts -and $Stored) { $Texts = $Stored['keyTexts'] }
            $CampProfile = [ordered]@{ schemaVersion = 1; key = $Key; proponents = @($Proponents | Where-Object { $_ }); keyTexts = @($Texts | Where-Object { $null -ne $_ }) }
            $Profiles[$Key] = ConvertTo-RSStageJson -Data $CampProfile -Schema 'camp-profile.schema.json' -Goal 'Save the camps'

            if (-not $Was) { continue }
            $ProfileChanged = $Stored -and (@($Stored['proponents']) -join "`n") -cne (@($CampProfile['proponents']) -join "`n")
            if ($OldDescription -cne $Entry['description'] -or $ProfileChanged) { foreach ($Item in @(Get-RSCampFlagItem -Pack $Pack -Camp $Key)) { $Flag.Add($Item) } }
            elseif ($OldRole -cne $Entry['role']) { foreach ($Item in @(Get-RSCampFlagItem -Pack $Pack -Camp $Key -PersonaOnly)) { $Flag.Add($Item) } }
        }

        $Actions = if ($PSBoundParameters.ContainsKey('PolicyActions')) { [bool]$PolicyActions } elseif ($Old) { [bool]$Old['modules']['policyActions']['enabled'] } else { [bool]$Pending['policyActions'] }
        $Check = if ($PSBoundParameters.ContainsKey('FactCheck')) { [bool]$FactCheck } elseif ($Old) { [bool]$Old['modules']['empiricalFactCheck']['enabled'] } else { [bool]$Pending['empiricalFactCheck'] }
        $Labels = @((Read-RSStageFile -Pack $Pack -Relative 'setup/subtopics.json')['subtopics'] | ForEach-Object { $_['label'] })

        $Manifest = if ($Old) { $Old } else {
            [ordered]@{
                packFormat = 1
                topic = [ordered]@{ id = [string]$Pending['topicId']; name = [string]$Pending['name']; issue = [string]$Pending['issue']
                    framing = [ordered]@{ domainPhrase = [string]$Pending['domainPhrase'] }; subtopics = @(); taxonomyDir = 'taxonomy' }
                campsVersion = 1
                camps = @()
                situations = [ordered]@{ prefix = 'sit'; file = 'situations.json' }
                modules = [ordered]@{}
                license = 'unlicensed'
            }
        }
        # campsVersion moves when the set of camps does.
        if ($Old -and (@($OldCamps | ForEach-Object { $_['key'] } | Sort-Object) -join ',') -cne (@($Camps | ForEach-Object { $_['key'] } | Sort-Object) -join ',')) { $Manifest['campsVersion'] = [long]$Manifest['campsVersion'] + 1 }
        $Manifest['topic']['subtopics'] = $Labels
        $Manifest['camps'] = $Camps.ToArray()
        $Manifest['modules']['policyActions'] = if ($Actions) { [ordered]@{ enabled = $true; prefix = 'pol'; file = 'policy_actions.json' } } else { [ordered]@{ enabled = $false } }
        $Manifest['modules']['empiricalFactCheck'] = [ordered]@{ enabled = $Check }
        # Read back as one shape: a stored manifest and a camp added to it are different dictionary types, and the rules need one.
        $Manifest = ConvertFrom-RSTopicJson -Json (ConvertTo-Json -InputObject $Manifest -Depth 30)
        $Valid = Test-RSTopicManifest -Manifest $Manifest
        if (-not $Valid.Ok) {
            Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the camps' -Problem "These camps cannot be saved: $(@($Valid.Issues | Select-Object -First 3 | ForEach-Object { $_.Message }) -join '; ')" `
                -Location 'Set-TopicCamp' -NextSteps @('Correct the camps and save again')
        }
        if (-not $PSCmdlet.ShouldProcess($Pack, "approve $($Camps.Count) camps")) { return Get-RSFlagPreview -Pack $Pack -Stage 3 -Item $Flag.ToArray() }

        # topic.json first, then the approval: a stop between the two leaves a readable topic, and running this again finishes it.
        Save-RSTopicManifestFile -Pack $Pack -Manifest $Manifest
        $Files = @('topic.json')
        foreach ($Key in $Profiles.Keys) {
            Write-RSStageFile -Pack $Pack -Relative "camps/$Key.profile.json" -Json $Profiles[$Key]
            $Files += "camps/$Key.profile.json"
        }
        foreach ($Entry in $OldCamps) {
            $Gone = [System.IO.Path]::Combine($Pack, 'camps', "$($Entry['key']).profile.json")
            if (-not $Profiles.Contains($Entry['key']) -and [System.IO.File]::Exists($Gone)) { [System.IO.File]::Delete($Gone); $Files += "camps/$($Entry['key']).profile.json" }
        }
        Complete-RSStageApproval -Pack $Pack -Stage 3 -Flag $Flag.ToArray() -Files $Files -Message 'Approve the camps' -StageChange { param($Flow) $Flow.Remove('pending') }
    }
}

function Set-RSTopicStepRecord {
    <#
    .SYNOPSIS
        Records what a setup step's model run left: the suggestion in the stage draft, names no voice may use, or why it did not finish.
    .DESCRIPTION
        The person's own draft keys are kept; only draft.suggested is written. -NamesToAvoid is merged into the topic's list (no case
        duplicates, sorted, stored names kept, at most 100). -Outcome with -Message records a run that did not finish; neither clears it.
    .PARAMETER Path
        The topic pack.
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path, [Parameter(Mandatory)][ValidateRange(1, 9)][int]$Stage,
        [System.Collections.IDictionary]$Suggested,
        [AllowNull()][AllowEmptyCollection()][string[]]$NamesToAvoid,
        [ValidateSet('failed', 'cancelled', 'budget')][string]$Outcome,
        [string]$Message = 'The run did not finish.'
    )
    Set-StrictMode -Version Latest
    $Pack = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path)
    # A missing list means "never asked" and stays missing; an empty one means "none".
    $HasNames = $PSBoundParameters.ContainsKey('NamesToAvoid') -and $null -ne $NamesToAvoid
    $null = Update-RSSetupFlow -Path $Pack -Change {
        param($Flow)
        $Entry = Get-RSSetupStage -Flow $Flow -Stage $Stage
        if ($Suggested) {
            if (-not $Entry.Contains('draft')) { $Entry['draft'] = [ordered]@{ schemaVersion = 1 } }
            $Entry['draft']['suggested'] = $Suggested
            $Entry['draftUpdatedAt'] = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
            if ($Entry['state'] -ceq 'not_started') { $Entry['state'] = 'in_progress' }
        }
        if ($Outcome) { $Entry['lastRun'] = [ordered]@{ outcome = $Outcome; message = $Message; at = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ') } }
        else { $Entry.Remove('lastRun') }
        if ($HasNames) {
            $Kept = [System.Collections.Generic.List[string]]::new()
            foreach ($Name in @(if ($Flow.Contains('namesToAvoid')) { $Flow['namesToAvoid'] })) { $Kept.Add($Name) }
            $Seen = [System.Collections.Generic.HashSet[string]]::new([string[]]$Kept.ToArray(), [System.StringComparer]::OrdinalIgnoreCase)
            $Left = 0
            foreach ($Name in $NamesToAvoid) {
                $Clean = Format-RSSetupText -Text $Name -Length 200
                if (-not $Clean -or -not $Seen.Add($Clean)) { continue }
                if ($Kept.Count -ge 100) { $Left++; continue }
                $Kept.Add($Clean)
            }
            # The count, never the names.
            if ($Left) { Write-Warning "RosettaStone: the list of names to avoid is full; $Left name(s) were not added." }
            $Kept.Sort([System.StringComparer]::OrdinalIgnoreCase)
            $Flow['namesToAvoid'] = $Kept.ToArray()
        }
    }
}
