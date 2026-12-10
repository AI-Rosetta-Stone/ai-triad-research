# Characterization tests for the two refactored helpers in
# scripts/AITriad/Private/InvokeEntityExtractionSteps.ps1 (CC reduction, behavior-preserving).
# Race-safe: dot-sources ONLY this Private file (pure function defs), never Import-Module the
# batch worktree module. External deps (Test-SourceSelectable, Test-EntityVectorEligible) are
# stubbed in script scope so the in-file functions resolve them at call time.

BeforeAll {
    . (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'Private' 'InvokeEntityExtractionSteps.ps1')

    # Stub external dep used by Get-EntityVectorIndex / eligible-set building.
    function Test-EntityVectorEligible { param($Entity) $true }
    # Stub external dep used by ConvertTo-EntityExtractionWorkItem when a Resolution is passed.
    function Test-SourceSelectable { param($Resolution, $Id) $Id -ne 'dropdoc' }
}

Describe 'ConvertTo-EntityExtractionWorkItem' {
    It 'returns $null when there are no facts' {
        $r = ConvertTo-EntityExtractionWorkItem -NodeId 'acc-foo-001' -Entry @{} -Resolution $null
        $r | Should -BeNullOrEmpty
    }

    It 'returns $null when facts have no claims' {
        $entry = @{ facts = @(@{ doc_id = 'd1' }) }
        $r = ConvertTo-EntityExtractionWorkItem -NodeId 'n1' -Entry $entry -Resolution $null
        $r | Should -BeNullOrEmpty
    }

    It 'builds claims, unique doc ids and fact pairs' {
        $entry = @{ facts = @(
            @{ doc_id = 'd1'; claim = 'c1' },
            @{ doc_id = 'd1'; claim = 'c2' },
            @{ doc_id = 'd2'; claim = 'c3' }
        ) }
        $r = ConvertTo-EntityExtractionWorkItem -NodeId 'n1' -Entry $entry -Resolution $null
        $r.NodeId | Should -Be 'n1'
        $r.FactsText | Should -Be "- c1`n- c2`n- c3"
        @($r.DocIds) | Should -Be @('d1', 'd2')
        @($r.Facts).Count | Should -Be 3
        $r.Facts[0].doc_id | Should -Be 'd1'
        $r.Facts[0].claim | Should -Be 'c1'
    }

    It 'skips non-hashtable facts' {
        $entry = @{ facts = @('notahash', @{ claim = 'keep' }) }
        $r = ConvertTo-EntityExtractionWorkItem -NodeId 'n1' -Entry $entry -Resolution $null
        $r.FactsText | Should -Be '- keep'
    }

    It 'includes a claim with no doc_id but adds no doc id or fact pair' {
        $entry = @{ facts = @(@{ claim = 'only-claim' }) }
        $r = ConvertTo-EntityExtractionWorkItem -NodeId 'n1' -Entry $entry -Resolution $null
        $r.FactsText | Should -Be '- only-claim'
        @($r.DocIds).Count | Should -Be 0
        @($r.Facts).Count | Should -Be 0
    }

    It 'drops facts whose doc_id is not selectable when a Resolution is given' {
        $entry = @{ facts = @(
            @{ doc_id = 'dropdoc'; claim = 'gone' },
            @{ doc_id = 'keepdoc'; claim = 'stays' }
        ) }
        $r = ConvertTo-EntityExtractionWorkItem -NodeId 'n1' -Entry $entry -Resolution ([pscustomobject]@{})
        $r.FactsText | Should -Be '- stays'
        @($r.DocIds) | Should -Be @('keepdoc')
    }
}

Describe 'Get-EntityVectorIndex' {
    It 'reports a missing file via Problem and empty vectors' {
        $idx = Get-EntityVectorIndex -Path (Join-Path $TestDrive 'missing.json') -Entities @()
        $idx.Problem | Should -Be 'entity_embeddings.json not found'
        $idx.Vectors.Count | Should -Be 0
    }

    It 'loads eligible name vectors (v1 flat + v2 object), records model, keyed by id' {
        $store = [ordered]@{
            model   = 'all-MiniLM-L6-v2'
            vectors = [ordered]@{
                'ent-1' = @(0.1, 0.2, 0.3)
                'ent-2' = @{ name_vector = @(0.4, 0.5) }
            }
        }
        $p = Join-Path $TestDrive 'emb.json'
        $store | ConvertTo-Json -Depth 6 | Set-Content -Path $p -Encoding utf8
        $ents = @([pscustomobject]@{ id = 'ent-1' }, [pscustomobject]@{ id = 'ent-2' })
        $idx = Get-EntityVectorIndex -Path $p -Entities $ents
        $idx.Model | Should -Be 'all-MiniLM-L6-v2'
        $idx.Vectors.Count | Should -Be 2
        $idx.Vectors['ent-1'].Length | Should -Be 3
        $idx.Vectors['ent-2'].Length | Should -Be 2
        $idx.Problem | Should -BeNullOrEmpty
    }

    It 'skips vectors whose id is not in the eligible set' {
        $store = [ordered]@{
            model   = 'm'
            vectors = [ordered]@{ 'ent-1' = @(0.1); 'orphan' = @(0.9) }
        }
        $p = Join-Path $TestDrive 'emb2.json'
        $store | ConvertTo-Json -Depth 6 | Set-Content -Path $p -Encoding utf8
        $ents = @([pscustomobject]@{ id = 'ent-1' })
        $idx = Get-EntityVectorIndex -Path $p -Entities $ents -WarningAction SilentlyContinue
        $idx.Vectors.Count | Should -Be 1
        $idx.Vectors.ContainsKey('ent-1') | Should -BeTrue
    }

    It 'sets Problem when the store has no vectors field' {
        $p = Join-Path $TestDrive 'emb3.json'
        [ordered]@{ model = 'm' } | ConvertTo-Json | Set-Content -Path $p -Encoding utf8
        $idx = Get-EntityVectorIndex -Path $p -Entities @()
        $idx.Problem | Should -Be 'entity_embeddings.json has no entity vectors'
    }
}

Describe 'Get-EntityVectorEligibleSet' {
    It 'returns an empty HashSet (never $null) when no entity is eligible (t/4450 warning path)' {
        # Regression guard: a bare `return $eligible` enumerates the set, so an empty result
        # reached the caller as $null and the skipped-vector WARN became a null-method error.
        function Test-EntityVectorEligible { param($Entity) $false }
        $r = Get-EntityVectorEligibleSet -Entities @([pscustomobject]@{ id = 'a' }, [pscustomobject]@{ id = 'b' })
        $null -ne $r | Should -BeTrue
        $r.GetType().Name | Should -BeExactly 'HashSet`1'
        $r.Count | Should -Be 0
        $r.Contains('a') | Should -BeFalse
    }

    It 'returns the eligible ids as an ordinal HashSet' {
        function Test-EntityVectorEligible { param($Entity) $Entity.id -ne 'skip' }
        $r = Get-EntityVectorEligibleSet -Entities @([pscustomobject]@{ id = 'keep' }, [pscustomobject]@{ id = 'skip' })
        $r.GetType().Name | Should -BeExactly 'HashSet`1'
        $r.Contains('keep') | Should -BeTrue
        $r.Contains('skip') | Should -BeFalse
    }
}

Describe 'Get-EntityProposalShapeError: the name must occur in its own quote (t/1718)' {
    BeforeAll {
        $script:Pilot = (Get-Content -Raw (Join-Path $PSScriptRoot 'fixtures' 'entity-extraction-pilot-t1718.json') | ConvertFrom-Json).mints
        $script:Types = @('person', 'artifact', 'event', 'legislation', 'institution')
        function script:Reason($m) {
            Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = $m.name; entity_type = $m.entity_type; aliases = @($m.aliases); quote = $m.quote; confidence = 0.8 }) -KnownTypes $script:Types
        }
    }
    It 'the pilot fixture holds the 67 mints, 7 of them CL-labelled wrong' {
        @($script:Pilot).Count | Should -Be 67
        @($script:Pilot | Where-Object { -not $_.cl_precise }).Count | Should -Be 7
    }
    It 'rejects exactly the 5 pilot mints whose name and aliases are not in their quote, and passes the other 62' {
        $rejected = @($script:Pilot | Where-Object { (Reason $_) -eq 'name and aliases do not occur in the quote' } | ForEach-Object { $_.id } | Sort-Object)
        $rejected | Should -Be @('ent-540', 'ent-550', 'ent-561', 'ent-563', 'ent-572')
    }
    It 'catches 3 of the 7 wrong mints (the constructed labels 540, 550, 563); the other 4 wrong ones have names that do occur in their quote (a limit of the rule)' {
        $wrong = @($script:Pilot | Where-Object { -not $_.cl_precise })
        @($wrong | Where-Object { (Reason $_) }).Count | Should -Be 3
        @($wrong | Where-Object { -not (Reason $_) } | ForEach-Object { $_.id } | Sort-Object) | Should -Be @('ent-538', 'ent-556', 'ent-584', 'ent-588')
    }
    It 'costs 2 right mints (561, 572): the rule is literal, an abbreviated or reordered form in the quote does not pass' {
        $falsePos = @($script:Pilot | Where-Object { $_.cl_precise -and (Reason $_) } | ForEach-Object { $_.id } | Sort-Object)
        $falsePos | Should -Be @('ent-561', 'ent-572')
    }
    It 'blank aliases never rescue a name that is not in the quote (the empty-label guard)' {
        (Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = 'Constructed Label'; entity_type = 'artifact'; aliases = @('', '  '); quote = 'something else entirely'; confidence = 0.9 }) -KnownTypes $script:Types) | Should -Be 'name and aliases do not occur in the quote'
    }
    It 'a proposal with no quote property, or an empty quote, is rejected with the not-in-the-quote reason (the name is not taken as its own quote)' {
        (Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = 'Codex'; entity_type = 'artifact'; aliases = @(); confidence = 0.9 }) -KnownTypes $script:Types) | Should -Be 'name and aliases do not occur in the quote'
        (Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = 'Codex'; entity_type = 'artifact'; aliases = @(); quote = ''; confidence = 0.9 }) -KnownTypes $script:Types) | Should -Be 'name and aliases do not occur in the quote'
        (Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = 'Codex'; entity_type = 'artifact'; aliases = @(); quote = $null; confidence = 0.9 }) -KnownTypes $script:Types) | Should -Be 'name and aliases do not occur in the quote'
    }
    It 'matches case-insensitively, across whitespace runs, NFC, and through an alias' {
        $p = { param($name, $quote, $aliases = @()) Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = $name; entity_type = 'artifact'; aliases = $aliases; quote = $quote; confidence = 0.9 }) -KnownTypes $script:Types }
        (& $p 'GPT-4' 'Tested on  gpt-4  here.') | Should -BeNullOrEmpty
        (& $p 'Compute Governance' "the Compute`n   Governance act") | Should -BeNullOrEmpty
        (& $p '  Compute   Governance ' 'the compute governance act') | Should -BeNullOrEmpty
        (& $p 'Caf' "the caf`u{0065}`u{0301} menu" @('Café')) | Should -BeNullOrEmpty
        (& $p "Cafe`u{0301}" "the caf`u{00E9} menu") | Should -BeNullOrEmpty      # decomposed label, precomposed quote
        (& $p "Caf`u{00E9}" "the cafe`u{0301} menu") | Should -BeNullOrEmpty      # precomposed label, decomposed quote
        (& $p 'OpenAI Codex' 'Codex wrote it' @('Codex')) | Should -BeNullOrEmpty
        (& $p 'OpenAI Codex' 'Codex wrote it') | Should -Be 'name and aliases do not occur in the quote'
        (& $p 'Codex' '') | Should -Be 'name and aliases do not occur in the quote'
    }
}

Describe 'single-token person names are rejected (t/1718, TL ruling t/1718#14)' {
    BeforeAll {
        $script:Persons = (Get-Content -Raw (Join-Path $PSScriptRoot 'fixtures' 'entity-extraction-stepA-persons-t1718.json') | ConvertFrom-Json).persons
        $script:Types = @('person', 'artifact', 'event', 'legislation', 'institution')
        function script:PReason($name, $quote, $type = 'person', $aliases = @()) {
            Get-EntityProposalShapeError -Proposal ([pscustomobject]@{ name = $name; entity_type = $type; aliases = $aliases; quote = $quote; confidence = 0.8 }) -KnownTypes $script:Types
        }
    }
    It 'the fixture holds step A''s 58 person mints, 16 of them CL''s bare surnames' {
        @($script:Persons).Count | Should -Be 58
        @($script:Persons | Where-Object { $_.cl_single_token_16 }).Count | Should -Be 16
    }
    It 'rejects exactly CL''s 16 bare surnames (Favaro, Clark, ... Hadfield-Menell ... Myrzakhan) and accepts the other 42 persons' {
        $rej = @($script:Persons | Where-Object { (PReason $_.name $_.quote 'person' @($_.aliases)) -eq 'single-token person name' } | ForEach-Object { $_.name } | Sort-Object)
        $want = @($script:Persons | Where-Object { $_.cl_single_token_16 } | ForEach-Object { $_.name } | Sort-Object)
        $rej | Should -Be $want
        @($script:Persons | Where-Object { -not $_.cl_single_token_16 -and (PReason $_.name $_.quote 'person' @($_.aliases)) }).Count | Should -Be 0
    }
    It 'a two-token name passes, a one-token name of another type passes, a hyphenated surname alone is one token' {
        PReason 'Jack Clark' 'Jack Clark said so' | Should -BeNullOrEmpty
        PReason 'Claude' 'Claude is a model' 'artifact' | Should -BeNullOrEmpty
        PReason 'Hadfield-Menell' 'Hadfield-Menell et al.' | Should -Be 'single-token person name'
        PReason '  Clark ' 'Clark said so' | Should -Be 'single-token person name'
    }
}

Describe 'ConvertTo-EntityMatchKey ignores punctuation as well as case and whitespace (t/1718, TL ruling t/1718#14)' {
    It 'matches the names CL found as exact duplicates' -ForEach @(
        @{ A = 'Thaler v. Vidal'; B = 'Thaler v Vidal' }
        @{ A = 'Kadrey v. Meta Platforms, Inc.'; B = 'Kadrey v Meta Platforms Inc' }
        @{ A = 'Kimi-K2'; B = 'Kimi K2' }
        @{ A = '  THALER   v.  vidal '; B = 'thaler v vidal' }
        @{ A = 'Claude Opus 4.6'; B = 'claude opus 4.6' }
    ) {
        (ConvertTo-EntityMatchKey $A) | Should -Be (ConvertTo-EntityMatchKey $B)
    }
    It 'a slash is a separator like a hyphen (AI/ML = AI ML), and leading or trailing punctuation leaves no stray space' {
        (ConvertTo-EntityMatchKey 'AI/ML') | Should -Be (ConvertTo-EntityMatchKey 'AI ML')
        (ConvertTo-EntityMatchKey ' - Meta') | Should -Be 'meta'
        (ConvertTo-EntityMatchKey '(Meta) -') | Should -Be 'meta'
    }
    It 'keeps distinct names distinct' -ForEach @(
        @{ A = 'Claude Opus 4.5'; B = 'Claude Opus 4' }
        @{ A = 'Claude Opus 4.5'; B = 'Claude Opus 45' }
        @{ A = 'C++'; B = 'C#' }
        @{ A = 'C++'; B = 'C' }
        @{ A = 'GPT-4'; B = 'GPT4' }
        @{ A = 'AT&T'; B = 'AT T' }
        @{ A = 'Field v. Google'; B = 'Google v. Oracle' }
    ) {
        (ConvertTo-EntityMatchKey $A) | Should -Not -Be (ConvertTo-EntityMatchKey $B)
    }
    It 'resolves a proposal to the existing entity through the exact-match step (Thaler v. Vidal -> ent-335) and not to a different case' {
        $idx = @{}
        Add-EntityMatch -Index $idx -Text 'Thaler v Vidal' -Kind 'entity' -Id 'ent-335' -Label 'Thaler v Vidal'
        $hit = Find-EntityExactMatch -MatchIndex $idx -NormName (ConvertTo-EntityMatchKey 'Thaler v. Vidal') -NormAliases @()
        $hit.Id | Should -Be 'ent-335'
        Find-EntityExactMatch -MatchIndex $idx -NormName (ConvertTo-EntityMatchKey 'Thaler v. Vidal II') -NormAliases @() | Should -BeNullOrEmpty
    }
}
