# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Get-RSTopicSchemaPath {
    # The topic schema file, looked up in this module's OWN folder first (a package carries it there), then where a code checkout or an
    # AITriad package keeps it. Returns the first candidate that exists, else the own-folder path (so the refusal names it).
    [CmdletBinding()]
    [OutputType([string])]
    param()
    $Own = [System.IO.Path]::Combine($PSScriptRoot, '..', 'schemas', 'topic.schema.json')
    $Candidates = @(
        $Own
        [System.IO.Path]::Combine($script:SchemaSearchRoot, 'taxonomy', 'schemas', 'topic.schema.json')
        [System.IO.Path]::Combine($script:SchemaSearchRoot, '..', 'taxonomy', 'schemas', 'topic.schema.json')
    )
    foreach ($Candidate in $Candidates) {
        if (Test-Path -LiteralPath $Candidate -PathType Leaf) { return [System.IO.Path]::GetFullPath($Candidate) }
    }
    [System.IO.Path]::GetFullPath($Own)
}
