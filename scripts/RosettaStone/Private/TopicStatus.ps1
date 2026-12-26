# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

function Resolve-TopicPackRoot {
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyString()][string]$Path, [psobject]$TopicContext)
    Set-StrictMode -Version Latest
    if ($Path) {
        # t/3468: relative paths and '~' are PowerShell's, not the process's working directory.
        $full = [System.IO.Path]::GetFullPath($PSCmdlet.GetUnresolvedProviderPathFromPSPath($Path))
        if (-not [System.IO.Directory]::Exists($full)) {
            Stop-RSTopic -Code 'InvalidInput' -Goal 'Read a topic folder' -Problem "The folder '$full' does not exist." -Location 'Resolve-TopicPackRoot' -NextSteps @('Check the path', 'Give the topic folder that holds topic.json or setup/flow.json')
        }
        return $full
    }
    $ctx = Resolve-RSTopicContext -TopicContext $TopicContext
    return [string]$ctx.PackRoot
}

function Read-TopicJsonFile {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path, [switch]$AsHashtable)
    Set-StrictMode -Version Latest
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw (New-RSActionableError -Goal 'Read a topic data file' -Problem "JSON file not found: $Path" -Location 'Read-TopicJsonFile' `
            -NextSteps @('Check the file path', 'Restore the file from the topic pack history'))
    }
    try {
        if ($AsHashtable) { return Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 100 }
        return Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json -Depth 100
    }
    catch {
        throw (New-RSActionableError -Goal 'Read a topic data file' -Problem "Could not parse JSON at $Path" -Location 'Read-TopicJsonFile' `
            -NextSteps @('Repair the JSON and try again'))
    }
}

function Get-TopicCampNodes {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context)
    Set-StrictMode -Version Latest
    foreach ($camp in @($Context.Manifest['camps'])) {
        $path = Join-Path $Context.TaxonomyDir ([string]$camp['taxonomyFile'])
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        $doc = Read-TopicJsonFile -Path $path
        foreach ($node in @($doc.nodes)) {
            if ($node.PSObject.Properties['superseded_by'] -and $node.superseded_by) { continue }
            $label = [string]$node.label
            $description = [string]$node.description
            [pscustomobject]@{
                Id = [string]$node.id; Camp = [string]$camp['key']; Label = $label
                Description = $description; Category = [string]$node.category; Text = "$label $description"
            }
        }
    }
}

function Get-TopicSourceIndex {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context)
    Set-StrictMode -Version Latest
    $path = Join-Path $Context.TaxonomyDir 'source_index.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $null }
    return Read-TopicJsonFile -Path $path
}

function Get-TopicSummariesInputHash {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][string]$SummariesDir)
    Set-StrictMode -Version Latest
    # RosettaStone cannot call AITriad's private helper. Keep the same logical-content
    # algorithm: ordinal file names, UTF-8 without a BOM, and CRLF/CR normalized to LF.
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $hex = { param([byte[]]$Bytes) -join ($sha.ComputeHash($Bytes) | ForEach-Object { $_.ToString('x2') }) }
        [System.IO.FileInfo[]]$files = @()
        if (Test-Path -LiteralPath $SummariesDir -PathType Container) {
            $files = @(Get-ChildItem -LiteralPath $SummariesDir -Filter '*.json' -File)
        }
        [System.Array]::Sort($files, [System.Comparison[System.IO.FileInfo]] {
            param($A, $B) [string]::CompareOrdinal($A.Name, $B.Name)
        })
        $prints = [System.Collections.Generic.List[string]]::new()
        foreach ($file in $files) {
            $reader = [System.IO.StreamReader]::new($file.FullName, [System.Text.Encoding]::UTF8, $true)
            try { $text = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $canonical = $text -replace "`r`n", "`n" -replace "`r", "`n"
            $prints.Add("$($file.Name)`t$(& $hex ([System.Text.Encoding]::UTF8.GetBytes($canonical)))")
        }
        return & $hex ([System.Text.Encoding]::UTF8.GetBytes(($prints -join "`n")))
    }
    finally { $sha.Dispose() }
}

function Get-TopicEvidenceSummary {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context, [switch]$CheckIndex)
    Set-StrictMode -Version Latest
    $nodes = @(Get-TopicCampNodes -Context $Context)
    $index = Get-TopicSourceIndex -Context $Context
    $indexIds = if ($null -ne $index -and $index.PSObject.Properties['index'] -and $null -ne $index.index) { @($index.index.PSObject.Properties | ForEach-Object { $_.Name }) } else { @() }
    $evidenced = [System.Collections.Generic.HashSet[string]]::new()
    $cited = [System.Collections.Generic.HashSet[string]]::new()
    $liveIds = [System.Collections.Generic.HashSet[string]]::new()
    foreach ($node in $nodes) { [void]$liveIds.Add($node.Id) }
    foreach ($id in $indexIds) {
        if (-not $liveIds.Contains($id)) { continue }
        $links = @($index.index.PSObject.Properties[$id].Value)
        if (@($links | Where-Object { $null -ne $_ -and $_.PSObject.Properties['link_source'] -and $_.link_source -in @('key_point', 'factual_claim') }).Count -gt 0) {
            [void]$evidenced.Add($id)
        }
        elseif (@($links | Where-Object { $null -ne $_ -and $_.PSObject.Properties['link_source'] -and $_.link_source -eq 'citation' }).Count -gt 0) {
            [void]$cited.Add($id)
        }
    }
    $current = $null
    if ($CheckIndex) {
        $current = $false
        if ($null -ne $index -and $index.PSObject.Properties['inputHash']) {
            $current = ([string]$index.inputHash -eq (Get-TopicSummariesInputHash -SummariesDir (Join-Path $Context.DataRoot 'summaries')))
        }
    }
    $documents = if (Test-Path -LiteralPath $Context.SourcesRoot -PathType Container) {
        @(Get-ChildItem -LiteralPath $Context.SourcesRoot -Directory -Force | Where-Object { $_.Name -notmatch '^[._]' }).Count
    }
    else { 0 }
    [pscustomobject]@{
        Evidenced = $evidenced.Count
        CitedNotEvidenced = $cited.Count
        NoSource = @($nodes | Where-Object { $indexIds -contains $_.Id -and -not $evidenced.Contains($_.Id) -and -not $cited.Contains($_.Id) }).Count
        NodesNotIndexed = @($nodes | Where-Object { $indexIds -notcontains $_.Id }).Count
        IndexCurrent = $current
        Documents = $documents
        Index = $index
        Nodes = $nodes
    }
}

function Get-TopicThresholds {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context)
    Set-StrictMode -Version Latest
    $defaults = @{ minDocumentsPerCamp = 10; thinCellDocuments = 1; imbalanceRatio = 2; assignmentThreshold = 0.25 }
    $sharedPath = [System.IO.Path]::Combine($script:SchemaSearchRoot, '..', 'lib', 'topic', 'setup-thresholds.defaults.json')
    $paths = @($sharedPath, (Join-Path $Context.PackRoot 'setup' 'thresholds.json'))
    foreach ($path in $paths) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        $overrides = Read-TopicJsonFile -Path $path
        foreach ($p in $overrides.PSObject.Properties) {
            if ($p.Name -eq 'schemaVersion') { continue }
            if ($defaults.ContainsKey($p.Name)) { $defaults[$p.Name] = [double]$p.Value }
            else { Write-Warning "Threshold file '$path' names '$($p.Name)', which is not a threshold; it is ignored" }
        }
    }
    $defaults
}

function Get-TopicDisplayName {
    # The name the screens show for a camp or sub-topic; its key or id only when it has no name (t/3472).
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()]$Entries, [Parameter(Mandatory)][string]$Field, [Parameter(Mandatory)][string]$Value)
    Set-StrictMode -Version Latest
    foreach ($entry in @($Entries)) {
        if ($entry -is [System.Collections.IDictionary] -and [string]$entry[$Field] -ceq $Value) {
            foreach ($nameField in 'label', 'name') {
                if (-not [string]::IsNullOrWhiteSpace([string]$entry[$nameField])) { return [string]$entry[$nameField] }
            }
        }
    }
    return $Value
}

function Get-TopicCountWords {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][int]$Count, [Parameter(Mandatory)][string]$Noun)
    Set-StrictMode -Version Latest
    if ($Count -eq 1) { return "1 $Noun" }
    $number = if ($Count -eq 0) { 'no' } else { [string]$Count }
    return "$number ${Noun}s"
}

function Get-TopicNextAction {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context, [Parameter(Mandatory)]$Summary, [Parameter(Mandatory)]$Thresholds)
    Set-StrictMode -Version Latest
    $flow = $Context.Flow
    if ($null -ne $flow) {
        $commands = @{ 1 = 'Set-TopicIssue'; 2 = 'Set-TopicSubtopic'; 3 = 'Set-TopicCamp'; 4 = 'New-TopicSeed'; 5 = 'Set-CampPersona'; 6 = 'Invoke-BatchSummary'; 7 = 'Test-TopicPack'; 8 = 'Find-DebateTopic'; 9 = 'Test-TopicPack' }
        # The reason is read by a person on Topic Home: the screens' words, no command names (t/3472).
        $steps = @{ 1 = 'Frame the topic'; 2 = 'Sub-topics'; 3 = 'Perspectives'; 4 = 'Starting points'; 5 = 'Voices' }
        $later = @{ 6 = 'Add documents to the topic.'; 7 = 'Review the perspectives.'; 8 = 'Debate to improve the starting points.'; 9 = 'Check the topic before you share it.' }
        $stages = $flow['stages']
        foreach ($n in 1..9) {
            $id = [string]$n
            $entry = if ($stages.Contains($id)) { $stages[$id] } else { $null }
            if (-not $entry -or $entry['state'] -ne 'approved') {
                return [pscustomobject]@{ command = $commands[$n]; stage = $n; reason = $(if ($n -le 5) { "Finish step ${n}, $($steps[$n]): it is not approved yet." } else { $later[$n] }) }
            }
        }
    }
    if ($Summary.AwaitingReview -gt 0) {
        return [pscustomobject]@{ command = 'Approve-TaxonomyProposal'; stage = 6; reason = "Review the $(Get-TopicCountWords -Count $Summary.AwaitingReview -Noun 'item') waiting for a decision." }
    }
    $thinCamp = @($Summary.DocumentsByCamp.GetEnumerator() | Where-Object { $_.Value -lt $Thresholds.minDocumentsPerCamp } | Select-Object -First 1)
    if ($thinCamp.Count -gt 0) {
        return [pscustomobject]@{ command = 'Get-IngestionPriority'; stage = 6; reason = "Find more documents for $(Get-TopicDisplayName -Entries $Context.Manifest['camps'] -Field 'key' -Value $thinCamp[0].Key): it has $(Get-TopicCountWords -Count $thinCamp[0].Value -Noun 'document'), below the starting target of $($Thresholds.minDocumentsPerCamp)." }
    }
    $thin = @($Summary.ThinCells | Sort-Object Documents, Camp, Subtopic | Select-Object -First 1)
    if ($thin.Count -gt 0) {
        $cell = $thin[0]
        # The cells' sub-topic ids are setup/subtopics.json's; topic.json may list them too.
        $subtopics = @($Context.Manifest['topic']['subtopics'])
        $subtopicsPath = Join-Path $Context.PackRoot 'setup' 'subtopics.json'
        if (Test-Path -LiteralPath $subtopicsPath -PathType Leaf) { $subtopics = @((Read-TopicJsonFile -Path $subtopicsPath -AsHashtable)['subtopics']) + $subtopics }
        return [pscustomobject]@{ command = 'Get-IngestionPriority'; stage = 6; reason = "Find documents for $(Get-TopicDisplayName -Entries $Context.Manifest['camps'] -Field 'key' -Value $cell.Camp) on $(Get-TopicDisplayName -Entries $subtopics -Field 'id' -Value $cell.Subtopic): it has $(if ($cell.Documents -eq 0) { '' } else { 'only ' })$(Get-TopicCountWords -Count $cell.Documents -Noun 'document')." }
    }
    if ($null -ne $Summary.Imbalance) {
        $b = $Summary.Imbalance
        return [pscustomobject]@{ command = 'Get-IngestionPriority'; stage = 6; reason = "Add $($b.Category.ToLowerInvariant()) for $(Get-TopicDisplayName -Entries $Context.Manifest['camps'] -Field 'key' -Value $b.SmallestCamp): it has $($b.Minimum), far fewer than the $($b.Maximum) of the perspective with the most." }
    }
    if ($Summary.ReadyToDebate) {
        return [pscustomobject]@{ command = 'Invoke-AITDebate'; stage = 8; reason = 'The topic is ready to debate.' }
    }
    return [pscustomobject]@{ command = 'Import-AITriadDocument'; stage = 6; reason = 'The last debates added little. Add more documents, or stop.' }
}

function Get-TopicWords {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Text)
    Set-StrictMode -Version Latest
    $stop = @('a', 'an', 'and', 'are', 'as', 'at', 'be', 'between', 'by', 'for', 'from', 'in', 'into', 'is', 'it', 'its', 'no', 'not', 'of', 'on', 'or', 'that', 'the', 'their', 'these', 'this', 'those', 'to', 'with', 'within')
    @([regex]::Matches([string]$Text.ToLowerInvariant(), '[a-z0-9]+') | ForEach-Object { $_.Value } |
        Where-Object { $stop -notcontains $_ } | Select-Object -Unique)
}

function Get-TopicLexicalScore {
    [CmdletBinding()]
    [OutputType([double])]
    param([AllowEmptyString()][string]$A, [AllowEmptyString()][string]$B)
    Set-StrictMode -Version Latest
    $left = @(Get-TopicWords -Text $A)
    $right = @(Get-TopicWords -Text $B)
    $union = @($left + $right | Select-Object -Unique)
    if ($union.Count -eq 0) { return 0.0 }
    return @($left | Where-Object { $right -contains $_ }).Count / $union.Count
}

function Get-TopicCosineSimilarity {
    [CmdletBinding()]
    [OutputType([double])]
    param([Parameter(Mandatory)]$A, [Parameter(Mandatory)]$B)
    Set-StrictMode -Version Latest
    $aVector = @($A); $bVector = @($B)
    if ($aVector.Count -eq 0 -or $aVector.Count -ne $bVector.Count) { return 0.0 }
    $dot = 0.0; $aNorm = 0.0; $bNorm = 0.0
    for ($i = 0; $i -lt $aVector.Count; $i++) {
        $x = [double]$aVector[$i]; $y = [double]$bVector[$i]
        $dot += $x * $y; $aNorm += $x * $x; $bNorm += $y * $y
    }
    if ($aNorm -le 0 -or $bNorm -le 0) { return 0.0 }
    return $dot / ([Math]::Sqrt($aNorm) * [Math]::Sqrt($bNorm))
}

function Get-TopicSubtopicVector {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Subtopic, [Parameter(Mandatory)]$Nodes, $Embeddings)
    Set-StrictMode -Version Latest
    if ($null -eq $Embeddings) { return $null }
    $text = "$($Subtopic.label) $($Subtopic.description)"
    $matched = @($Nodes | Where-Object {
        $_.PSObject.Properties['Id'] -and $Embeddings.PSObject.Properties[$_.Id] -and
        (Get-TopicLexicalScore -A $_.Text -B $text) -gt 0
    })
    if ($matched.Count -eq 0) { return $null }
    $vectors = @($matched | ForEach-Object { , @($Embeddings.PSObject.Properties[$_.Id].Value.vector) })
    $length = @($vectors[0]).Count
    if ($length -eq 0) { return $null }
    $mean = [double[]]::new($length)
    foreach ($vector in $vectors) {
        if (@($vector).Count -ne $length) { continue }
        for ($i = 0; $i -lt $length; $i++) { $mean[$i] += [double]$vector[$i] }
    }
    for ($i = 0; $i -lt $length; $i++) { $mean[$i] /= $matched.Count }
    return $mean
}

function Get-TopicCoverageCells {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context, [Parameter(Mandatory)]$Summary, [Parameter(Mandatory)]$Thresholds)
    Set-StrictMode -Version Latest
    $path = Join-Path $Context.PackRoot 'setup' 'subtopics.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @() }
    $file = Read-TopicJsonFile -Path $path
    $subtopics = @($file.subtopics)
    if ($subtopics.Count -eq 0) { return @() }
    $embeddingsPath = Join-Path $Context.TaxonomyDir 'embeddings.json'
    $embeddings = if (Test-Path -LiteralPath $embeddingsPath -PathType Leaf) { (Read-TopicJsonFile -Path $embeddingsPath).nodes } else { $null }
    $subtopicVectors = @{}
    foreach ($subtopic in $subtopics) {
        $subtopicVectors[[string]$subtopic.id] = Get-TopicSubtopicVector -Subtopic $subtopic -Nodes $Summary.Nodes -Embeddings $embeddings
    }
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($camp in @($Context.Manifest['camps'])) {
        $campKey = [string]$camp['key']
        $assignments = @{}
        $unassigned = [System.Collections.Generic.List[object]]::new()
        foreach ($subtopic in $subtopics) { $assignments[[string]$subtopic.id] = [System.Collections.Generic.List[object]]::new() }
        foreach ($node in @($Summary.Nodes | Where-Object { $_.Camp -eq $campKey })) {
            $bestSubtopic = $null; $bestScore = -1.0
            foreach ($subtopic in $subtopics) {
                $id = [string]$subtopic.id
                $score = 0.0
                $nodeVector = if ($embeddings -and $embeddings.PSObject.Properties[$node.Id]) { $embeddings.PSObject.Properties[$node.Id].Value.vector } else { $null }
                if ($nodeVector -and $subtopicVectors[$id]) {
                    $score = Get-TopicCosineSimilarity -A $nodeVector -B $subtopicVectors[$id]
                }
                else {
                    $score = Get-TopicLexicalScore -A $node.Text -B "$($subtopic.label) $($subtopic.description)"
                }
                if ($score -gt $bestScore) { $bestScore = $score; $bestSubtopic = $id }
            }
            if ($null -ne $bestSubtopic -and $bestScore -ge $Thresholds.assignmentThreshold) {
                $assignments[$bestSubtopic].Add($node)
            }
            else { $unassigned.Add($node) }
        }
        foreach ($subtopic in @($subtopics) + @([pscustomobject]@{ id = 'unassigned' })) {
            $id = [string]$subtopic.id
            $nodes = @()
            if ($id -eq 'unassigned') { $nodes = $unassigned.ToArray() } else { $nodes = $assignments[$id].ToArray() }
            $documents = [System.Collections.Generic.HashSet[string]]::new()
            $sourced = [System.Collections.Generic.HashSet[string]]::new()
            foreach ($node in $nodes) {
                if ($null -ne $Summary.Index -and $Summary.Index.PSObject.Properties['index'] -and $Summary.Index.index.PSObject.Properties[$node.Id]) {
                    foreach ($link in @($Summary.Index.index.PSObject.Properties[$node.Id].Value)) {
                        if ($null -ne $link -and $link.PSObject.Properties['source_id']) { [void]$documents.Add([string]$link.source_id) }
                        if ($null -ne $link -and $link.PSObject.Properties['link_source'] -and $link.link_source -in @('key_point', 'factual_claim')) { [void]$sourced.Add($node.Id) }
                    }
                }
            }
            $rows.Add([pscustomobject]@{ Camp = $campKey; Subtopic = $id; Documents = $documents.Count; Nodes = $nodes.Count; SourcedNodes = $sourced.Count })
        }
    }
    return $rows
}

function Get-TopicCorpusInfo {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context)
    Set-StrictMode -Version Latest
    $documentsByCamp = [ordered]@{}
    foreach ($camp in @($Context.Manifest['camps'])) { $documentsByCamp[[string]$camp['key']] = [System.Collections.Generic.HashSet[string]]::new() }
    $conceptDocuments = @{}
    $dir = Join-Path $Context.DataRoot 'summaries'
    if (Test-Path -LiteralPath $dir -PathType Container) {
        foreach ($file in @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File | Sort-Object Name)) {
            try { $summary = Read-TopicJsonFile -Path $file.FullName }
            catch { Write-Warning "Topic status skipped an unreadable summary '$($file.Name)': $($_.Exception.Message)"; continue }
            $docId = if ($summary.PSObject.Properties['doc_id'] -and $summary.doc_id) { [string]$summary.doc_id } else { $file.BaseName }
            if ($summary.PSObject.Properties['pov_summaries']) {
                foreach ($campKey in @($documentsByCamp.Keys)) {
                    $campProperty = $summary.pov_summaries.PSObject.Properties[$campKey]
                    if ($null -ne $campProperty -and $null -ne $campProperty.Value) { [void]$documentsByCamp[$campKey].Add($docId) }
                }
            }
            $seen = [System.Collections.Generic.HashSet[string]]::new()
            $unmapped = if ($summary.PSObject.Properties['unmapped_concepts']) { @($summary.unmapped_concepts) } else { @() }
            foreach ($uc in $unmapped) {
                if ($null -eq $uc -or -not $uc.PSObject.Properties['concept']) { continue }
                $key = ([string]$uc.concept).ToLowerInvariant().Trim()
                if (-not $key -or -not $seen.Add($key)) { continue }
                if (-not $conceptDocuments.ContainsKey($key)) { $conceptDocuments[$key] = [System.Collections.Generic.HashSet[string]]::new() }
                [void]$conceptDocuments[$key].Add($docId)
            }
        }
    }
    $counts = [ordered]@{}
    foreach ($campKey in $documentsByCamp.Keys) { $counts[$campKey] = $documentsByCamp[$campKey].Count }
    [pscustomobject]@{
        DocumentsByCamp = $counts
        StrongCandidates = @($conceptDocuments.GetEnumerator() | Where-Object { $_.Value.Count -ge 3 }).Count
    }
}

function Get-TopicPendingProposalCount {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context)
    Set-StrictMode -Version Latest
    $count = 0
    $dir = Join-Path $Context.TaxonomyDir 'proposals'
    if (Test-Path -LiteralPath $dir -PathType Container) {
        foreach ($file in @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File)) {
            $proposal = Read-TopicJsonFile -Path $file.FullName
            $items = if ($proposal.PSObject.Properties['items']) { @($proposal.items) } elseif ($proposal.PSObject.Properties['proposals']) { @($proposal.proposals) } else { @($proposal) }
            foreach ($item in $items) {
                $decision = if ($item.PSObject.Properties['decision']) { $item.decision } elseif ($item.PSObject.Properties['status']) { $item.status } else { $null }
                $text = if ($decision -and $decision.PSObject.Properties['status']) { [string]$decision.status } else { [string]$decision }
                if (-not $text -or $text -in @('pending', 'undecided', 'proposed', 'review')) { $count++ }
            }
        }
    }
    $queuePath = Join-Path $Context.DataRoot 'harvest-queue.json'
    if (Test-Path -LiteralPath $queuePath -PathType Leaf) {
        $queue = Read-TopicJsonFile -Path $queuePath
        if ($queue.PSObject.Properties['items']) {
            $count += @($queue.items | Where-Object {
                -not $_.PSObject.Properties['status'] -or [string]$_.status -in @('', 'pending', 'queued', 'review')
            }).Count
        }
    }
    return $count
}

function Get-TopicDebateInfo {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Context)
    Set-StrictMode -Version Latest
    $accepted = [System.Collections.Generic.List[object]]::new()
    $dir = Join-Path $Context.DataRoot 'harvests'
    if (Test-Path -LiteralPath $dir -PathType Container) {
        foreach ($file in @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File)) {
            $harvest = Read-TopicJsonFile -Path $file.FullName
            $at = if ($harvest.PSObject.Properties['harvested_at']) { [string]$harvest.harvested_at } else { $file.Name }
            $count = @($harvest.items | Where-Object { $_.PSObject.Properties['status'] -and [string]$_.status -in @('applied', 'accepted') }).Count
            $accepted.Add([pscustomobject]@{ At = $at; Count = $count })
        }
    }
    $ordered = @($accepted | Sort-Object At)
    $fallen = $false
    if ($ordered.Count -ge 6) {
        $first = ($ordered[0..2] | Measure-Object -Property Count -Average).Average
        $last = ($ordered[($ordered.Count - 3)..($ordered.Count - 1)] | Measure-Object -Property Count -Average).Average
        $fallen = ($first -gt 0 -and $last -lt ($first / 4.0))
    }
    [pscustomobject]@{ Count = $ordered.Count; YieldFallen = $fallen }
}

function New-TopicStatusContext {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Path, [psobject]$TopicContext, [switch]$CheckIndex)
    Set-StrictMode -Version Latest
    $packRoot = Resolve-TopicPackRoot -Path $Path -TopicContext $TopicContext
    $flow = $null
    $flowFileExists = Test-Path -LiteralPath (Join-Path $packRoot 'setup' 'flow.json') -PathType Leaf
    if ($flowFileExists) {
        try { $flow = Get-RSTopicFlow -Path $packRoot }
        catch { Write-Warning "Topic setup progress could not be read; the ordinary topic remains available: $($_.Exception.Message)" }
    }
    $ctx = if ($TopicContext) { $TopicContext } else { $null }
    if (-not $ctx) {
        $manifestPath = Join-Path $packRoot 'topic.json'
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            $manifest = Read-TopicJsonFile -Path $manifestPath -AsHashtable
            $ctx = New-RSTopicContext -Manifest $manifest -DataRoot $packRoot -SourcesRoot (Join-Path $packRoot 'sources') -PackRoot $packRoot
        }
        elseif ($flowFileExists) {
            $pending = if ($null -ne $flow -and $flow.Contains('pending') -and $null -ne $flow['pending']) { $flow['pending'] } else { @{} }
            $manifest = [ordered]@{
                packFormat = 1
                topic = [ordered]@{
                    id = if ($pending.Contains('topicId')) { [string]$pending['topicId'] } else { '' }
                    name = if ($pending.Contains('name')) { [string]$pending['name'] } else { '' }
                    issue = if ($pending.Contains('issue')) { [string]$pending['issue'] } else { '' }
                    taxonomyDir = 'taxonomy'
                    subtopics = @()
                }
                camps = @()
            }
            # Before stage 3 there is no valid topic manifest yet. This read-only pending view must
            # not substitute the built-in AI camps or issue (Tech Lead review on #8708).
            $ctx = [pscustomobject]@{
                Manifest = $manifest; DataRoot = $packRoot; SourcesRoot = (Join-Path $packRoot 'sources')
                PackRoot = $packRoot; TaxonomyDir = (Join-Path $packRoot 'taxonomy')
            }
        }
        else {
            $manifest = Get-RSBuiltInManifestForCompat
            $ctx = New-RSTopicContext -Manifest $manifest -DataRoot $packRoot -SourcesRoot (Join-Path $packRoot 'sources') -PackRoot $packRoot
        }
    }
    if ($ctx.PSObject.Properties['Flow']) { $ctx.Flow = $flow } else { Add-Member -InputObject $ctx -NotePropertyName Flow -NotePropertyValue $flow }
    $ctx | Add-Member -NotePropertyName SetupFlowFilePresent -NotePropertyValue $flowFileExists -Force
    $summary = Get-TopicEvidenceSummary -Context $ctx -CheckIndex:$CheckIndex
    $thresholds = Get-TopicThresholds -Context $ctx
    $corpus = Get-TopicCorpusInfo -Context $ctx
    $cells = @(Get-TopicCoverageCells -Context $ctx -Summary $summary -Thresholds $thresholds)
    $thinCells = @($cells | Where-Object { $_.Subtopic -ne 'unassigned' -and $_.Documents -le $thresholds.thinCellDocuments })
    $awaiting = $corpus.StrongCandidates + (Get-TopicPendingProposalCount -Context $ctx)
    $imbalance = $null
    foreach ($category in @('Beliefs', 'Desires', 'Intentions')) {
        $counts = [ordered]@{}
        foreach ($camp in @($ctx.Manifest['camps'])) {
            $campKey = [string]$camp['key']
            $counts[$campKey] = @($summary.Nodes | Where-Object { $_.Camp -eq $campKey -and $_.Category -eq $category }).Count
        }
        $positive = @($counts.Values | Where-Object { $_ -gt 0 })
        if ($positive.Count -gt 0) {
            $min = ($positive | Measure-Object -Minimum).Minimum
            $max = ($positive | Measure-Object -Maximum).Maximum
            if ($min -gt 0 -and ($max / $min) -gt $thresholds.imbalanceRatio) {
                $smallest = @($counts.GetEnumerator() | Where-Object { $_.Value -eq $min } | Select-Object -First 1)[0].Key
                $imbalance = [pscustomobject]@{ Category = $category; SmallestCamp = $smallest; Minimum = $min; Maximum = $max }
                break
            }
        }
    }
    $debates = Get-TopicDebateInfo -Context $ctx
    $summary | Add-Member -NotePropertyName DocumentsByCamp -NotePropertyValue $corpus.DocumentsByCamp
    $summary | Add-Member -NotePropertyName ThinCells -NotePropertyValue $thinCells
    $summary | Add-Member -NotePropertyName AwaitingReview -NotePropertyValue $awaiting
    $summary | Add-Member -NotePropertyName Imbalance -NotePropertyValue $imbalance
    $setupReady = $null -eq $flow
    if ($null -ne $flow) {
        $setupReady = @(1..9 | Where-Object {
            $id = [string]$_
            -not $flow['stages'].Contains($id) -or $flow['stages'][$id]['state'] -ne 'approved'
        }).Count -eq 0
    }
    $campsReady = @($corpus.DocumentsByCamp.Values | Where-Object { $_ -lt $thresholds.minDocumentsPerCamp }).Count -eq 0
    $ready = ($setupReady -and $campsReady -and $thinCells.Count -eq 0 -and -not $imbalance -and $awaiting -eq 0 -and -not $debates.YieldFallen)
    $summary | Add-Member -NotePropertyName ReadyToDebate -NotePropertyValue $ready
    $nextAction = Get-TopicNextAction -Context $ctx -Summary $summary -Thresholds $thresholds
    return [pscustomobject]@{ Context = $ctx; Summary = $summary; NextAction = $nextAction; Cells = $cells; Debates = $debates }
}
