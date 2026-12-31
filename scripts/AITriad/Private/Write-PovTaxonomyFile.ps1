# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The PowerShell write funnel for POV taxonomy files (t/4356 PR C, C5; TL t/4356#1, #2, #4, #7 C-a).
# A POV file is written in its canonical TS format, JSON.stringify(o, null, 2) + "\n", by piping through
# Node (scripts/json-canonical.mjs), which also refuses any file whose registry format isn't that one.
# Read the file with Read-PovTaxonomyFile so ISO timestamps stay strings: a [datetime] coerced on read
# would be re-emitted with a different value (t/4366).

function Read-PovTaxonomyFile {
    <#
    .SYNOPSIS
        Reads a POV taxonomy file for a read-modify-write through Write-PovTaxonomyFile.
    .DESCRIPTION
        ConvertFrom-JsonPreserveShape: timestamps stay strings and one-element arrays stay arrays, so an
        untouched field comes back byte-identical. Every node is returned, superseded ones included.
    #>
    [CmdletBinding()]
    [OutputType([object])]
    param([Parameter(Mandatory)][string]$Path)
    ConvertFrom-JsonPreserveShape -Json ([System.IO.File]::ReadAllText($Path, [System.Text.UTF8Encoding]::new($false)))
}

function Write-PovTaxonomyFile {
    <#
    .SYNOPSIS
        Writes a POV taxonomy file in its canonical format through Node. Never falls back.
    .DESCRIPTION
        Serializes -Data to compact JSON (only as a carrier: Node re-parses it), then runs
        scripts/json-canonical.mjs, which re-emits JSON.stringify(o, null, 2) + "\n" and writes -Path
        atomically. If node is missing, the script is missing, or Node exits non-zero, this throws an
        ActionableError: a ConvertTo-Json fallback would silently reformat the file (TL t/4356#7 C-a).
        Carries Write-Utf8NoBom's guards, so moving a writer onto the funnel drops none of them: the
        t/2902 dirty-tree guard (Assert-DataWriteAllowed, or Assert-CleanDataTree with -RequireCleanTree)
        and the 10 MB corrupted-content block, which here throws instead of skipping. Callers keep their
        own ShouldProcess checks.
    .PARAMETER Path
        The target POV file. Its registry entry (lib/data-formats/file-writers.json) must be pretty2-lf-nl.
    .PARAMETER Data
        The whole document, as read by Read-PovTaxonomyFile and modified.
    .PARAMETER RequireCleanTree
        Hard-block unless the target is clean (Write-Utf8NoBom -RequireCleanTree semantics).
    .PARAMETER AllowDirty
        Opt a legitimate sequential rewriter out of the dirty-tree guard (Write-Utf8NoBom semantics).
    #>
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][object]$Data,
        [switch]$RequireCleanTree,
        [switch]$AllowDirty
    )
    $Node = Get-Command -Name node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $Node) {
        New-ActionableError -Goal "write $Path in its canonical format" `
            -Problem 'node is not on PATH; the PowerShell taxonomy write funnel needs Node to serialize (no ConvertTo-Json fallback, by design)' `
            -Location 'Write-PovTaxonomyFile' `
            -NextSteps @('Install Node 22 (the version CI uses) and make sure `node` is on PATH', 'Re-run the command; nothing was written') -Throw
    }
    $Script = Join-Path $script:RepoRoot 'scripts' 'json-canonical.mjs'
    if (-not (Test-Path -LiteralPath $Script)) {
        New-ActionableError -Goal "write $Path in its canonical format" `
            -Problem "the canonical serializer $Script is missing" `
            -Location 'Write-PovTaxonomyFile' `
            -NextSteps @('Run from a full ai-triad-research checkout (scripts/json-canonical.mjs ships with the repo)', 'Nothing was written') -Throw
    }

    $Json = ConvertTo-Json -InputObject $Data -Depth 100 -Compress
    if ($Json.Length -gt 10MB) {
        New-ActionableError -Goal "write $Path in its canonical format" `
            -Problem "the serialized document is $([math]::Round($Json.Length / 1MB, 1)) MB, which signals corrupted content (Write-Utf8NoBom's 10 MB block)" `
            -Location 'Write-PovTaxonomyFile' `
            -NextSteps @('Check the document for runaway encoding or duplicated content', 'Nothing was written') -Throw
    }
    # t/2902 dirty-tree guard, exactly as Write-Utf8NoBom applies it.
    if ($RequireCleanTree) {
        if (-not $AllowDirty -and (Get-Command Assert-CleanDataTree -ErrorAction SilentlyContinue)) { Assert-CleanDataTree -Path $Path }
    }
    elseif (Get-Command Assert-DataWriteAllowed -ErrorAction SilentlyContinue) {
        Assert-DataWriteAllowed -Path $Path -AllowDirty:$AllowDirty
    }

    $Carrier = [System.IO.Path]::GetTempFileName()
    try {
        [System.IO.File]::WriteAllText($Carrier, $Json, [System.Text.UTF8Encoding]::new($false))
        $Run = Invoke-JsonCanonical -Node $Node.Source -Script $Script -In $Carrier -Out $Path
        $Output = $Run.Output
        $Exit = $Run.Exit
        if ($Exit -ne 0) {
            New-ActionableError -Goal "write $Path in its canonical format" `
                -Problem "json-canonical.mjs exited $Exit`: $(@($Output) -join ' ')" `
                -Location 'Write-PovTaxonomyFile' `
                -NextSteps @('Exit 3 or 4: the file has no pretty2-lf-nl entry in lib/data-formats/file-writers.json and is not a camp or situations file its topic.json names; use its own writer, correct topic.json, or add the entry', 'Exit 5: the data did not serialize to valid JSON', 'The target file was not modified') -Throw
        }
        # t/3006: the next command re-checks the files instead of trusting a cache up to 30 s old.
        $script:TaxonomyCacheLastCheck = $null
    }
    finally {
        Remove-Item -LiteralPath $Carrier -Force -ErrorAction SilentlyContinue
    }
}

function Invoke-JsonCanonical {
    # One run of scripts/json-canonical.mjs. Exit 3 means -Out is not in the registry, which lists the AI corpus;
    # another topic's own camp files have the same format (t/3271).
    param([string]$Node, [string]$Script, [string]$In, [string]$Out)
    $Output = & $Node $Script --in $In --out $Out 2>&1
    $Exit = $LASTEXITCODE
    if ($Exit -eq 3 -and (Test-TopicTaxonomyFilePath -Path $Out)) {
        $Output = & $Node $Script --in $In --out $Out --topic-file yes 2>&1
        $Exit = $LASTEXITCODE
    }
    [pscustomobject]@{ Exit = $Exit; Output = $Output }
}

function Format-PovTaxonomyFile {
    # Re-emits a camp file in its canonical format after a surgical edit, which writes a new array on one line (t/3950).
    # Node reads the file itself, so no value passes through PowerShell's parser.
    param([Parameter(Mandatory)][string]$Path)
    $Node = Get-Command -Name node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $Script = Join-Path $script:RepoRoot 'scripts' 'json-canonical.mjs'
    $Run = if ($Node -and (Test-Path -LiteralPath $Script)) { Invoke-JsonCanonical -Node $Node.Source -Script $Script -In $Path -Out $Path }
    else { [pscustomobject]@{ Exit = -1; Output = 'node or scripts/json-canonical.mjs is missing' } }
    if ($Run.Exit -ne 0) {
        New-ActionableError -Goal "put $Path back in its canonical format" `
            -Problem "json-canonical.mjs exited $($Run.Exit): $(@($Run.Output) -join ' ')" `
            -Location 'Format-PovTaxonomyFile' `
            -NextSteps @('The edit is saved and the file is valid JSON, but its format is not canonical', 'Fix the cause and run: node scripts/json-canonical.mjs --in <file> --out <file>') -Throw
    }
}
