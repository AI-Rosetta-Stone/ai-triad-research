# Tag: taxonomy (t/1186, t/1224)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

BeforeDiscovery {
    . (Join-Path $PSScriptRoot 'AIPack.Helpers.ps1')
    $HasDataRepo = Test-AIPackData
    # Skip only in lenient mode: with AI_TRIAD_REQUIRE_DATA=1 and no data these run and fail (t/2805).
    $SkipNoData = -not $HasDataRepo -and -not (Get-AIPackRequireMode)
}

BeforeAll {
    . (Join-Path $PSScriptRoot 'AIPack.Helpers.ps1')
    $null = Assert-AIPackData -TestFile 'Organization.Tests.ps1'
    $ModulePath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1'
    Import-Module $ModulePath -Force -WarningAction SilentlyContinue
}

# ─────────────────────────────────────────────────────────────────────────────
# Registry + Resolve-OrganizationEdgeType
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Organization edge-type registry (t/1224)' -Tag 'taxonomy' {

    It 'Contains exactly 9 canonical actor edges' {
        InModuleScope AITriad {
            @(Get-OrganizationEdgeType).Count | Should -Be 9
        }
    }

    It 'Includes ADVOCATES_FOR, OPPOSES, SUPPORTS_POLICY, PUBLISHED, ALLIED_WITH' {
        InModuleScope AITriad {
            $t = @(Get-OrganizationEdgeType)
            foreach ($e in 'ADVOCATES_FOR','OPPOSES','SUPPORTS_POLICY','PUBLISHED','ALLIED_WITH') {
                $t | Should -Contain $e
            }
        }
    }

    It 'Get-AllEdgeType returns 17 (8 argumentation + 9 organization)' {
        InModuleScope AITriad {
            @(Get-AllEdgeType).Count | Should -Be 17
        }
    }

    It 'Argumentation and organization vocabularies are disjoint' {
        InModuleScope AITriad {
            $arg = @(Get-CanonicalEdgeType)
            $org = @(Get-OrganizationEdgeType)
            $overlap = @($arg | Where-Object { $org -contains $_ })
            $overlap.Count | Should -Be 0
        }
    }

    It 'Resolve-OrganizationEdgeType accepts a canonical type (any case) and normalizes to upper' {
        InModuleScope AITriad {
            $r = Resolve-OrganizationEdgeType -Type 'advocates_for'
            $r.Action | Should -Be 'accept'
            $r.Type   | Should -Be 'ADVOCATES_FOR'
        }
    }

    It 'Resolve-OrganizationEdgeType drops an unknown type' {
        InModuleScope AITriad {
            $r = Resolve-OrganizationEdgeType -Type 'COLLABORATES_WITH'
            $r.Action | Should -Be 'drop'
            $r.Reason | Should -Match 'not in organization edge registry'
        }
    }

    It 'Resolve-OrganizationEdgeType drops empty input safely' {
        InModuleScope AITriad {
            $r = Resolve-OrganizationEdgeType -Type ''
            $r.Action | Should -Be 'drop'
        }
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# organizations.json integrity
# ─────────────────────────────────────────────────────────────────────────────
Describe 'organizations.json integrity (t/1224 AC#4)' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Loads via Get-OrganizationsStore' {
        $count = InModuleScope AITriad {
            $s = Get-OrganizationsStore
            $s              | Should -Not -BeNullOrEmpty
            $s._schema_version | Should -Be '1.0.0'
            @($s.organizations).Count
        }
        $count | Should -BeGreaterOrEqual 1
        Confirm-AIPackExpectation -Met ($count -ge 25) -What "$count organizations, fewer than 25"
    }

    It 'Passes Test-OrganizationIntegrity with zero errors' {
        InModuleScope AITriad {
            $r = Test-OrganizationIntegrity
            $r.Pass   | Should -Be $true
            $r.Errors | Should -Be 0
        }
    }

    It 'Every org has an id matching ^org-\d{3}$' {
        InModuleScope AITriad {
            $s = Get-OrganizationsStore
            foreach ($o in @($s.organizations)) {
                $o.id | Should -Match '^org-\d{3}$'
            }
        }
    }

    It 'All pov_alignment tiers are in the PovAlignmentTier enum (t/1583)' {
        InModuleScope AITriad {
            $s = Get-OrganizationsStore
            # t/1555 added assessed_at as a sibling of the three camp entries —
            # skip it here; the camp entries are the only tier-bearing children.
            # t/1583 replaced numeric .score with .tier enum; legacy .score
            # tolerated if it survives on any org (bounds check retained).
            $camps      = @('accelerationist', 'safetyist', 'skeptic')
            $validTiers = @('opposes','leans_against','mixed_or_silent','leans_toward','champions')
            foreach ($o in @($s.organizations)) {
                foreach ($povProp in $o.pov_alignment.PSObject.Properties) {
                    if ($povProp.Name -notin $camps) { continue }
                    $val = $povProp.Value
                    if ($val.PSObject.Properties['tier']) {
                        $validTiers | Should -Contain ([string]$val.tier)
                    } elseif ($val.PSObject.Properties['score']) {
                        $val.score | Should -BeGreaterOrEqual -1.0
                        $val.score | Should -BeLessOrEqual 1.0
                    } else {
                        throw "org $($o.id) camp $($povProp.Name) missing both tier and score"
                    }
                }
            }
        }
    }

    It 'Every type enum value has at least one seed org (TL coverage guidance)' {
        $seenTypes = @(InModuleScope AITriad { @((Get-OrganizationsStore).organizations) | ForEach-Object { $_.type } })
        foreach ($t in 'advocacy','regulatory','corporate','intergovernmental','civil_society','standards_body','academic','research_lab','think_tank') {
            Confirm-AIPackExpectation -Met ($seenTypes -contains $t) -What "no organization of type '$t'"
        }
    }

    It 'At least 2 orgs are camp-spanning (positive alignment on ≥2 POVs)' {
        $spanning = InModuleScope AITriad {
            $s = Get-OrganizationsStore
            # Skip assessed_at (t/1555) — camp entries are the only alignment-bearing children.
            # t/1583: read .tier (enum) first, fall back to legacy .score (numeric).
            $camps        = @('accelerationist', 'safetyist', 'skeptic')
            $positiveTiers = @('leans_toward', 'champions')
            $spanners = @(
                foreach ($o in @($s.organizations)) {
                    $positives = 0
                    foreach ($povProp in $o.pov_alignment.PSObject.Properties) {
                        if ($povProp.Name -notin $camps) { continue }
                        $val = $povProp.Value
                        $isPositive = if ($val.PSObject.Properties['tier']) {
                            $positiveTiers -contains [string]$val.tier
                        } elseif ($val.PSObject.Properties['score']) {
                            [double]$val.score -gt 0.3
                        } else { $false }
                        if ($isPositive) { $positives++ }
                    }
                    if ($positives -ge 2) { $o.id }
                }
            )
            $spanners.Count
        }
        Confirm-AIPackExpectation -Met ($spanning -ge 2) -What "$spanning camp-spanning organizations, fewer than 2"
    }

    It 'Integrity validator flags a POV score outside [-1, 1]' {
        InModuleScope AITriad {
            Mock Get-OrganizationsStore {
                [PSCustomObject]@{
                    _schema_version = '1.0.0'
                    organizations   = @(
                        [PSCustomObject]@{
                            id   = 'org-999'
                            name = 'Bad'
                            type = 'advocacy'
                            pov_alignment = [PSCustomObject]@{
                                safetyist = [PSCustomObject]@{ score = 1.5; rationale = 'out of range' }
                            }
                        }
                    )
                }
            }
            $r = Test-OrganizationIntegrity
            $r.Pass   | Should -Be $false
            $r.Errors | Should -BeGreaterOrEqual 1
            @($r.Issues | Where-Object { $_.Field -like 'pov_alignment.*.score' }).Count | Should -BeGreaterOrEqual 1
        }
    }

    It 'Integrity validator flags duplicate ids' {
        InModuleScope AITriad {
            Mock Get-OrganizationsStore {
                [PSCustomObject]@{
                    _schema_version = '1.0.0'
                    organizations   = @(
                        [PSCustomObject]@{ id = 'org-100'; name = 'A'; type = 'advocacy'; pov_alignment = [PSCustomObject]@{} },
                        [PSCustomObject]@{ id = 'org-100'; name = 'B'; type = 'advocacy'; pov_alignment = [PSCustomObject]@{} }
                    )
                }
            }
            $r = Test-OrganizationIntegrity
            @($r.Issues | Where-Object { $_.Message -match 'Duplicate' }).Count | Should -BeGreaterOrEqual 1
        }
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Get-Organization
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Get-Organization' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Is exported' {
        Get-Command Get-Organization -Module AITriad -ErrorAction Stop | Should -Not -BeNullOrEmpty
    }

    It 'Returns all orgs with no filters' {
        $count = @(Get-Organization).Count
        $count | Should -BeGreaterOrEqual 1
        Confirm-AIPackExpectation -Met ($count -ge 25) -What "Get-Organization returns $count organizations, fewer than 25"
    }

    It 'Returns exactly one match for a valid -Id' {
        $r = @(Get-Organization -Id org-001)
        Confirm-AIPackExpectation -Met ($r.Count -eq 1 -and $r[0].Name -eq 'Anthropic') -What 'org-001 is not the one organization Anthropic'
    }

    It 'Returns empty for a non-existent -Id' {
        @(Get-Organization -Id org-999).Count | Should -Be 0
    }

    It '-Type filter returns only orgs of that type' {
        $advocacy = @(Get-Organization -Type advocacy)
        Confirm-AIPackExpectation -Met ($advocacy.Count -ge 1) -What 'no advocacy organization'
        foreach ($o in $advocacy) { $o.Type | Should -Be 'advocacy' }
    }

    It '-Name filter matches substring case-insensitively' {
        $r = @(Get-Organization -Name 'anthropic')
        Confirm-AIPackExpectation -Met ($r.Count -ge 1) -What "no organization named like 'anthropic'"
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Find-OrganizationByPOV
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Find-OrganizationByPOV' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Is exported' {
        Get-Command Find-OrganizationByPOV -Module AITriad | Should -Not -BeNullOrEmpty
    }

    It 'Strong safetyist backers (MinScore=0.7) includes CAIS and FLI' {
        $shortNames = @(Find-OrganizationByPOV -Pov safetyist -MinScore 0.7 | ForEach-Object { $_.ShortName })
        foreach ($n in 'CAIS', 'FLI') { Confirm-AIPackExpectation -Met ($shortNames -contains $n) -What "$n is not a strong safetyist backer" }
    }

    It 'Strong accelerationist opponents (MaxScore=-0.5) exists (a16z etc)' {
        $r = @(Find-OrganizationByPOV -Pov accelerationist -MaxScore -0.5)
        Confirm-AIPackExpectation -Met ($r.Count -ge 1) -What 'no strong accelerationist opponent'
    }

    It 'Score results are sorted descending' {
        $r = Find-OrganizationByPOV -Pov safetyist -MinScore -1.0
        $scores = @($r | ForEach-Object { [double]$_.PovAlignment['safetyist'].Score })
        for ($i = 1; $i -lt $scores.Count; $i++) {
            $scores[$i] | Should -BeLessOrEqual $scores[$i - 1]
        }
    }

    It 'Rejects -MinScore > -MaxScore with ActionableError' {
        { Find-OrganizationByPOV -Pov safetyist -MinScore 0.5 -MaxScore 0.1 } | Should -Throw
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Find-OrganizationByTopic
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Find-OrganizationByTopic' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Is exported' {
        Get-Command Find-OrganizationByTopic -Module AITriad | Should -Not -BeNullOrEmpty
    }

    It 'Returns orgs engaged with sit-003' {
        $r = @(Find-OrganizationByTopic -TopicRef sit-003)
        Confirm-AIPackExpectation -Met ($r.Count -ge 1) -What 'no organization engages with sit-003'
    }

    It '-Stance advocate narrows results' {
        $advocates = Find-OrganizationByTopic -TopicRef sit-003 -Stance advocate
        $all       = Find-OrganizationByTopic -TopicRef sit-003
        @($advocates).Count | Should -BeLessOrEqual @($all).Count
    }

    It 'Rejects malformed topic ref via ValidatePattern' {
        { Find-OrganizationByTopic -TopicRef 'not-a-topic' } | Should -Throw
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Get-OrganizationStakeholders
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Get-OrganizationStakeholders' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Is exported' {
        Get-Command Get-OrganizationStakeholders -Module AITriad | Should -Not -BeNullOrEmpty
    }

    It 'Returns Supporters and Opposers for pol-028' {
        $r = Get-OrganizationStakeholders -PolicyId pol-028
        $r.PolicyId | Should -Be 'pol-028'
        Confirm-AIPackExpectation -Met (@($r.Supporters).Count -ge 1) -What 'pol-028 has no supporter'
        Confirm-AIPackExpectation -Met (@($r.Opposers).Count -ge 1) -What 'pol-028 has no opposer'
    }

    It 'Returns empty arrays for a policy with no engagement' {
        $r = Get-OrganizationStakeholders -PolicyId pol-999
        @($r.Supporters).Count | Should -Be 0
        @($r.Opposers).Count   | Should -Be 0
    }

    It 'Rejects malformed policy ref via ValidatePattern' {
        { Get-OrganizationStakeholders -PolicyId 'not-a-policy' } | Should -Throw
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Compare-OrganizationPositions
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Compare-OrganizationPositions' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Is exported' {
        Get-Command Compare-OrganizationPositions -Module AITriad | Should -Not -BeNullOrEmpty
    }

    It 'Returns 3 rows (one per POV) with correct scores for Anthropic vs a16z' {
        $named = @(Get-Organization -Id org-001) + @(Get-Organization -Id org-005)
        if ($named.Count -ne 2) { Confirm-AIPackExpectation -Met $false -What 'org-001 or org-005 is not in the registry'; return }
        $r = Compare-OrganizationPositions -Id org-001, org-005
        @($r).Count | Should -Be 3
        $accRow = $r | Where-Object { $_.POV -eq 'accelerationist' }
        # t/1583: raw numeric scores replaced with tier enum; the typed
        # [OrganizationPovAlignment].Score is now the tier midpoint from
        # ConvertFrom-PovTier. Anthropic on acc is 'leans_toward' (0.35);
        # a16z on acc is 'champions' (0.775).
        $met = $accRow.PSObject.Properties['Anthropic'] -and $accRow.PSObject.Properties['a16z'] -and $accRow.Anthropic -eq 0.35 -and $accRow.a16z -eq 0.775
        Confirm-AIPackExpectation -Met ([bool]$met) -What 'Anthropic and a16z no longer stand at leans_toward and champions on the accelerationist camp'
    }

    It 'Throws on unknown org id' {
        { Compare-OrganizationPositions -Id org-999, org-001 } | Should -Throw
    }

    It 'Requires at least 2 ids' {
        { Compare-OrganizationPositions -Id org-001 } | Should -Throw
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Import-Organization (WhatIf only to avoid file writes)
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Import-Organization' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {

    It 'Is exported' {
        Get-Command Import-Organization -Module AITriad | Should -Not -BeNullOrEmpty
    }

    It '-WhatIf returns the record without modifying the file' {
        $before = (Get-Item (InModuleScope AITriad { Get-OrganizationsFilePath })).LastWriteTimeUtc
        $r = Import-Organization -Id org-901 -Name 'Test Org' -Type advocacy -WhatIf
        $r.Id   | Should -Be 'org-901'
        $r.Name | Should -Be 'Test Org'
        $after  = (Get-Item (InModuleScope AITriad { Get-OrganizationsFilePath })).LastWriteTimeUtc
        $after  | Should -Be $before
    }

    It 'Rejects malformed -Id via ValidatePattern' {
        { Import-Organization -Id 'bad-id' -Name 'X' -Type advocacy -WhatIf } | Should -Throw
    }

    It 'Rejects unknown -Type via ValidateSet' {
        { Import-Organization -Id org-902 -Name 'X' -Type 'not-a-type' -WhatIf } | Should -Throw
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# Manifest exports
# ─────────────────────────────────────────────────────────────────────────────
# ─────────────────────────────────────────────────────────────────────────────
# Review-fixes regression (t/1224#4)
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Test-OrganizationIntegrity -Path (t/1224#4 fix 1)' -Tag 'taxonomy', 'ai-pack' -Skip:$SkipNoData {
    It 'Validates a fixture file supplied via -Path, not the live registry' {
        InModuleScope AITriad {
            $fixture = Join-Path ([System.IO.Path]::GetTempPath()) "orgs-fixture-$(Get-Random).json"
            try {
                $badPayload = @{
                    _schema_version = '1.0.0'
                    organizations   = @(
                        @{
                            id   = 'org-100'
                            name = 'Bad'
                            type = 'advocacy'
                            pov_alignment = @{
                                safetyist = @{ score = 2.5; rationale = 'out of range on purpose' }
                            }
                        }
                    )
                } | ConvertTo-Json -Depth 8
                Set-Content -Path $fixture -Value $badPayload -Encoding utf8NoBOM
                $r = Test-OrganizationIntegrity -Path $fixture
                $r.Pass   | Should -Be $false
                $r.Errors | Should -BeGreaterOrEqual 1
                @($r.Issues | Where-Object { $_.OrgId -eq 'org-100' }).Count | Should -BeGreaterOrEqual 1
                # Cache must not be polluted by the fixture — live registry re-validates clean
                $live = Test-OrganizationIntegrity
                $live.Pass | Should -Be $true
            } finally {
                if (Test-Path $fixture) { Remove-Item $fixture -Force -ErrorAction SilentlyContinue }
            }
        }
    }
}

Describe 'Import-Organization strict-mode guard (t/1224#4 fix 2)' -Tag 'taxonomy' {
    It 'Handles a store missing the organizations key without throwing PropertyNotFoundException' {
        InModuleScope AITriad {
            Mock Get-OrganizationsStore { [PSCustomObject]@{ _schema_version = '1.0.0' } }
            { Import-Organization -Id org-991 -Name 'guard test' -Type advocacy -WhatIf } | Should -Not -Throw
        }
    }
}

Describe 'Organization cmdlets - manifest export (t/1224)' -Tag 'taxonomy' {
    It 'AITriad.psd1 FunctionsToExport lists all 6 organization cmdlets' {
        $manifestPath = Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psd1'
        $manifest = Test-ModuleManifest -Path $manifestPath
        foreach ($c in 'Get-Organization','Find-OrganizationByPOV','Find-OrganizationByTopic','Get-OrganizationStakeholders','Import-Organization','Compare-OrganizationPositions') {
            $manifest.ExportedFunctions.Keys | Should -Contain $c
        }
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# t/1555 — assessed_at preserve/refresh on Import-Organization upsert
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Set-OrgAssessedAt preserve/refresh rule (t/1555)' -Tag 'taxonomy' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: built-in AI topic on an empty root
        $null = Enter-IsolatedDataRoot
    }
    AfterAll { Exit-IsolatedDataRoot }

    It 'Preserves existing assessed_at when pov_alignment values are unchanged' {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{
                id = 'org-500'
                pov_alignment = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ score = 0.3; rationale = 'r-acc' }
                    safetyist       = [PSCustomObject]@{ score = 0.7; rationale = 'r-saf' }
                    skeptic         = [PSCustomObject]@{ score = -0.1; rationale = 'r-skp' }
                    assessed_at     = '2026-07-01'
                }
            }
            $incoming = [PSCustomObject]@{
                id = 'org-500'
                pov_alignment = [PSCustomObject]@{
                    accelerationist = [PSCustomObject]@{ score = 0.3; rationale = 'r-acc' }
                    safetyist       = [PSCustomObject]@{ score = 0.7; rationale = 'r-saf' }
                    skeptic         = [PSCustomObject]@{ score = -0.1; rationale = 'r-skp' }
                }
            }
            $r = Set-OrgAssessedAt -Existing $existing -Incoming $incoming
            $r.pov_alignment.assessed_at | Should -Be '2026-07-01'
        }
    }

    It "Stamps today's date when only a camp tier changes (t/3274)" {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{ id = 'org-502'; pov_alignment = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{ tier = 'leans_toward'; rationale = 'r' }; assessed_at = '2026-01-01' } }
            $incoming = [PSCustomObject]@{ id = 'org-502'; pov_alignment = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{ tier = 'opposes'; rationale = 'r' } } }
            (Set-OrgAssessedAt -Existing $existing -Incoming $incoming).pov_alignment.assessed_at | Should -Be (Get-Date).ToString('yyyy-MM-dd')
        }
    }

    It "Stamps today's date when a camp score changes" {
        InModuleScope AITriad {
            $today = (Get-Date).ToString('yyyy-MM-dd')
            $existing = [PSCustomObject]@{
                id = 'org-501'
                pov_alignment = [PSCustomObject]@{
                    safetyist   = [PSCustomObject]@{ score = 0.7; rationale = 'r' }
                    assessed_at = '2026-01-01'
                }
            }
            $incoming = [PSCustomObject]@{
                id = 'org-501'
                pov_alignment = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{ score = 0.9; rationale = 'r' }  # score changed
                }
            }
            $r = Set-OrgAssessedAt -Existing $existing -Incoming $incoming
            $r.pov_alignment.assessed_at | Should -Be $today
        }
    }

    It "Stamps today's date when a camp rationale changes" {
        InModuleScope AITriad {
            $today = (Get-Date).ToString('yyyy-MM-dd')
            $existing = [PSCustomObject]@{
                id = 'org-502'
                pov_alignment = [PSCustomObject]@{
                    skeptic     = [PSCustomObject]@{ score = -0.1; rationale = 'old-r' }
                    assessed_at = '2026-01-01'
                }
            }
            $incoming = [PSCustomObject]@{
                id = 'org-502'
                pov_alignment = [PSCustomObject]@{
                    skeptic = [PSCustomObject]@{ score = -0.1; rationale = 'new-r' }
                }
            }
            $r = Set-OrgAssessedAt -Existing $existing -Incoming $incoming
            $r.pov_alignment.assessed_at | Should -Be $today
        }
    }

    It 'Caller-supplied assessed_at wins over both preserve and refresh' {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{
                id = 'org-503'
                pov_alignment = [PSCustomObject]@{
                    safetyist   = [PSCustomObject]@{ score = 0.5; rationale = 'r' }
                    assessed_at = '2026-01-01'
                }
            }
            $incoming = [PSCustomObject]@{
                id = 'org-503'
                pov_alignment = [PSCustomObject]@{
                    safetyist   = [PSCustomObject]@{ score = 0.6; rationale = 'r' }  # changed
                    assessed_at = '2026-06-15'                                        # explicit
                }
            }
            $r = Set-OrgAssessedAt -Existing $existing -Incoming $incoming
            $r.pov_alignment.assessed_at | Should -Be '2026-06-15' -Because 'explicit override wins'
        }
    }

    It "Stamps today's date when existing had no assessed_at at all (backfill on first update)" {
        InModuleScope AITriad {
            $today = (Get-Date).ToString('yyyy-MM-dd')
            $existing = [PSCustomObject]@{
                id = 'org-504'
                pov_alignment = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{ score = 0.5; rationale = 'r' }
                }
            }
            $incoming = [PSCustomObject]@{
                id = 'org-504'
                pov_alignment = [PSCustomObject]@{
                    safetyist = [PSCustomObject]@{ score = 0.5; rationale = 'r' }  # unchanged
                }
            }
            $r = Set-OrgAssessedAt -Existing $existing -Incoming $incoming
            $r.pov_alignment.assessed_at | Should -Be $today -Because 'no existing date means stamp today'
        }
    }

    It 'No-op when Incoming has no pov_alignment' {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{ id = 'org-505'; pov_alignment = [PSCustomObject]@{ assessed_at = '2026-01-01' } }
            $incoming = [PSCustomObject]@{ id = 'org-505'; name = 'renamed' }
            $r = Set-OrgAssessedAt -Existing $existing -Incoming $incoming
            $r.PSObject.Properties['pov_alignment'] | Should -BeNullOrEmpty
        }
    }
}

# ─────────────────────────────────────────────────────────────────────────────
# t/1560 — pov_alignment_derived preservation on Import-Organization upsert
# (TL condition 2 at t/1560#4 — same risk class as Merge-CruxExternalEvidence)
# ─────────────────────────────────────────────────────────────────────────────
Describe 'Set-OrgPreserveDerived helper (t/1560)' -Tag 'taxonomy' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')  # t/2805: built-in AI topic on an empty root
        $null = Enter-IsolatedDataRoot
    }
    AfterAll { Exit-IsolatedDataRoot }

    It 'Copies existing pov_alignment_derived onto incoming when incoming omits it' {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{
                id = 'org-600'
                pov_alignment_derived = [PSCustomObject]@{
                    acc = [PSCustomObject]@{ advocates = 3; opposes = 1; n = 4; net_ratio = 0.5 }
                    saf = [PSCustomObject]@{ advocates = 0; opposes = 0; n = 0; net_ratio = $null }
                    provenance = [PSCustomObject]@{ computed_at = '2026-07-10' }
                }
            }
            $incoming = [PSCustomObject]@{ id = 'org-600'; name = 'renamed' }
            $r = Set-OrgPreserveDerived -Existing $existing -Incoming $incoming

            $r.PSObject.Properties['pov_alignment_derived'] | Should -Not -BeNullOrEmpty
            $r.pov_alignment_derived.acc.advocates | Should -Be 3
            $r.pov_alignment_derived.saf.net_ratio | Should -Be $null -Because 'null must round-trip; empty n=0 case'
            $r.pov_alignment_derived.provenance.computed_at | Should -Be '2026-07-10'
        }
    }

    It "Incoming's own pov_alignment_derived wins — caller intent respected" {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{
                id = 'org-601'
                pov_alignment_derived = [PSCustomObject]@{ acc = [PSCustomObject]@{ advocates = 5 } }
            }
            $incoming = [PSCustomObject]@{
                id = 'org-601'
                pov_alignment_derived = [PSCustomObject]@{ acc = [PSCustomObject]@{ advocates = 99 } }
            }
            $r = Set-OrgPreserveDerived -Existing $existing -Incoming $incoming
            $r.pov_alignment_derived.acc.advocates | Should -Be 99 -Because 'Invoke-OrgDerivedCampScores must be able to overwrite'
        }
    }

    It 'Idempotent when neither has a derived block' {
        InModuleScope AITriad {
            $existing = [PSCustomObject]@{ id = 'org-602'; name = 'x' }
            $incoming = [PSCustomObject]@{ id = 'org-602'; name = 'y' }
            $r = Set-OrgPreserveDerived -Existing $existing -Incoming $incoming
            $r.PSObject.Properties['pov_alignment_derived'] | Should -BeNullOrEmpty
        }
    }

    It 'End-to-end via Import-Organization: partial upsert preserves the derived block byte-for-byte' {
        # TL condition 2 (t/1560#4) verbatim: "edit an unrelated field on an
        # org that already has a derived block, assert the block survives"
        InModuleScope AITriad {
            $seed = @(
                [PSCustomObject]@{
                    id = 'org-603'
                    name = 'Seed Org'
                    type = 'advocacy'
                    pov_alignment_derived = [PSCustomObject]@{
                        acc = [PSCustomObject]@{ advocates = 2; opposes = 0; n = 2; net_ratio = 1.0 }
                        saf = [PSCustomObject]@{ advocates = 0; opposes = 3; n = 3; net_ratio = -1.0 }
                        skp = [PSCustomObject]@{ advocates = 0; opposes = 0; n = 0; net_ratio = $null }
                        provenance = [PSCustomObject]@{
                            computed_at = '2026-07-13'
                            cmdlet_version = 'Invoke-OrgDerivedCampScores@v0.8.6'
                            included_status_filter = @('approved')
                        }
                    }
                }
            )
            Mock Get-OrganizationsStore { [PSCustomObject]@{ organizations = $seed; org_count = 1 } }

            # Partial upsert — no pov_alignment_derived in the incoming record
            $incoming = [PSCustomObject]@{
                id = 'org-603'
                name = 'Renamed Org'
                type = 'advocacy'
            }
            $r = Import-Organization -InputObject $incoming -WhatIf 3>$null 6>$null

            # Return type is [Organization] (PascalCase); on-disk JSON is snake_case.
            $r.PovAlignmentDerived | Should -Not -BeNullOrEmpty -Because 'Set-OrgPreserveDerived must have run in the upsert path'
            $r.PovAlignmentDerived.Acc.Advocates | Should -Be 2
            $r.PovAlignmentDerived.Acc.NetRatio  | Should -Be 1
            $r.PovAlignmentDerived.Saf.Opposes   | Should -Be 3
            $r.PovAlignmentDerived.Saf.NetRatio  | Should -Be -1
            $r.PovAlignmentDerived.Skp.N         | Should -Be 0
            $r.PovAlignmentDerived.Skp.NetRatio  | Should -Be $null -Because 'n=0 must round-trip as null, not 0.0'
            $r.PovAlignmentDerived.Provenance.ComputedAt | Should -Be '2026-07-13'
            $r.PovAlignmentDerived.Provenance.CmdletVersion | Should -Be 'Invoke-OrgDerivedCampScores@v0.8.6'
            @($r.PovAlignmentDerived.Provenance.IncludedStatusFilter).Count | Should -Be 1
            $r.PovAlignmentDerived.Provenance.IncludedStatusFilter[0] | Should -Be 'approved'
        }
    }
}
