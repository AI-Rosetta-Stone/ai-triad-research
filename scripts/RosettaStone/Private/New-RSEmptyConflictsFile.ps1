# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function New-RSEmptyConflictsFile {
    # A new topic starts with an empty conflicts file: the embeddings build refuses a topic with none (t/3380).
    # Returns the path relative to the pack, for the creating commit.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$Pack)
    $Relative = 'conflicts/conflicts.json'
    $Empty = "{`n  `"_schema_version`": `"2.0`",`n  `"conflict_count`": 0,`n  `"conflicts`": []`n}`n"
    [System.IO.File]::WriteAllText([System.IO.Path]::Combine($Pack, 'conflicts', 'conflicts.json'), $Empty, [System.Text.UTF8Encoding]::new($false))  # sink-guard-allow: creates the file in a brand-new topic, so there is no existing data to guard
    $Relative
}
