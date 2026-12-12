# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-AITriadTopicContext {
    <#
    .SYNOPSIS
        The AI pack's RosettaStone topic context: the ONLY place AITriad turns its environment (data root, sources root, topic.json) into a context (t/2075, PA t/1948#4).
    .DESCRIPTION
        RosettaStone reads no environment variable and no config file, so the wrapper builds the context and passes it in as -TopicContext.
        The manifest comes from Get-AITriadTopicManifestForRead (never throws; an absent topic.json is the built-in pack with one WARN, a
        present but invalid one is the built-in pack with an ERROR record, TL t/1973#3). Validity is a PROPERTY of the context (IsValid,
        ValidityProblem), never a switch: a context that came from an invalid topic.json is returned INVALID, a platform command that
        writes refuses it, and a read uses the built-in manifest. AITriad never calls Use-RSTopic, so this does not set the session default.
    .PARAMETER DataRoot
        The data root (default: Get-DataRoot).
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([string]$DataRoot)
    if (-not $DataRoot) { $DataRoot = Get-DataRoot }
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot $DataRoot
    $Problem = ''
    $Path = Join-Path $DataRoot 'topic.json'
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        try { $null = Get-AITriadTopicManifest -DataRoot $DataRoot -WarningAction SilentlyContinue }
        catch {
            $Problem = (($_.Exception.Message -split "`n" | Where-Object { $_ -match 'Error:|Problem' } | Select-Object -First 1) -replace '^\s*', '')
            if (-not $Problem) { $Problem = "topic.json at '$Path' is invalid" }
        }
    }
    $Sources = try { Get-SourcesDir } catch { Write-Warning "Get-AITriadTopicContext: the sources root could not be resolved ($($_.Exception.Message)); the context has no SourcesRoot."; '' }
    # PackRoot is the directory topic.json lives in (the lib/topic meaning); the prompts folder is the separate PromptRoot fallback.
    RosettaStone\New-RSTopicContext -Manifest $Manifest -DataRoot $DataRoot -SourcesRoot ([string]$Sources) -PackRoot $DataRoot -PromptRoot (Join-Path $script:ModuleRoot 'Prompts') -ValidityProblem $Problem
}
