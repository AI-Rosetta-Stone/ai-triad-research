# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Add-TopicPackFinding {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[pscustomobject]]$Findings,
        [Parameter(Mandatory)][string]$Code,
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Message
    )
    $Findings.Add([pscustomobject]@{ Severity = 'error'; Code = $Code; Path = $Path; Message = $Message })
}

function Invoke-TopicPackGit {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$PackRoot, [Parameter(Mandatory)][string[]]$Arguments)
    Set-StrictMode -Version Latest
    $configuredRoot = Get-DataRoot -IgnoreEnvOverride
    $sameRepository = & (Get-Module RosettaStone) { param($Folder, $Root) Test-RSSameRepository -Folder $Folder -Root $Root } $PackRoot $configuredRoot
    if ($sameRepository) { return Invoke-AITDataGit -Directory $PackRoot -Arguments $Arguments }
    try { return RosettaStone\Invoke-RSTopicGit -Path $PackRoot -Arguments $Arguments }
    catch {
        return [pscustomobject]@{ ExitCode = 128; Output = @(); Error = $_.Exception.Message; Refused = $true }
    }
}

function Get-TopicQuoteText {
    # The source text a saved summary repeats: verbatim of every point and claim, and of the quotes folded into them.
    # What the summary check removed is still published with the file, so its quotes and passages count too (t/3960).
    param($Summary)
    Set-StrictMode -Version Latest
    $items = @()
    if ($Summary.PSObject.Properties['pov_summaries'] -and $Summary.pov_summaries) {
        $items += @($Summary.pov_summaries.PSObject.Properties | ForEach-Object { $_.Value } | Where-Object { $_ -and $_.PSObject.Properties['key_points'] } | ForEach-Object { $_.key_points })
    }
    if ($Summary.PSObject.Properties['factual_claims']) { $items += @($Summary.factual_claims) }
    $removed = @(if ($Summary.PSObject.Properties['fidelity'] -and $Summary.fidelity.PSObject.Properties['removed']) { $Summary.fidelity.removed })
    $items += @($removed | Where-Object { $_ -and $_.PSObject.Properties['key_point'] } | ForEach-Object { $_.key_point })
    foreach ($sentence in @($removed | Where-Object { $_ -and $_.PSObject.Properties['sentences'] } | ForEach-Object { $_.sentences })) {
        if ($sentence -and $sentence.PSObject.Properties['passage'] -and "$($sentence.passage)".Trim()) { "$($sentence.passage)" -replace "`r`n", "`n" }
    }
    $items += @($items | Where-Object { $_ -and $_.PSObject.Properties['evidence_spans'] } | ForEach-Object { $_.evidence_spans })
    foreach ($item in @($items | Where-Object { $_ -and $_.PSObject.Properties['verbatim'] })) {
        foreach ($quote in @($item.verbatim)) { if ("$quote".Trim()) { "$quote" -replace "`r`n", "`n" } }
    }
}

function Measure-TopicCopiedWord {
    # Words of the document a summary repeats, each place counted once (Limit-CopiedText's rule: a sentence used twice
    # costs once). A quote that is not in the document as written is counted in full.
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text, [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$Quotes)
    Set-StrictMode -Version Latest
    $ranges = [System.Collections.Generic.List[object]]::new()
    $words = 0
    foreach ($quote in @($Quotes | Select-Object -Unique)) {
        # A quote inside another is already counted there; alone it would be found at its first place only (t/3493).
        if (@($Quotes | Where-Object { $_.Length -gt $quote.Length -and $_.Contains($quote) }).Count) { continue }
        $at = $Text.IndexOf($quote, [System.StringComparison]::Ordinal)
        if ($at -lt 0) { $words += [regex]::Matches($quote, '\S+').Count }
        else { $ranges.Add([pscustomobject]@{ Start = $at; End = $at + $quote.Length }) }
    }
    $start = -1; $end = -1
    foreach ($range in @($ranges | Sort-Object Start)) {
        if ($range.Start -gt $end) {
            if ($end -ge 0) { $words += [regex]::Matches($Text.Substring($start, $end - $start), '\S+').Count }
            $start = $range.Start; $end = $range.End
        }
        elseif ($range.End -gt $end) { $end = $range.End }
    }
    if ($end -ge 0) { $words += [regex]::Matches($Text.Substring($start, $end - $start), '\S+').Count }
    $words
}

function Test-TopicSourceAddress {
    param([AllowNull()]$Metadata)
    Set-StrictMode -Version Latest
    if ($null -eq $Metadata) { return $false }
    foreach ($name in 'url', 'resolved_url') {
        $uri = $null
        if ($Metadata.PSObject.Properties[$name] -and [uri]::TryCreate("$($Metadata.$name)".Trim(), [System.UriKind]::Absolute, [ref]$uri) -and
            $uri.Scheme -in 'http', 'https' -and $uri.Host) { return $true }
    }
    return $false
}

function Get-TopicQuotedSourceFinding {
    # D-291 (t/3482): a published summary of a new topic quotes at most min(1,500 words, 20% of the source), with a link.
    param([Parameter(Mandatory)][string]$PackRoot, [Parameter(Mandatory)][AllowEmptyCollection()][System.Collections.Generic.List[pscustomobject]]$Findings,
          [double]$Share = 0.2, [int]$Cap = 1500)
    Set-StrictMode -Version Latest
    $summaries = Join-Path $PackRoot 'summaries'
    if (-not (Test-Path -LiteralPath $summaries -PathType Container)) { return }
    foreach ($file in @(Get-ChildItem -LiteralPath $summaries -Filter '*.json' -File | Sort-Object Name)) {
        $id = $file.BaseName
        $relative = "summaries/$($file.Name)"
        try { $quotes = @(Get-TopicQuoteText -Summary (Get-Content -Raw -LiteralPath $file.FullName | ConvertFrom-Json)) }
        catch {
            Add-TopicPackFinding $Findings 'summary_unreadable' $relative "The summary of '$id' could not be read, so its quotes could not be checked: $($_.Exception.Message)"
            continue
        }
        if ($quotes.Count -eq 0) { continue }
        $document = Join-Path $PackRoot 'sources' $id
        $metadata = $null
        try { $metadata = Get-Content -Raw -LiteralPath (Join-Path $document 'metadata.json') -ErrorAction Stop | ConvertFrom-Json }
        catch { Write-Verbose "Test-TopicPack: no readable record for '$id': $($_.Exception.Message)" }
        if (-not (Test-TopicSourceAddress -Metadata $metadata)) {
            Add-TopicPackFinding $Findings 'source_address_missing' $relative "The summary of '$id' quotes a source with no web address. Add its http(s) address as ""url"" in sources/$id/metadata.json, or leave the document out."
        }
        $snapshot = Join-Path $document 'snapshot.md'
        if (-not (Test-Path -LiteralPath $snapshot -PathType Leaf)) {
            Add-TopicPackFinding $Findings 'quote_limit_unverifiable' $relative "sources/$id/snapshot.md is missing, so the quoted words of '$id' cannot be counted against the limit. Restore it, or leave the document out."
            continue
        }
        $text = (Read-SnapshotForModel -Path $snapshot -CallerName 'Test-TopicPack') -replace "`r`n", "`n"   # the text the summarizer quoted from
        $limit = [Math]::Min($Cap, [int][Math]::Floor($Share * [regex]::Matches($text, '\S+').Count))
        $words = Measure-TopicCopiedWord -Text $text -Quotes $quotes
        if ($words -gt $limit) {
            Add-TopicPackFinding $Findings 'quote_limit_exceeded' $relative "The summary of '$id' quotes $words words; the limit for this document is $limit (20% of it, at most 1,500). Summarize it again, or remove quotes."
        }
    }
}

function Get-TopicPackCompletionFinding {
    [CmdletBinding()]
    [OutputType([pscustomobject[]])]
    param([Parameter(Mandatory)][string]$PackRoot)
    Set-StrictMode -Version Latest
    $findings = [System.Collections.Generic.List[pscustomobject]]::new()
    $relative = { param($Full) ([System.IO.Path]::GetRelativePath($PackRoot, $Full)) -replace '[\\]', '/' }

    # A licence is a pack-level statement, independent of whether the manifest is usable.
    $licence = @(Get-ChildItem -LiteralPath $PackRoot -File | Where-Object { $_.Name -match '^(?i)LICEN[SC]E(\.|$)' })
    if ($licence.Count -eq 0) {
        Add-TopicPackFinding $findings 'licence_missing' 'LICENSE.md' 'State the topic pack licence in a LICENSE or LICENSE.md file.'
    }

    # GitHub's hard limit applies to both repositories; do not read a large file to check it.
    foreach ($root in @($PackRoot, (Join-Path $PackRoot 'sources') | Select-Object -Unique)) {
        if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
        foreach ($file in @(Get-ChildItem -LiteralPath $root -Recurse -File -Force | Where-Object { $_.FullName -notmatch '[\\/]\.git([\\/]|$)' })) {
            if ($file.Length -gt 100MB) {
                Add-TopicPackFinding $findings 'file_too_large' (& $relative $file.FullName) 'File exceeds GitHub''s 100 MB limit; remove it or store it outside both topic repositories.'
            }
        }
    }

    # Public pack history must never include the private sources repository's documents.
    # Check whenever this is a git repository, even if sources/ was deleted from disk.
    $sourcesRoot = Join-Path $PackRoot 'sources'
    if (Test-Path -LiteralPath (Join-Path $PackRoot '.git')) {
        $tracked = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
        $unverifiable = $false
        $shallow = Invoke-TopicPackGit -PackRoot $PackRoot -Arguments @('rev-parse', '--is-shallow-repository')
        if ($shallow.ExitCode -ne 0 -or ([string]$shallow.Output).Trim() -eq 'true') { $unverifiable = $true }
        $runs = @(
            (Invoke-TopicPackGit -PackRoot $PackRoot -Arguments @('ls-files', '--', ':(icase)sources')),
            (Invoke-TopicPackGit -PackRoot $PackRoot -Arguments @('log', '--full-history', '--all', '--format=', '--name-only', '--', ':(icase)sources'))
        )
        foreach ($run in $runs) {
            if ($run.ExitCode -ne 0) {
                $unverifiable = $true
                continue
            }
            foreach ($line in @($run.Output)) {
                if ($line -and $line.Trim()) { [void]$tracked.Add($line.Trim()) }
            }
        }
        if ($unverifiable) {
            Add-TopicPackFinding $findings 'sources_history_unverifiable' 'sources/' 'The sources-history check could not be completed (git failed, refused or is shallow); do not push until full history can be verified.'
        }
        if ($tracked.Count -gt 0) {
            $shown = @($tracked | Sort-Object | Select-Object -First 10) -join ', '
            Add-TopicPackFinding $findings 'sources_in_pack_history' 'sources/' "The topic repository tracks source document(s) now or in its history ($shown). Removing them from the current files is not enough: the history keeps them private no longer."
        }
    }

    $manifestPath = Join-Path $PackRoot 'topic.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { return $findings.ToArray() }
    try { $manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json -AsHashtable -Depth 50 }
    catch { return $findings.ToArray() }  # the shared checker already reports malformed JSON
    $manifestCheck = Test-RSTopicManifest -Manifest $manifest
    if (-not $manifestCheck.Ok) { return $findings.ToArray() }

    # D-291 is about new topics; the AI topic's summaries stay as they are.
    if ([string]$manifest['topic']['id'] -cne 'ai-policy') { Get-TopicQuotedSourceFinding -PackRoot $PackRoot -Findings $findings }

    $taxonomyRelative = if ($manifest['topic'].Contains('taxonomyDir') -and $manifest['topic']['taxonomyDir']) { [string]$manifest['topic']['taxonomyDir'] } else { 'taxonomy' }
    $taxonomyRoot = Join-Path $PackRoot $taxonomyRelative
    foreach ($camp in @($manifest['camps'])) {
        $campKey = [string]$camp['key']
        $taxonomyFile = [string]$camp['taxonomyFile']
        $campPath = Join-Path $taxonomyRoot $taxonomyFile
        $campRelative = (Join-Path $taxonomyRelative $taxonomyFile) -replace '[\\]', '/'
        if (-not (Test-Path -LiteralPath $campPath -PathType Leaf)) {
            Add-TopicPackFinding $findings 'camp_taxonomy_missing' $campRelative "Camp '$campKey' names a taxonomy file that does not exist."
            continue
        }
        $prefix = [string]$camp['prefix']
        try {
            $doc = Get-Content -Raw -LiteralPath $campPath | ConvertFrom-Json
            $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
            foreach ($node in @($doc.nodes)) {
                $id = if ($node.PSObject.Properties['id']) { [string]$node.id } else { '' }
                $expected = '^' + [regex]::Escape($prefix) + '-(beliefs|desires|intentions)-\d{3}$'
                if (-not $id -or $id -cnotmatch $expected) {
                    Add-TopicPackFinding $findings 'node_id_invalid' $campRelative "Node id '$id' does not match $prefix-beliefs|desires|intentions-NNN."
                }
                elseif (-not $seen.Add($id)) {
                    Add-TopicPackFinding $findings 'node_id_duplicate' $campRelative "Node id '$id' occurs more than once."
                }
                if ($id -and $node.PSObject.Properties['category']) {
                    $category = [string]$node.category
                    if ($category -cnotin @('Beliefs', 'Desires', 'Intentions') -or $id -notmatch ('-' + $category.ToLowerInvariant() + '-')) {
                        Add-TopicPackFinding $findings 'node_category_mismatch' $campRelative "Node '$id' has category '$category', which does not match its id."
                    }
                }
            }
        }
        catch { }  # Test-RSTopicChange already supplies the loader-shape finding
        $persona = [string]$camp['persona']
        if ($persona) {
            $personaPath = Join-Path $PackRoot $persona
            if (-not (Test-Path -LiteralPath $personaPath -PathType Leaf)) {
                Add-TopicPackFinding $findings 'persona_missing' ($persona -replace '[\\]', '/') "Camp '$campKey' names a persona file that does not exist."
            }
        }
    }
    $situationPath = Join-Path $taxonomyRoot 'situations.json'
    if (Test-Path -LiteralPath $situationPath -PathType Leaf) {
        try {
            $situations = Get-Content -Raw -LiteralPath $situationPath | ConvertFrom-Json
            foreach ($node in @($situations.nodes)) {
                $id = if ($node.PSObject.Properties['id']) { [string]$node.id } else { '' }
                if ($id -cnotmatch '^sit-\d{3}$') {
                    Add-TopicPackFinding $findings 'situation_id_invalid' ((Join-Path $taxonomyRelative 'situations.json') -replace '[\\]', '/') "Situation id '$id' does not match sit-NNN."
                }
            }
        }
        catch { }
    }

    # Sources require both derived indexes to be present and current. Repair is explicit:
    # Build-NodeSourceIndex and Export-SourcesIndex, never a hidden write during this check.
    $status = $null
    try { $status = Get-RSTopicStatus -Path $PackRoot -CheckIndex }
    catch {
        Add-TopicPackFinding $findings 'status_unreadable' 'topic.json' "The sourced share could not be read: $($_.Exception.Message)"
    }
    if ($status -and $status.Measures.Documents -gt 0) {
        $sourceIndexPath = Join-Path $taxonomyRoot 'source_index.json'
        $sourceIndexRelative = (Join-Path $taxonomyRelative 'source_index.json') -replace '[\\]', '/'
        if (-not (Test-Path -LiteralPath $sourceIndexPath -PathType Leaf)) {
            Add-TopicPackFinding $findings 'source_index_missing' $sourceIndexRelative 'Sources exist but source_index.json is missing; run Build-NodeSourceIndex.'
        }
        elseif ($status.Measures.IndexCurrent -ne $true) {
            Add-TopicPackFinding $findings 'source_index_stale' $sourceIndexRelative 'source_index.json is not current with the summaries; run Build-NodeSourceIndex.'
        }
        else {
            $sourceIndex = Get-Content -Raw -LiteralPath $sourceIndexPath | ConvertFrom-Json
            $hasCitation = $sourceIndex.PSObject.Properties['totals'] -and $sourceIndex.totals.PSObject.Properties['byLinkSource'] -and $sourceIndex.totals.byLinkSource.PSObject.Properties['citation']
            # The built-in AI topic's index carries no citation total on purpose (Build-NodeSourceIndex).
            if (-not $hasCitation -and [string]$manifest['topic']['id'] -ne 'ai-policy') {
                Add-TopicPackFinding $findings 'source_index_citation_total' $sourceIndexRelative 'source_index.json predates citation links; run Build-NodeSourceIndex so cited and evidenced nodes can be told apart.'
            }
        }

        $sourcesIndexPath = Join-Path $taxonomyRoot 'sources-index.json'
        $sourcesIndexRelative = (Join-Path $taxonomyRelative 'sources-index.json') -replace '[\\]', '/'
        if (-not (Test-Path -LiteralPath $sourcesIndexPath -PathType Leaf)) {
            Add-TopicPackFinding $findings 'sources_index_missing' $sourcesIndexRelative 'Sources exist but sources-index.json is missing; run Export-SourcesIndex.'
        }
        else {
            $headRun = Invoke-TopicPackGit -PackRoot $sourcesRoot -Arguments @('rev-parse', 'HEAD')
            $head = @($headRun.Output | Where-Object { $_ -and $_.Trim() } | Select-Object -First 1)
            if ($headRun.ExitCode -ne 0 -or $head.Count -eq 0) {
                Add-TopicPackFinding $findings 'sources_index_unverifiable' $sourcesIndexRelative 'The sources repository HEAD cannot be read, so sources-index.json cannot be shown current.'
            }
            else {
                $sourcesIndex = Get-Content -Raw -LiteralPath $sourcesIndexPath | ConvertFrom-Json
                if (-not $sourcesIndex.PSObject.Properties['source_commit'] -or [string]$sourcesIndex.source_commit -cne ([string]$head[0]).Trim()) {
                    Add-TopicPackFinding $findings 'sources_index_stale' $sourcesIndexRelative 'sources-index.json does not match the sources repository HEAD; run Export-SourcesIndex.'
                }
            }
        }
    }
    return $findings.ToArray()
}
