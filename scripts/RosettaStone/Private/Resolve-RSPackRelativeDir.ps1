# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Resolve-RSPackRelativeDir {
    <#
    .SYNOPSIS
        The one containment check for a pack-relative directory a context holds (PA t/2075#12, #17): returns PackRoot + Value, or '' when there is nothing to join.
    .DESCRIPTION
        Value must match the topic schema's pattern for a directory (lib/topic PACK_DIR): up to six segments of letters, digits, '_' or '-' that each START with a letter, digit or '_' (so no
        leading '-' and no '..'), separated by '/', with no Windows device name (con, prn, aux, nul, com1-9, lpt1-9, with any extension) as a segment, no drive letter, no backslash and no trailing newline. A value that does not match is refused with an ActionableError naming it and
        Label (the manifest key or parameter it came from), never resolved. An empty Value or an empty PackRoot gives ''.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [AllowEmptyString()][string]$Value,
        [AllowEmptyString()][string]$PackRoot,
        [Parameter(Mandatory)][string]$Label,
        [Parameter(Mandatory)][string]$Location
    )
    Set-StrictMode -Version Latest
    if ([string]::IsNullOrEmpty($Value)) { return '' }
    if ($Value -cnotmatch '^([A-Za-z0-9_][A-Za-z0-9_-]{0,59}/){0,5}[A-Za-z0-9_][A-Za-z0-9_-]{0,59}(?![\s\S])' -or (Test-RSTopicReservedDeviceName $Value)) {
        throw (New-RSActionableError -Goal 'Build a topic context' `
            -Problem "$Label '$Value' is not a relative directory inside the pack (it must match the topic schema's pattern: up to six segments of letters, digits, '_' or '-', each starting with a letter, digit or '_', separated by '/', with no '..', no drive letter, no backslash and no Windows device name)." `
            -Location $Location `
            -NextSteps @("Name the directory relative to the pack root, for example taxonomy/Origin", 'Validate the manifest against taxonomy/schemas/topic.schema.json'))
    }
    if ([string]::IsNullOrEmpty($PackRoot)) { return '' }
    [System.IO.Path]::Combine($PackRoot, $Value)
}
