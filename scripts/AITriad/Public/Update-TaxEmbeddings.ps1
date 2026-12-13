# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Update-TaxEmbeddings {
    <#
    .SYNOPSIS
        Regenerates taxonomy/embeddings.json from all POV JSON files.
    .DESCRIPTION
        Calls embed_taxonomy.py generate to rebuild the semantic embeddings
        used by Get-Tax -Similar. Requires Python with sentence-transformers.
    .PARAMETER AutoCommit
        On success, git-add + commit taxonomy/Origin/embeddings.json to the DATA repo
        with a machine-attributed message, so a run never leaves unattributed churn in
        the shared data checkout (t/2753). Default $true. Pipeline callers that own the
        broader commit pass -AutoCommit:$false. No-op when the file is unchanged, git is
        absent, or the data root is not a git work tree (warns, never throws).
    .EXAMPLE
        Update-TaxEmbeddings
    .EXAMPLE
        Update-TaxEmbeddings -AutoCommit:$false   # pipeline owns the commit
    .LINK
        Show-AITriadHelp
    .LINK
        Get-Tax
    .LINK
        Get-GraphNode
    .LINK
        Get-TaxonomyHealth
    .LINK
        Compare-Taxonomy
    .LINK
        Test-TaxonomyIntegrity
    .LINK
        Test-OntologyCompliance
    #>
    [CmdletBinding()]
    param(
        [switch]$AutoCommit = $true
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    # The work is RosettaStone's Update-RSTaxEmbeddings (t/2075; scripts/RosettaStone/WRAPPER-RULE.md). The platform command warns under its own
    # name; the warnings are merged into this pipeline and renamed IN PLACE, so this command's text is unchanged. Only the bound parameters are
    # forwarded (-AutoCommit is the platform's own default, the same $true). This command now refuses an INVALID topic.json before it writes.
    RosettaStone\Update-RSTaxEmbeddings -TopicContext (Get-AITriadTopicContext) @PSBoundParameters 3>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.WarningRecord]) { Write-Warning ($_.Message -replace '^Update-RSTaxEmbeddings:', 'Update-TaxEmbeddings:') }
        else { $_ }
    }
}
