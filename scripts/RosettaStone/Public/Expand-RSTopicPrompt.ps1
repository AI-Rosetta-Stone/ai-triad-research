# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Expand-RSTopicPrompt {
    <#
    .SYNOPSIS
        Renders a prompt template's platform tokens for a topic context (t/2744 step b).
    .DESCRIPTION
        Builds the renderer's input from the context (name, domain phrase, camps in manifest order, the pack's wording file) and the slot
        registry (wording.slots.json), then runs Expand-RSPromptTemplate: the grammar, the errors and the absent-slot rules are its own.
        The wording file is the manifest's topic.framing.examples, relative to the pack root. It is read TOLERANTLY: absent, unreadable,
        not JSON or of another format leaves every slot absent, with one WARN per file and process.
    .PARAMETER Text
        The template.
    .PARAMETER TopicContext
        A context from New-RSTopicContext (default: the session topic, Use-RSTopic).
    .PARAMETER Replacements
        The caller's {{KEY}} values, inserted as literal text; a key with a reserved token name wins over the token.
    .PARAMETER PromptName
        Names the prompt in errors and warnings.
    .OUTPUTS
        String.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [AllowEmptyString()][Parameter(Mandatory)][string]$Text,
        [psobject]$TopicContext,
        [System.Collections.IDictionary]$Replacements = @{},
        [string]$PromptName = ''
    )
    Set-StrictMode -Version Latest
    $Ctx = Resolve-RSTopicContext -TopicContext $TopicContext
    $Manifest = $Ctx.Manifest
    $Topic = $Manifest['topic']
    $Framing = if ($Topic.Contains('framing')) { $Topic['framing'] } else { $null }
    $Render = @{
        name         = [string]$Topic['name']
        domainPhrase = if ($Framing -and $Framing.Contains('domainPhrase')) { [string]$Framing['domainPhrase'] } else { '' }
        camps        = @($Manifest['camps'])
        wording      = Read-RSTopicWording -TopicContext $Ctx
    }
    Expand-RSPromptTemplate -Text $Text -Context $Render -Registry (Get-RSPromptRegistry) -Replacements $Replacements -PromptName $PromptName
}
