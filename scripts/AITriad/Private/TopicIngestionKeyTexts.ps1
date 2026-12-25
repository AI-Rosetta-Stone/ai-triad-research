# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-TopicCampKeyTexts {
    [CmdletBinding()]
    [OutputType([object[]])]
    param([Parameter(Mandatory)][string]$PackRoot, [Parameter(Mandatory)][string]$CampKey)
    Set-StrictMode -Version Latest
    $path = Join-Path (Join-Path $PackRoot 'camps') "$CampKey.profile.json"
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @() }
    $profile = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
    if ($profile.PSObject.Properties['keyTexts']) { return @($profile.keyTexts) }
    if ($profile.PSObject.Properties['key_texts']) { return @($profile.key_texts) }
    return @()
}
