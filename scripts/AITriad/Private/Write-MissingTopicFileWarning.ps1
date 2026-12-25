# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Write-MissingTopicFileWarning {
    <#
    .SYNOPSIS
        Warns that a taxonomy file the active topic names is not there, and what the command's result leaves out because of it (t/3275).
    #>
    [CmdletBinding()]
    [OutputType([void])]
    param(
        [Parameter(Mandatory)][string]$Command,
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Effect
    )
    Write-Warning "$Command`: the topic's taxonomy file $Path is missing, so $Effect. Restore it, or check that topic.json is valid and names the right file, and that taxonomy_dir in .aitriad.json names the right folder."
}
