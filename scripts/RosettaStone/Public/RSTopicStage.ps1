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
                if ($Stem.Length -gt 40) { $Stem = $Stem.Substring(0, 40).TrimEnd('-') }
                if (-not $Stem) { $Stem = 'subtopic' }
                $Id = $Stem
                $N = 2
                while ($Ids.Contains($Id) -or @($Old | Where-Object { $_['id'] -ceq $Id }).Count) { $Id = "$Stem-$N"; $N++ }
            }
            if (-not $Ids.Add($Id)) {
                Stop-RSTopic -Code 'InvalidInput' -Goal 'Save the sub-topics' -Problem "Two sub-topics have the id '$Id'." -Location 'Set-TopicSubtopic' -NextSteps @('Remove the repeated one')
            }
            [ordered]@{ id = $Id; label = $Label; description = [string](& $Field $One 'description'); tensions = @(& $Field $One 'tensions') }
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
