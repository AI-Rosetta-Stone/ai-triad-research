# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Test-AITSourceList {
    <#
    .SYNOPSIS
        Checks the SOURCES list of the weekly report: link, title, date, publisher and duplicates. No AI call, no import.
    .DESCRIPTION
        Reads only the report's SOURCES section and gives each source one verdict:
        accepted, refused, needs_look or paywalled, with the reason and the publisher's kind. Lines it
        cannot read are listed. Refused and paywalled sites are not opened. Every other link is, through the shared guarded fetcher (public http/https addresses only, size and time limits).
        The report and the pages are treated as untrusted text. Writes one JSON result file.
    .PARAMETER Path
        The report. Default: the newest .md or .txt file in ~/ai-triad-weekly.
    .PARAMETER OutFile
        The result file. Default: the report's path with '.checked.json' in place of its extension.
    .PARAMETER PublisherList
        The permitted and refused publishers. Default: curation-publishers.json in the module.
    .EXAMPLE
        Test-AITSourceList
    .EXAMPLE
        (Test-AITSourceList -Path ./report.md).sources | Where-Object status -eq 'accepted'
    #>
    [CmdletBinding(SupportsShouldProcess)]
    [OutputType([pscustomobject])]
    param(
        [string]$Path,
        [string]$OutFile,
        [string]$PublisherList = (Join-Path $script:ModuleRoot 'curation-publishers.json'),
        [ValidateRange(1, 200)][int]$MaxSources = 60
    )
    Set-StrictMode -Version Latest

    $goal = 'Check the weekly source list'
    if (-not $Path) {
        $folder = Join-Path $HOME 'ai-triad-weekly'
        $newest = @(Get-ChildItem -LiteralPath $folder -File -ErrorAction SilentlyContinue |
            Where-Object Extension -in '.md', '.txt' | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1)
        if ($newest.Count -eq 0) {
            throw (New-ActionableError -PassThru -ErrorType 'NoReport' -Goal $goal -Problem "No .md or .txt report in $folder" `
                -Location 'Test-AITSourceList' -NextSteps @("Save the report into $folder", 'Or pass -Path'))
        }
        $Path = $newest[0].FullName
    }
    $file = Get-Item -LiteralPath $Path -ErrorAction Stop
    if ($file.Length -gt 2MB) {
        throw (New-ActionableError -PassThru -ErrorType 'ReportTooLarge' -Goal $goal -Problem "The report is $($file.Length) bytes (limit 2 MB)" `
            -Location 'Test-AITSourceList' -NextSteps @('Save only the report text'))
    }
    $list = Read-SourceList -Text ([System.IO.File]::ReadAllText($file.FullName))
    if (-not $list.Found) {
        throw (New-ActionableError -PassThru -ErrorType 'NoSourcesSection' -Goal $goal -Problem "The report has no line reading SOURCES" `
            -Location 'Test-AITSourceList' -NextSteps @('Add the SOURCES paragraph to the weekly prompt (D-352)'))
    }
    $sourcesDir = Get-SourcesDir
    if (-not (Test-Path -LiteralPath $sourcesDir)) {
        throw (New-ActionableError -PassThru -ErrorType 'SourcesMissing' -Goal $goal -Problem "No sources folder at $sourcesDir, so duplicates cannot be checked" `
            -Location 'Test-AITSourceList' -NextSteps @('Set $env:AI_TRIAD_SOURCES_ROOT or clone ai-triad-sources'))
    }
    $publishers = Get-SourcePublisherList -Path $PublisherList
    $index = Get-SourceIdentityIndex -SourcesDir $sourcesDir

    $seen = @{}
    $n = 0
    $results = foreach ($e in $list.Entries) {
        $n++
        $key = if ($e.Url) { ConvertTo-SourceUrlKey -Url $e.Url } else { $null }
        $v = if ($n -gt $MaxSources) { [pscustomobject]@{ Status = 'needs_look'; Reason = "over the limit of $MaxSources sources; not checked"; Kind = '' } }
             elseif ($key -and $seen.ContainsKey($key)) { [pscustomobject]@{ Status = 'refused'; Reason = "same link as line $($seen[$key])"; Kind = '' } }
             else { Test-SourceListEntry -Entry $e -Index $index -Publishers $publishers }
        if ($key -and -not $seen.ContainsKey($key)) { $seen[$key] = $e.Line }
        [pscustomobject][ordered]@{
            status = $v.Status; reason = $v.Reason; kind = $v.Kind; line = $e.Line
            title = $e.Title; authors = $e.Authors; publisher = $e.Publisher; date = $e.Date
            url = $e.Url; pdfUrl = $e.PdfUrl; cohort = $e.Cohort; type = $e.Type
        }
    }
    $results = @($results)
    $result = [pscustomobject][ordered]@{
        report  = $file.Name
        checked = [datetime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ')
        sources = $results
        unread  = @($list.Unread | ForEach-Object { [pscustomobject]@{ line = $_.Line; text = $_.Text } })
    }
    if (-not $OutFile) { $OutFile = [System.IO.Path]::ChangeExtension($file.FullName, '.checked.json') }
    if ($PSCmdlet.ShouldProcess($OutFile, 'Write the result file')) {
        Write-Utf8NoBom -Path $OutFile -Value ($result | ConvertTo-Json -Depth 6)
    }
    $counts = ($results | Group-Object status | ForEach-Object { "$($_.Count) $($_.Name)" }) -join ', '
    Write-Verbose "Test-AITSourceList: $($results.Count) source(s): $counts; $(@($result.unread).Count) unread line(s)."
    $result
}
