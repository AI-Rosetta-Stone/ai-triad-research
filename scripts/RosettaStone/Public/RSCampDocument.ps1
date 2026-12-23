# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# The write boundary for a pack's camp and situations files (t/2075 step 4; PA t/1948#22, t/2075#31): one path, from the context, for the
# caller's read, its data-tree guard and the write; one canonical form, serialized by this module's own Node script; no ConvertTo-Json fallback.

# Larger than this is corrupted content (the block AITriad's Write-PovTaxonomyFile carries).
$script:RSCampDocumentLimit = 10MB

function Get-RSCampDocumentRelativePath {
    # The bucket's file, relative to the pack root: a camp key gives that camp's taxonomyFile, 'situations' the manifest's situations file.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Fact, [Parameter(Mandatory)][string]$Bucket, [Parameter(Mandatory)][string]$Location)
    Set-StrictMode -Version Latest
    $Manifest = $Fact.Manifest
    $File = $null
    if ($Bucket -ceq 'situations') {
        if ($Manifest.Contains('situations') -and $Manifest['situations'] -and $Manifest['situations'].Contains('file')) { $File = [string]$Manifest['situations']['file'] }
    } else {
        $Camp = @($Manifest['camps'] | Where-Object { [string]$_['key'] -ceq $Bucket }) | Select-Object -First 1
        if ($Camp -and $Camp.Contains('taxonomyFile')) { $File = [string]$Camp['taxonomyFile'] }
    }
    if (-not $File) {
        throw (New-RSActionableError -Goal 'Find a camp document' -Problem "The topic '$($Fact.TopicId)' names no file for the bucket '$Bucket'." -Location $Location `
                -NextSteps @("Pass one of the manifest's camp keys, or 'situations' when the manifest has a situations file"))
    }
    $Taxonomy = $Manifest['topic']
    $Dir = if ($Taxonomy.Contains('taxonomyDir')) { [string]$Taxonomy['taxonomyDir'] } else { 'taxonomy' }
    ('{0}/{1}' -f $Dir.Replace('\', '/').TrimEnd('/'), $File) -replace '^\./', ''
}

function Get-RSCampDocumentPath {
    <#
    .SYNOPSIS
        The one path of a bucket's taxonomy file in a topic's pack: read it, guard it and write it there.
    .DESCRIPTION
        Resolves through Resolve-RSPackPath for a write, so a path with a link on it is refused. With -ExpectedPath (a caller that also resolves
        the file its own way) it refuses, naming both, when the two are not the same file; it never picks one.
    .PARAMETER TopicContext
        The topic context (New-RSTopicContext); resolved by Resolve-RSTopicContext when omitted. It must be valid for writes and have a PackRoot.
    .PARAMETER Bucket
        A camp key of the manifest, or 'situations'.
    .PARAMETER ExpectedPath
        The path the caller would have used.
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter()][psobject]$TopicContext,
        [Parameter(Mandatory)][string]$Bucket,
        [string]$ExpectedPath
    )
    Set-StrictMode -Version Latest
    $Context = Resolve-RSTopicContext -TopicContext $TopicContext
    Assert-RSTopicContextValid -TopicContext $Context -Command 'Get-RSCampDocumentPath'
    $Fact = Get-RSTopicContextFact -TopicContext $Context -Command 'Get-RSCampDocumentPath'
    $Relative = Get-RSCampDocumentRelativePath -Fact $Fact -Bucket $Bucket -Location 'Get-RSCampDocumentPath'
    $Path = Resolve-RSPackPath -PackRoot $Fact.PackRoot -RelativePath $Relative -Intent Write -Label 'camp document' -Location 'Get-RSCampDocumentPath'
    if ($ExpectedPath) {
        $Comparison = if ($IsWindows -or $IsMacOS) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
        if (-not (Get-RSRealPath -Path $ExpectedPath).Equals((Get-RSRealPath -Path $Path), $Comparison)) {
            throw (New-RSActionableError -Goal 'Find a camp document' `
                    -Problem "The caller's path and the topic's path for '$Bucket' are different files: caller '$ExpectedPath', topic '$Path'. Nothing was read or written." `
                    -Location 'Get-RSCampDocumentPath' `
                    -NextSteps @("Make the data configuration's taxonomy directory and the manifest's topic.taxonomyDir name the same folder"))
        }
    }
    $Path
}

function Save-RSCampDocument {
    <#
    .SYNOPSIS
        Writes a camp's or the situations taxonomy document to its pack file in the canonical form; returns the path written.
    .DESCRIPTION
        The text is JSON.stringify(o, null, 2) + "\n" (UTF-8, no BOM, LF) from tools/canonical-json.mjs, carried both ways through temporary files,
        and written by Write-RSPackTextFile (a temporary file and a rename; links refused). Node missing or failing is an ActionableError and
        nothing is written. This module never calls AITriad: a wrapper that writes a data-of-record file asserts its data-tree guard first.
    .PARAMETER TopicContext
        The topic context (New-RSTopicContext); resolved by Resolve-RSTopicContext when omitted.
    .PARAMETER Bucket
        A camp key of the manifest, or 'situations'.
    .PARAMETER Document
        The whole document, as read and modified (timestamps kept as strings by the reader).
    #>
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter()][psobject]$TopicContext,
        [Parameter(Mandatory)][string]$Bucket,
        [Parameter(Mandatory)][object]$Document
    )
    Set-StrictMode -Version Latest
    $Context = Resolve-RSTopicContext -TopicContext $TopicContext
    $Path = Get-RSCampDocumentPath -TopicContext $Context -Bucket $Bucket
    $Fact = Get-RSTopicContextFact -TopicContext $Context -Command 'Save-RSCampDocument'
    $Relative = Get-RSCampDocumentRelativePath -Fact $Fact -Bucket $Bucket -Location 'Save-RSCampDocument'

    $Node = Get-Command -Name node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $Script = [System.IO.Path]::Combine($PSScriptRoot, '..', 'tools', 'canonical-json.mjs')
    if (-not $Node -or -not (Test-Path -LiteralPath $Script -PathType Leaf)) {
        throw (New-RSActionableError -Goal "Write $Path in its canonical form" `
                -Problem $(if (-not $Node) { 'node is not on PATH; there is no ConvertTo-Json fallback, by design' } else { "the serializer $Script is missing" }) `
                -Location 'Save-RSCampDocument' -NextSteps @('Install Node 22 and make sure `node` is on PATH', 'Reinstall the module if the serializer is missing', 'Nothing was written'))
    }
    $Json = ConvertTo-Json -InputObject $Document -Depth 100 -Compress
    if ($Json.Length -gt $script:RSCampDocumentLimit) {
        throw (New-RSActionableError -Goal "Write $Path in its canonical form" `
                -Problem "The serialized document is $([math]::Round($Json.Length / 1MB, 1)) MB, which signals corrupted content (10 MB block)." `
                -Location 'Save-RSCampDocument' -NextSteps @('Check the document for runaway encoding or duplicated content', 'Nothing was written'))
    }
    $In = [System.IO.Path]::GetTempFileName()
    $Out = [System.IO.Path]::GetTempFileName()
    try {
        $Utf8 = [System.Text.UTF8Encoding]::new($false)
        [System.IO.File]::WriteAllText($In, $Json, $Utf8)  # sink-guard-allow: a temporary carrier file, not a pack file
        $Output = & $Node.Source $Script --in $In --out $Out 2>&1
        if ($LASTEXITCODE -ne 0) {
            throw (New-RSActionableError -Goal "Write $Path in its canonical form" -Problem "canonical-json.mjs exited $LASTEXITCODE`: $(@($Output) -join ' ')" `
                    -Location 'Save-RSCampDocument' -NextSteps @('Exit 5: the document did not serialize to valid JSON', 'The target file was not modified'))
        }
        $Text = [System.IO.File]::ReadAllText($Out, $Utf8)
        Write-RSPackTextFile -PackRoot $Fact.PackRoot -RelativePath $Relative -Text $Text -Label 'camp document' -Location 'Save-RSCampDocument'
    } finally {
        Remove-Item -LiteralPath $In, $Out -Force -ErrorAction SilentlyContinue
    }
}
