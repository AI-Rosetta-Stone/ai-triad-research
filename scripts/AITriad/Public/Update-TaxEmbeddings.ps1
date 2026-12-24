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
    $Context = Get-AITriadTopicContext
    # Before this move the loader wrote where .aitriad.json said (Get-TaxonomyDir); now it writes where the manifest says (the context's TaxonomyDir).
    # When the two differ a non-default taxonomy_dir would move the write silently, so refuse (PA t/2075#17).
    $Configured = [System.IO.Path]::GetFullPath((Get-TaxonomyDir)).TrimEnd('\', '/')
    $FromManifest = if ($Context.TaxonomyDir) { [System.IO.Path]::GetFullPath($Context.TaxonomyDir).TrimEnd('\', '/') } else { '' }
    $Cmp = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
    if (-not [string]::Equals($Configured, $FromManifest, $Cmp)) {
        $HasManifest = Test-Path -LiteralPath (Join-Path $Context.DataRoot 'topic.json') -PathType Leaf
        $Shown = if ($FromManifest) { $FromManifest } else { '(none)' }
        if ($HasManifest) {
            $Problem = "The taxonomy directory in .aitriad.json ($Configured) is not the one topic.json names ($Shown). The embedding loader now writes where the manifest says, so the write would move."
            $Steps = @('Align them: make taxonomy_dir in .aitriad.json and topic.taxonomyDir in topic.json name the same directory', 'Run Update-TaxEmbeddings again')
        } else {
            $Problem = "The taxonomy directory in .aitriad.json ($Configured) is not the built-in AI manifest's ($Shown), and there is no topic.json in the data root. The embedding loader now writes where the manifest says, so the write would move."
            $Steps = @("Add a topic.json to the data root whose topic.taxonomyDir names the configured directory ($Configured, relative to the data root)", 'Run Update-TaxEmbeddings again')
        }
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Regenerate taxonomy/embeddings.json from the POV JSON files' `
            -Problem $Problem `
            -Location 'Update-TaxEmbeddings' `
            -NextSteps $Steps)
    }
    RosettaStone\Update-RSTaxEmbeddings -TopicContext $Context -PlainGitRoot (Get-DataRoot -IgnoreEnvOverride) @PSBoundParameters 3>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.WarningRecord]) { Write-Warning ($_.Message -replace '^Update-RSTaxEmbeddings:', 'Update-TaxEmbeddings:') }
        else { $_ }
    }
    $script:TaxonomyCacheLastCheck = $null   # t/3006: the next command re-checks embeddings.json
}
