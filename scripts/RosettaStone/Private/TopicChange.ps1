# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Resolve-RSTopicChangePath {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$PackRoot, [Parameter(Mandatory)][string]$RelativePath)
    if ([System.IO.Path]::IsPathRooted($RelativePath)) { return '' }
    $root = [System.IO.Path]::GetFullPath($PackRoot).TrimEnd([char]92, [char]47)
    $candidate = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($root, $RelativePath))
    $prefix = $root + [System.IO.Path]::DirectorySeparatorChar
    $comparison = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    if ($candidate.Equals($root, $comparison) -or $candidate.StartsWith($prefix, $comparison)) { return $candidate }
    return ''
}

function Get-RSTopicChangeFinding {
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][string]$PackRoot, [string[]]$Files)
    Set-StrictMode -Version Latest

    $findings = [System.Collections.Generic.List[pscustomobject]]::new()
    foreach ($finding in @(Find-TopicSecret -Root $PackRoot -RelativePath $Files)) { $findings.Add($finding) }

    $manifestPath = Join-Path $PackRoot 'topic.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { return $findings.ToArray() }
    $manifest = $null
    try {
        $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json -AsHashtable -Depth 50
    }
    catch {
        $findings.Add([pscustomobject]@{ Severity = 'error'; Code = 'manifest_json'; Path = 'topic.json'; Message = 'topic.json is not valid JSON.' })
        return $findings.ToArray()
    }
    $manifestCheck = Test-RSTopicManifest -Manifest $manifest
    if (-not $manifestCheck.Ok) {
        foreach ($issue in @($manifestCheck.Issues)) {
            $findings.Add([pscustomobject]@{ Severity = 'error'; Code = [string]$issue.Code; Path = 'topic.json'; Message = [string]$issue.Message })
        }
        return $findings.ToArray()
    }

    $taxonomyRelative = Get-RSTaxonomyRelativeDir -Manifest $manifest
    $taxonomyPath = Resolve-RSTopicChangePath -PackRoot $PackRoot -RelativePath $taxonomyRelative
    if (-not $taxonomyPath) {
        $findings.Add([pscustomobject]@{ Severity = 'error'; Code = 'taxonomy_path_escape'; Path = 'topic.json'; Message = 'taxonomyDir must stay inside the topic pack.' })
        return $findings.ToArray()
    }
    if (-not (Test-Path -LiteralPath $taxonomyPath -PathType Container)) {
        $findings.Add([pscustomobject]@{ Severity = 'error'; Code = 'taxonomy_missing'; Path = ($taxonomyRelative -replace '[\\]', '/'); Message = 'The taxonomy directory named by topic.json does not exist.' })
        return $findings.ToArray()
    }

    $context = New-RSTopicContext -Manifest $manifest -DataRoot $PackRoot -SourcesRoot (Join-Path $PackRoot 'sources') -PackRoot $PackRoot
    $taxonomyCheck = Test-RSTaxonomyDir -TopicContext $context -Path $taxonomyPath -PassThru 6>$null
    foreach ($detail in @($taxonomyCheck.Details | Where-Object { $_.Severity -eq 'Error' })) {
        $relative = (Join-Path $taxonomyRelative ([string]$detail.File)) -replace '[\\]', '/'
        $findings.Add([pscustomobject]@{ Severity = 'error'; Code = 'taxonomy_invalid'; Path = $relative; Message = [string]$detail.Reason })
    }

    $situationPath = Join-Path $taxonomyPath 'situations.json'
    if (Test-Path -LiteralPath $situationPath -PathType Leaf) {
        $situationRelative = (Join-Path $taxonomyRelative 'situations.json') -replace '[\\]', '/'
        try {
            $situations = Get-Content -Raw -LiteralPath $situationPath | ConvertFrom-Json
            $campKeys = @($manifest['camps'] | ForEach-Object { [string]$_['key'] })
            $nullSentinels = @('null', 'none', 'n/a', 'tbd', '-')
            foreach ($node in @($situations.nodes)) {
                $description = if ($node.PSObject.Properties['description']) { [string]$node.description } else { '' }
                if ($description.TrimStart().StartsWith('[DEPRECATED]')) { continue }
                $complete = $true
                $interpretations = if ($node.PSObject.Properties['interpretations']) { $node.interpretations } else { $null }
                if (-not $interpretations) { $complete = $false }
                else {
                    foreach ($campKey in $campKeys) {
                        if (-not $interpretations.PSObject.Properties[$campKey]) { $complete = $false; break }
                        $entry = $interpretations.$campKey
                        if (-not $entry -or $entry -is [string]) { $complete = $false; break }
                        foreach ($field in 'belief', 'desire', 'intention') {
                            if (-not $entry.PSObject.Properties[$field]) { $complete = $false; break }
                            $value = ([string]$entry.$field).Trim()
                            if (-not $value -or $value -in $nullSentinels) { $complete = $false; break }
                        }
                        if (-not $complete) { break }
                    }
                }
                if (-not $complete) {
                    $nodeId = if ($node.PSObject.Properties['id']) { [string]$node.id } else { '(missing id)' }
                    # A warning: the first ideas draft a situation's readings as plain text, and a camp added later has none yet.
                    $findings.Add([pscustomobject]@{ Severity = 'warning'; Code = 'situation_bdi_incomplete'; Path = $situationRelative; Message = "Situation '$nodeId' needs a non-empty belief, desire and intention for every camp." })
                }
            }
        }
        catch {
            $findings.Add([pscustomobject]@{ Severity = 'error'; Code = 'situation_json'; Path = $situationRelative; Message = 'situations.json is not valid JSON or has no readable nodes array.' })
        }
    }
    return $findings.ToArray()
}
