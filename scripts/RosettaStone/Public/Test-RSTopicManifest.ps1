# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-RSTopicManifest {
    <#
    .SYNOPSIS
        Validates a parsed topic manifest on its own: pack-format policy, then the topic JSON Schema, then the cross-field rules.
    .DESCRIPTION
        Returns { Ok, Issues, Manifest }. Issues is every problem found ({Code, Path, Message}); the first issue's Code is the one pinned by the shared
        vectors (lib/topic/__fixtures__/topic-manifest-cases.json). Manifest is a deep copy of the input when Ok, else $null. Cross-field rules run only
        when the structure is valid.

        Fails CLOSED: a schema file that is missing, will not parse, will not compile or has an unresolved reference is a defect of the INSTALLATION, not of
        the manifest, and is refused with an ActionableError (Exception.Data['TopicCode'] 'install_file_missing' or 'schema_unloadable'), never reported as
        a pass. (Test-Json returns $true for a schema it cannot read, so the result is trusted only when it raised no error.)

        Needs PowerShell 7.4 or later: the schema is JSON Schema draft 2020-12, which Test-Json reads from 7.4.
    .PARAMETER Manifest
        The parsed manifest: a hashtable from ConvertFrom-Json -AsHashtable (or anything, to be refused).
    .PARAMETER SchemaPath
        Override the schema file (default: the schema in this module's own folder, then the code checkout's taxonomy/schemas).
        For tests and installers only: NEVER derive it from a pack, a request or any user-writable path (a permissive schema passes every manifest).
        The code 'schema_unloadable' (and the refusal that carries it) is PowerShell-only: the shared vectors in lib/topic/__fixtures__ do not list it.
    .OUTPUTS
        PSCustomObject { Ok: bool; Issues: object[]; Manifest: hashtable or $null }.
    #>
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [AllowNull()][Parameter(Mandatory, Position = 0)]$Manifest,
        [string]$SchemaPath
    )
    Set-StrictMode -Version Latest

    $issues = @(Get-RSTopicManifestIssue -Manifest $Manifest -SchemaPath $SchemaPath)
    $ok = ($issues.Count -eq 0)
    [pscustomobject]@{ Ok = $ok; Issues = $issues; Manifest = $(if ($ok) { Copy-RSValue $Manifest } else { $null }) }
}
