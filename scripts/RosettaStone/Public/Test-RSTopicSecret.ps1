# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-RSTopicSecret {
    <#
    .SYNOPSIS
        Scans a topic pack for hard-coded keys, passwords and private keys before it is pushed (t/3205).
    .DESCRIPTION
        Reports the file and line of each suspected secret, never the matched value. A non-empty finding
        list means the pack must not be pushed. Every file is scanned except .git contents and known binary
        types (documents, images, archives, media, fonts, executables). Files over 100 MB and unreadable
        files are findings rather than silent passes.
    .PARAMETER Path
        Pack folder to scan. Defaults to the session topic's PackRoot.
    .PARAMETER TopicContext
        Optional explicit topic context used when Path is not supplied.
    .OUTPUTS
        PSCustomObject { Passed, Path, Findings[] }, where each finding has severity, code, path and message.
    .EXAMPLE
        Test-RSTopicSecret -Path ./energy-policy
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [string]$Path,
        [psobject]$TopicContext
    )
    Set-StrictMode -Version Latest
    if (-not $Path) {
        $ctx = Resolve-RSTopicContext -TopicContext $TopicContext
        $Path = [string]$ctx.PackRoot
    }
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        throw (New-RSActionableError -Goal 'Scan a topic pack for hard-coded secrets' `
            -Problem "Topic pack directory not found: $Path" `
            -Location 'Test-RSTopicSecret' `
            -NextSteps @('Pass an existing pack directory with -Path', 'Or set a session topic with Use-RSTopic'))
    }
    $fullPath = (Resolve-Path -LiteralPath $Path).ProviderPath
    $findings = @(Find-TopicSecret -Root $fullPath)
    [pscustomobject]@{
        Passed   = ($findings.Count -eq 0)
        Path     = $fullPath
        Findings = $findings
    }
}
