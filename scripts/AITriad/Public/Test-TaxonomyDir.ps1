# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-TaxonomyDir {
    <#
    .SYNOPSIS
        Pre-validate the taxonomy directory against the embed_taxonomy.py loader
        contract before running Update-TaxEmbeddings.
    .DESCRIPTION
        Predicts exactly which files embed_taxonomy.py's _load_taxonomy_nodes()
        would ingest, and flags any ingested file that would crash the embedding
        run. This answers the question "which taxonomy file is malformed?" in
        seconds instead of a bespoke diagnostic script (motivating incident: t/2875,
        where a stray entity_extraction_log.json with nodes keyed 'node_id' instead
        of 'id' crashed all three embed subcommands with KeyError: 'id').

        For each *.json file in the taxonomy directory it reports one of:
          - Skip    — in SKIP_FILES or an 'embeddings-*' index artifact (never ingested)
          - Ingest  — would be loaded as POV nodes; OK when every 'nodes' entry is a
                      dict containing an 'id'
          - Error   — would be ingested but is malformed (invalid JSON, 'nodes' is not
                      an array, or 'nodes' entries lack 'id') — this is the shape that
                      crashes the loader downstream

        The SKIP_FILES set is parsed from embed_taxonomy.py at runtime so this check
        stays in sync with the loader (the single source of truth) rather than
        drifting from a hardcoded copy. If the source cannot be parsed it falls back
        to a documented default and warns.
    .PARAMETER Path
        Taxonomy directory to scan. Defaults to Get-TaxonomyDir (the configured
        taxonomy/Origin directory).
    .PARAMETER PassThru
        Return a summary object (Ok, FileCount, IngestCount, SkipCount, Problems,
        Details) instead of only writing the human-readable report.
    .EXAMPLE
        Test-TaxonomyDir
        Scan the configured taxonomy directory and print a per-file report.
    .EXAMPLE
        if (-not (Test-TaxonomyDir -PassThru).Ok) { throw 'Fix taxonomy before embedding' }
        Gate a pipeline on a clean taxonomy directory.
    .LINK
        Show-AITriadHelp
    .LINK
        Update-TaxEmbeddings
    .LINK
        Test-TaxonomyIntegrity
    .LINK
        Get-TaxonomyHealth
    #>
    [CmdletBinding()]
    [OutputType([PSCustomObject])]
    param(
        [Parameter()]
        [string]$Path,

        [switch]$PassThru
    )

    Set-StrictMode -Version Latest
    $ErrorActionPreference = 'Stop'

    # A refusal about THIS command's own input is raised here, because the text names .aitriad.json and $env:AI_TRIAD_DATA_ROOT, which
    # the platform command cannot (PA t/2075#7). Everything else is RosettaStone's Test-RSTaxonomyDir (t/2075 step 2; scripts/RosettaStone/WRAPPER-RULE.md).
    if (-not $Path) { $Path = Get-TaxonomyDir }
    if (-not (Test-Path -LiteralPath $Path)) {
        throw (New-ActionableError -AsErrorRecord `
            -Goal 'Pre-validate the taxonomy directory before embedding' `
            -Problem "Taxonomy directory not found: $Path" `
            -Location 'Test-TaxonomyDir' `
            -NextSteps @(
                'Verify the data root is configured (.aitriad.json or $env:AI_TRIAD_DATA_ROOT).',
                'Pass an explicit -Path to the taxonomy directory.'
            ))
    }

    # The platform command warns under its own name and its -PassThru object carries TopicId; this command's text and object are unchanged.
    # Warnings are merged into the pipeline and renamed IN PLACE (so one that precedes a throw is not lost and none moves after the report).
    RosettaStone\Test-RSTaxonomyDir -TopicContext (Get-AITriadTopicContext) -Path $Path -PassThru:$PassThru 3>&1 | ForEach-Object {
        if ($_ -is [System.Management.Automation.WarningRecord]) { Write-Warning ($_.Message -replace '^Test-RSTaxonomyDir:', 'Test-TaxonomyDir:') }
        elseif ($_ -is [pscustomobject] -and $_.PSObject.Properties['TopicId']) { $_.PSObject.Properties.Remove('TopicId'); $_ }   # in place: keeps the type names (Select-Object would re-type it)
        else { $_ }
    }
}
