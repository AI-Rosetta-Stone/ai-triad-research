# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# Helpers for Invoke-UnmappedConceptCuration (t/3908). These functions read data only.
# Model calls and taxonomy/summary writes are added in the separately reviewed t/3909/t/3910 slices.

function Get-CurationValue {
    [CmdletBinding()]
    param($InputObject, [Parameter(Mandatory)][string]$Name, [AllowNull()]$Default)
    Set-StrictMode -Version Latest
    if ($null -eq $InputObject) { return $Default }
    if ($InputObject -is [System.Collections.IDictionary]) {
        if ($InputObject.Contains($Name)) { return $InputObject[$Name] }
        return $Default
    }
    $Property = $InputObject.PSObject.Properties[$Name]
    if ($null -ne $Property) { return $Property.Value }
    return $Default
}

function Get-CurationHash {
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][string]$Text)
    $Bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
    return -join ([System.Security.Cryptography.SHA256]::HashData($Bytes) | ForEach-Object { $_.ToString('x2') })
}

function Get-CurationSettings {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param()
    Set-StrictMode -Version Latest
    $Path = Join-Path (Join-Path $script:ModuleRoot 'Data') 'unmapped-concept-curation.json'
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read the unmapped-concept curation rules' `
            -Problem "The settings file is missing: $Path" -Location 'Get-CurationSettings' `
            -NextSteps @('Restore scripts/AITriad/Data/unmapped-concept-curation.json from the approved t/3903 settings.'))
    }
    try {
        $Bytes = [System.IO.File]::ReadAllBytes($Path)
        $Settings = ConvertFrom-JsonPreserveShape -Json ([System.Text.Encoding]::UTF8.GetString($Bytes))
    }
    catch {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read the unmapped-concept curation rules' `
            -Problem "The settings file could not be parsed: $($_.Exception.Message)" -Location $Path `
            -NextSteps @('Fix the JSON against the approved t/3903 settings; do not replace the rules with local defaults.'))
    }
    foreach ($Name in @('schema_version', 'duplicate_search_count', 'candidate_weekly_limit', 'addition_weekly_limit', 'weekly_cost_limit_usd')) {
        if ($null -eq (Get-CurationValue -InputObject $Settings -Name $Name)) {
            throw (New-ActionableError -AsErrorRecord -Goal 'Validate the unmapped-concept curation rules' `
                -Problem "The settings file has no '$Name'." -Location $Path -NextSteps @('Add the approved value from t/3903.'))
        }
    }
    try {
        $Invalid = [int]$Settings.schema_version -ne 1 -or [int]$Settings.duplicate_search_count -ne 20 -or
            [int]$Settings.candidate_weekly_limit -ne 75 -or [int]$Settings.addition_weekly_limit -ne 10 -or
            [double]$Settings.weekly_cost_limit_usd -ne 5.0
    }
    catch {
        throw (New-ActionableError -AsErrorRecord -Goal 'Validate the unmapped-concept curation rules' `
            -Problem "A numeric setting has an invalid type or value: $($_.Exception.Message)" -Location $Path `
            -NextSteps @('Use the approved numeric values: 20 results per search, 75 candidates, 10 additions and a $5.00 weekly ceiling.'))
    }
    if ($Invalid) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Validate the unmapped-concept curation rules' `
            -Problem 'The settings do not match the approved schema, 20-result searches, 75-candidate, 10-addition or $5.00 cost contract.' `
            -Location $Path -NextSteps @('Reconcile the file with t/3903 and the Tech Lead-approved t/3902 design.'))
    }
    $Hash = -join ([System.Security.Cryptography.SHA256]::HashData($Bytes) | ForEach-Object { $_.ToString('x2') })
    [pscustomobject]@{ Values = $Settings; Hash = $Hash; Path = $Path }
}

function Get-CurationWeekWindow {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([datetimeoffset]$Now = [datetimeoffset]::UtcNow)
    Set-StrictMode -Version Latest
    $Zone = $null
    foreach ($Id in @('Eastern Standard Time', 'America/New_York')) {
        if ([TimeZoneInfo]::TryFindSystemTimeZoneById($Id, [ref]$Zone)) { break }
    }
    if ($null -eq $Zone) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Calculate the curation week' `
            -Problem 'The US Eastern time zone is unavailable on this machine.' -Location 'Get-CurationWeekWindow' `
            -NextSteps @('Install the operating system time-zone data and retry.'))
    }
    $LocalNow = [TimeZoneInfo]::ConvertTime($Now, $Zone)
    $DaysSinceMonday = ([int]$LocalNow.DayOfWeek + 6) % 7
    $StartDate = [datetime]::SpecifyKind($LocalNow.Date.AddDays(-$DaysSinceMonday), [System.DateTimeKind]::Unspecified)
    $EndDate = $StartDate.AddDays(7)
    $StartLocal = [datetimeoffset]::new($StartDate, $Zone.GetUtcOffset($StartDate))
    $EndLocal = [datetimeoffset]::new($EndDate, $Zone.GetUtcOffset($EndDate))
    [pscustomobject]@{
        WeekId = $StartLocal.ToString('yyyy-MM-dd')
        StartLocal = $StartLocal
        EndLocal = $EndLocal
        StartUtc = $StartLocal.ToUniversalTime()
        EndUtc = $EndLocal.ToUniversalTime()
    }
}

function Read-CurationRunHistory {
    [CmdletBinding()]
    [OutputType([object[]])]
    param([Parameter(Mandatory)][string]$DataRoot)
    Set-StrictMode -Version Latest
    $RunDir = Join-Path (Join-Path (Join-Path $DataRoot 'curation') 'unmapped-concepts') 'runs'
    if (-not (Test-Path -LiteralPath $RunDir -PathType Container)) { return @() }
    $Records = [System.Collections.Generic.List[object]]::new()
    foreach ($File in @(Get-ChildItem -LiteralPath $RunDir -Filter '*.json' -File | Sort-Object Name)) {
        try { $Records.Add((ConvertFrom-JsonPreserveShape -Json ([System.IO.File]::ReadAllText($File.FullName)))) }
        catch { Write-Warning "Invoke-UnmappedConceptCuration: ignored unreadable run record '$($File.Name)': $($_.Exception.Message)" }
    }
    return $Records.ToArray()
}

function Get-CurationNonNegativeNumber {
    [CmdletBinding()]
    [OutputType([double])]
    param($Value, [Parameter(Mandatory)][string]$Field, [Parameter(Mandatory)][string]$RecordId)
    [double]$Number = 0.0
    $Text = if ($null -eq $Value) { '0' } else { [string]$Value }
    if (-not [double]::TryParse($Text, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$Number) -or $Number -lt 0 -or [double]::IsNaN($Number) -or [double]::IsInfinity($Number)) {
        throw (New-ActionableError -AsErrorRecord -Goal 'Read the curation run history' `
            -Problem "Run record '$RecordId' has a nonnumeric or negative '$Field'." `
            -Location 'UnmappedConceptCuration.ps1' `
            -NextSteps @('Correct or quarantine the identified run record before running curation again.'))
    }
    return $Number
}

function Get-CurationWeeklyUsage {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$History,
        [Parameter(Mandatory)]$Window,
        [Parameter(Mandatory)]$Settings
    )
    Set-StrictMode -Version Latest
    $GroupIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    $AddedIds = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    [double]$Cost = 0.0
    foreach ($Record in @($History | Where-Object { (Get-CurationValue -InputObject $_ -Name 'week_id' -Default '') -eq $Window.WeekId })) {
        foreach ($Id in @(Get-CurationValue -InputObject $Record -Name 'new_group_ids' -Default @())) { [void]$GroupIds.Add([string]$Id) }
        $Mode = [string](Get-CurationValue -InputObject $Record -Name 'mode' -Default '')
        if ($Mode -in @('Evaluate', 'Apply')) {
            $RecordId = [string](Get-CurationValue -InputObject $Record -Name 'run_id' -Default '(unknown run)')
            $Cost += Get-CurationNonNegativeNumber -Value (Get-CurationValue -InputObject $Record -Name 'measured_cost_usd' -Default 0.0) -Field 'measured_cost_usd' -RecordId $RecordId
        }
        $Undone = Get-CurationValue -InputObject $Record -Name 'undone_at'
        if ($Mode -eq 'Apply' -and $null -eq $Undone) {
            foreach ($Id in @(Get-CurationValue -InputObject $Record -Name 'added_ids' -Default @())) { [void]$AddedIds.Add([string]$Id) }
        }
    }
    [pscustomobject]@{
        CandidateCount = $GroupIds.Count
        CandidateRemaining = [Math]::Max(0, [int]$Settings.candidate_weekly_limit - $GroupIds.Count)
        AddedCount = $AddedIds.Count
        AdditionRemaining = [Math]::Max(0, [int]$Settings.addition_weekly_limit - $AddedIds.Count)
        CostUsd = $Cost
        CostRemainingUsd = [Math]::Max(0.0, [double]$Settings.weekly_cost_limit_usd - $Cost)
        AddedIds = @($AddedIds)
    }
}

function Normalize-CurationName {
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowNull()]$Value)
    if ($null -eq $Value) { return '' }
    return (([string]$Value).ToLowerInvariant() -replace '\s+', ' ').Trim()
}

function Get-CurationSourceFact {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][string]$DocId,
        [Parameter(Mandatory)][string]$SourcesDir,
        [Parameter(Mandatory)]$Resolution,
        [Parameter(Mandatory)][AllowEmptyCollection()][string[]]$PrimaryDomains
    )
    Set-StrictMode -Version Latest
    $SafeId = -not [string]::IsNullOrWhiteSpace($DocId) -and $DocId -notin @('.', '..') -and
        -not [System.IO.Path]::IsPathRooted($DocId) -and $DocId -notmatch '[/\\]' -and
        [System.IO.Path]::GetFileName($DocId) -eq $DocId
    $DocDir = if ($SafeId) { Join-Path $SourcesDir $DocId } else { '' }
    $MetadataPath = if ($SafeId) { Join-Path $DocDir 'metadata.json' } else { '' }
    $SnapshotPath = if ($SafeId) { Join-Path $DocDir 'snapshot.md' } else { '' }
    $Metadata = $null
    $ErrorText = if ($SafeId) { '' } else { 'invalid_doc_id' }
    if ($SafeId -and (Test-Path -LiteralPath $MetadataPath -PathType Leaf)) {
        try { $Metadata = ConvertFrom-JsonPreserveShape -Json ([System.IO.File]::ReadAllText($MetadataPath)) }
        catch { $ErrorText = "metadata_unreadable: $($_.Exception.Message)"; Write-Warning "Invoke-UnmappedConceptCuration: metadata for '$DocId' is unreadable: $($_.Exception.Message)" }
    }
    $RawAuthors = Get-CurationValue -InputObject $Metadata -Name 'authors' -Default @()
    $Authors = [System.Collections.Generic.List[string]]::new()
    foreach ($Author in @($RawAuthors)) {
        $Name = if ($Author -is [string]) { $Author } else { Get-CurationValue -InputObject $Author -Name 'name' -Default '' }
        $Normalized = Normalize-CurationName $Name
        if ($Normalized) { $Authors.Add($Normalized) }
    }
    $Related = [System.Collections.Generic.List[string]]::new()
    foreach ($Field in @('same_as', 'parent_doc_id')) {
        foreach ($Value in @(Get-CurationValue -InputObject $Metadata -Name $Field -Default @())) {
            if (-not [string]::IsNullOrWhiteSpace([string]$Value)) { $Related.Add([string]$Value) }
        }
    }
    $CanonicalId = $DocId
    if ($SafeId) {
        try { $CanonicalId = Resolve-SourceId -Resolution $Resolution -Id $DocId }
        catch { $ErrorText = "source_identity_unreadable: $($_.Exception.Message)"; Write-Warning "Invoke-UnmappedConceptCuration: source identity for '$DocId' could not be resolved: $($_.Exception.Message)" }
    }
    $SourceType = [string](Get-CurationValue -InputObject $Metadata -Name 'source_type' -Default (Get-CurationValue -InputObject $Metadata -Name 'document_type' -Default 'unknown'))
    $Publisher = Normalize-CurationName (Get-CurationValue -InputObject $Metadata -Name 'publisher' -Default (Get-CurationValue -InputObject $Metadata -Name 'organization' -Default (Get-CurationValue -InputObject $Metadata -Name 'organisation' -Default '')))
    $Url = [string](Get-CurationValue -InputObject $Metadata -Name 'resolved_url' -Default (Get-CurationValue -InputObject $Metadata -Name 'url' -Default ''))
    $Primary = $false
    if ($Url) {
        try {
            $HostName = ([uri]$Url).DnsSafeHost.ToLowerInvariant()
            foreach ($Domain in $PrimaryDomains) {
                $NormalizedDomain = (Normalize-CurationName $Domain).TrimStart('.')
                if ($NormalizedDomain -and ($HostName -eq $NormalizedDomain -or $HostName.EndsWith(".$NormalizedDomain", [System.StringComparison]::Ordinal))) { $Primary = $true; break }
            }
        } catch { Write-Warning "Invoke-UnmappedConceptCuration: source '$DocId' has an invalid URL; its primary-source domain precheck is unavailable." }
    }
    $SnapshotExists = $SafeId -and (Test-Path -LiteralPath $SnapshotPath -PathType Leaf)
    $ContentHash = [string](Get-CurationValue -InputObject $Metadata -Name 'content_sha256' -Default (Get-CurationValue -InputObject $Metadata -Name 'snapshot_sha256' -Default ''))
    if (-not $ContentHash -and $SnapshotExists) {
        try { $ContentHash = (Get-FileHash -LiteralPath $SnapshotPath -Algorithm SHA256).Hash.ToLowerInvariant() }
        catch { $ContentHash = ''; Write-Warning "Invoke-UnmappedConceptCuration: could not hash source '$DocId'; its content fingerprint is unavailable." }
    }
    [pscustomobject]@{
        DocId = $DocId
        CanonicalId = $CanonicalId
        IsCopy = $CanonicalId -ne $DocId
        Authors = @($Authors | Sort-Object -Unique)
        Publisher = $Publisher
        SourceType = $SourceType
        IsNews = $SourceType -match '(?i)news|press|newspaper'
        RelatedIds = @($Related | Sort-Object -Unique)
        Url = $Url
        IsPrimaryCandidate = $Primary
        MetadataPresent = $null -ne $Metadata
        SourceTextPresent = $SnapshotExists
        ContentHash = $ContentHash
        IngestedAt = [string](Get-CurationValue -InputObject $Metadata -Name 'date_ingested' -Default (Get-CurationValue -InputObject $Metadata -Name 'import_time' -Default ''))
        Error = $ErrorText
    }
}

function Test-CurationFreeSupport {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([Parameter(Mandatory)][AllowEmptyCollection()][object[]]$Members)
    Set-StrictMode -Version Latest
    $Available = @($Members | Where-Object { $_.Source.SourceTextPresent -and -not $_.Source.Error })
    $Primary = @($Available | Where-Object { $_.Source.IsPrimaryCandidate } | Sort-Object DocId, ConceptIndex | Select-Object -First 1)
    $Representatives = @($Available | Group-Object { $_.Source.CanonicalId } | ForEach-Object {
        $_.Group | Sort-Object @{ Expression = { $_.Source.IsCopy } }, DocId, ConceptIndex | Select-Object -First 1
    })
    $PairFailures = [System.Collections.Generic.List[string]]::new()
    for ($I = 0; $I -lt $Representatives.Count; $I++) {
        for ($J = $I + 1; $J -lt $Representatives.Count; $J++) {
            $A = $Representatives[$I]; $B = $Representatives[$J]
            if (@($A.Source.Authors).Count -eq 0 -or @($B.Source.Authors).Count -eq 0) { $PairFailures.Add('unknown_authors'); continue }
            $Overlap = @($A.Source.Authors | Where-Object { $_ -in $B.Source.Authors })
            if ($Overlap.Count -gt 0) { $PairFailures.Add('same_authors'); continue }
            if ($A.Source.Publisher -and $A.Source.Publisher -eq $B.Source.Publisher) { $PairFailures.Add('only_same_organisation_or_news'); continue }
            $NewsRelated = ($A.Source.IsNews -and (@($A.Source.RelatedIds) -contains $B.DocId -or @($B.Source.RelatedIds) -contains $A.DocId)) -or
                ($B.Source.IsNews -and (@($B.Source.RelatedIds) -contains $A.DocId -or @($A.Source.RelatedIds) -contains $B.DocId))
            if ($NewsRelated) { $PairFailures.Add('only_same_organisation_or_news'); continue }
            return [pscustomobject]@{ Eligible = $true; ReasonCode = 'two_independent_documents_precheck'; Reason = 'Two documents pass the free copy, author, organisation and news-relation prechecks.'; IndependentDocIds = @($A.DocId, $B.DocId); PrimaryDocId = $null; FailureOnlySameOrganisationOrNews = $false }
        }
    }
    if ($Primary.Count -gt 0) {
        return [pscustomobject]@{ Eligible = $true; ReasonCode = 'primary_source_precheck'; Reason = 'A source is on an approved primary-source domain; its first page still requires judgment.'; IndependentDocIds = @(); PrimaryDocId = $Primary[0].DocId; FailureOnlySameOrganisationOrNews = $false }
    }
    if ($Available.Count -eq 0) { $Code = 'source_text_missing'; $Reason = 'No member has readable source text.' }
    elseif ($PairFailures.Contains('only_same_organisation_or_news')) { $Code = 'only_same_organisation_or_news'; $Reason = 'The possible sources are from one organisation or are a news report and its paper.' }
    elseif ($PairFailures.Contains('same_authors')) { $Code = 'only_same_authors'; $Reason = 'The possible sources have overlapping authors.' }
    elseif ($PairFailures.Contains('unknown_authors')) { $Code = 'unknown_authors'; $Reason = 'Unknown authors cannot count as a second independent source.' }
    elseif ($Available.Count -gt 1 -and $Representatives.Count -eq 1) { $Code = 'only_copies'; $Reason = 'The available documents resolve to one canonical source.' }
    else { $Code = 'insufficient_independent_documents'; $Reason = 'One document is available and it is not a possible primary source.' }
    [pscustomobject]@{ Eligible = $false; ReasonCode = $Code; Reason = $Reason; IndependentDocIds = @(); PrimaryDocId = $null; FailureOnlySameOrganisationOrNews = $Code -eq 'only_same_organisation_or_news' }
}

function Remove-CurationCampMarkers {
    [CmdletBinding()]
    [OutputType([string])]
    param([AllowEmptyString()][string]$Text, [AllowEmptyCollection()][string[]]$CampNames)
    $Result = $Text
    foreach ($Name in @($CampNames | Where-Object { $_ } | Sort-Object Length -Descending)) {
        $Result = [regex]::Replace($Result, "(?i)\b$([regex]::Escape([string]$Name))\b", ' ')
    }
    $Result = [regex]::Replace($Result, '(?i)\bA\s+(belief|desire|intention)\s+within\s+discourse\s+that\s*', ' ')
    $Result = [regex]::Replace($Result, '(?i)\bthe\s+document\s+argues\s+that\s*', ' ')
    return ($Result -replace '\s+', ' ').Trim()
}

function Get-CurationTaxonomyFingerprints {
    [CmdletBinding()]
    [OutputType([hashtable])]
    param([Parameter(Mandatory)][string]$DataRoot, [AllowEmptyCollection()][string[]]$CampNames)
    Set-StrictMode -Version Latest
    $Manifest = Get-AITriadTopicManifestForRead -DataRoot $DataRoot
    $Files = Get-TopicPovFileMapForRead -Manifest $Manifest
    $TaxonomyDir = Get-TaxonomyDir -DataRoot $DataRoot
    $Result = @{}
    foreach ($FileName in @($Files.Values | Sort-Object -Unique)) {
        $Path = Join-Path $TaxonomyDir $FileName
        if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { Write-Warning "Invoke-UnmappedConceptCuration: taxonomy file '$FileName' is missing from the duplicate search."; continue }
        try { $Taxonomy = ConvertFrom-JsonPreserveShape -Json ([System.IO.File]::ReadAllText($Path)) }
        catch { Write-Warning "Invoke-UnmappedConceptCuration: taxonomy file '$FileName' is unreadable: $($_.Exception.Message)"; continue }
        foreach ($Node in @(Get-CurationValue -InputObject $Taxonomy -Name 'nodes' -Default @())) {
            $Id = [string](Get-CurationValue -InputObject $Node -Name 'id' -Default '')
            if (-not $Id) { continue }
            $Label = [string](Get-CurationValue -InputObject $Node -Name 'label' -Default '')
            $Description = [string](Get-CurationValue -InputObject $Node -Name 'description' -Default '')
            $RawText = "$Label. $Description"
            $MaskedText = Remove-CurationCampMarkers -Text $RawText -CampNames $CampNames
            $Result[$Id] = [pscustomobject]@{
                Hash = (Get-CurationHash -Text $RawText)
                Label = $Label
                MaskedText = $MaskedText
                Tokens = @(Get-WordTokens -Text $MaskedText)
            }
        }
    }
    return $Result
}

function Find-CurationWordMatches {
    [CmdletBinding()]
    [OutputType([object[]])]
    param(
        [AllowEmptyString()][string]$Text,
        [Parameter(Mandatory)][hashtable]$Taxonomy,
        [Parameter(Mandatory)][int]$Count
    )
    Set-StrictMode -Version Latest
    $Tokens = @(Get-WordTokens -Text $Text)
    if ($Tokens.Count -eq 0) { return @() }
    $Matches = [System.Collections.Generic.List[object]]::new()
    foreach ($NodeId in $Taxonomy.Keys) {
        $Score = Get-JaccardSimilarity -A $Tokens -B $Taxonomy[$NodeId].Tokens
        if ($Score -gt 0) { $Matches.Add([pscustomobject]@{ NodeId = [string]$NodeId; Similarity = $Score }) }
    }
    return @($Matches | Sort-Object @{ Expression = { -$_.Similarity } }, NodeId | Select-Object -First $Count)
}

function Find-CurationCachedResult {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param(
        [Parameter(Mandatory)][AllowEmptyCollection()][object[]]$History,
        [Parameter(Mandatory)][string]$ConceptFingerprint,
        [Parameter(Mandatory)][string]$GroupFingerprint,
        [Parameter(Mandatory)][string]$NearestFingerprint,
        [Parameter(Mandatory)][string]$SettingsHash
    )
    foreach ($Record in @($History | Sort-Object { [string](Get-CurationValue -InputObject $_ -Name 'finished_at' -Default '') } -Descending)) {
        foreach ($Result in @(Get-CurationValue -InputObject $Record -Name 'results' -Default @())) {
            $Final = [bool](Get-CurationValue -InputObject $Result -Name 'is_final' -Default $false)
            if ($Final -and
                (Get-CurationValue -InputObject $Result -Name 'concept_fingerprint' -Default '') -eq $ConceptFingerprint -and
                (Get-CurationValue -InputObject $Result -Name 'group_fingerprint' -Default '') -eq $GroupFingerprint -and
                (Get-CurationValue -InputObject $Result -Name 'nearest_fingerprint' -Default '') -eq $NearestFingerprint -and
                (Get-CurationValue -InputObject $Record -Name 'settings_sha256' -Default '') -eq $SettingsHash) {
                $Result | Add-Member -NotePropertyName 'source_run_id' -NotePropertyValue ([string](Get-CurationValue -InputObject $Record -Name 'run_id' -Default '(unknown run)')) -Force
                return $Result
            }
        }
    }
    return $null
}

function New-CurationCheck {
    [CmdletBinding()]
    [OutputType([pscustomobject])]
    param([int]$Number, [string]$Name, [string]$Status, [string]$Reason, [object]$Evidence = $null)
    [pscustomobject]@{ Number = $Number; Name = $Name; Status = $Status; Reason = $Reason; Evidence = $Evidence }
}
