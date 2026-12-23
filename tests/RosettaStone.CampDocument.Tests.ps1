# Tag: unit (t/2075 step 4: the platform's write boundary; PA t/1948#22, t/2075#31)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Get-RSCampDocumentPath / Save-RSCampDocument on a non-AI pack: the one path from the context, the canonical bytes (held equal to
    scripts/json-canonical.mjs), the refusals, and the wrapper's use of them.
#>

BeforeAll {
    $script:Repo = Join-Path $PSScriptRoot '..'
    Import-Module (Join-Path $script:Repo 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Utf8 = [System.Text.UTF8Encoding]::new($false)

    function script:New-Pack {
        $root = Join-Path $TestDrive "pack-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
        Copy-Item (Join-Path $script:Repo 'lib' 'topic' '__fixtures__' 'two-pack' 'pack-a') $root -Recurse
        $manifest = Get-Content -Raw (Join-Path $root 'topic.json') | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
        [pscustomobject]@{ Root = $root; Context = New-RSTopicContext -Manifest $manifest -DataRoot $root -PackRoot $root }
    }

    # Em dash, non-breaking hyphen, section mark, CJK, an astral character, control characters, and number forms.
    $script:Doc = @'
{ "last_modified": "2026-12-16T12:00:00Z", "nodes": [ { "id": "stw-beliefs-001", "label": "Café — ‑ § 中 🙂", "text": "a\tb\nc\u0001 \"q\" \\ / <>&", "w": 1.0, "n": 1e21, "f": 0.1, "big": 9007199254740993, "empty": [], "one": [ "x" ], "nil": null, "o": {} } ] }
'@
}

Describe 'Get-RSCampDocumentPath (t/2075 step 4)' -Tag 'unit' {
    It 'gives the camp''s own file name from the manifest, and the situations file for the situations bucket' {
        $p = script:New-Pack
        Get-RSCampDocumentPath -TopicContext $p.Context -Bucket steward | Should -BeLike '*taxonomy*data*steward-camp.json'
        Get-RSCampDocumentPath -TopicContext $p.Context -Bucket situations | Should -BeLike '*taxonomy*data*situations.json'
    }

    It 'refuses a bucket the manifest does not name' {
        $p = script:New-Pack
        { Get-RSCampDocumentPath -TopicContext $p.Context -Bucket accelerationist } | Should -Throw '*names no file for the bucket*'
    }

    It 'accepts an ExpectedPath that is the same file and refuses a different one, naming both' {
        $p = script:New-Pack
        $same = Join-Path $p.Root 'taxonomy' 'data' 'steward-camp.json'
        Get-RSCampDocumentPath -TopicContext $p.Context -Bucket steward -ExpectedPath $same | Should -Not -BeNullOrEmpty
        $other = Join-Path $TestDrive 'elsewhere' 'steward-camp.json'
        { Get-RSCampDocumentPath -TopicContext $p.Context -Bucket steward -ExpectedPath $other } | Should -Throw "*different files*$other*"
    }
}

Describe 'Save-RSCampDocument (t/2075 step 4)' -Tag 'unit' {
    It 'writes the same bytes as scripts/json-canonical.mjs, non-ASCII and number forms included' {
        $p = script:New-Pack
        $doc = ConvertFrom-Json -InputObject $script:Doc -AsHashtable
        $written = Save-RSCampDocument -TopicContext $p.Context -Bucket steward -Document $doc
        $written | Should -BeLike '*steward-camp.json'

        # The other definition of the bytes, on the same input, under a name its registry knows.
        $carrier = Join-Path $TestDrive 'carrier.json'
        [System.IO.File]::WriteAllText($carrier, (ConvertTo-Json -InputObject $doc -Depth 100 -Compress), $script:Utf8)
        $corpus = Join-Path $TestDrive 'accelerationist.json'
        $null = & node (Join-Path $script:Repo 'scripts' 'json-canonical.mjs') --in $carrier --out $corpus
        $LASTEXITCODE | Should -Be 0

        [System.Convert]::ToBase64String([System.IO.File]::ReadAllBytes($written)) | Should -BeExactly ([System.Convert]::ToBase64String([System.IO.File]::ReadAllBytes($corpus)))
        $text = [System.IO.File]::ReadAllText($written, $script:Utf8)
        $text | Should -BeLike '*Café — ‑ § 中 🙂*'
        $text | Should -Match '"w": 1,'
        [System.IO.File]::ReadAllBytes($written)[0] | Should -Be ([byte][char]'{')
    }

    It 'writes the situations file for the situations bucket' {
        $p = script:New-Pack
        $written = Save-RSCampDocument -TopicContext $p.Context -Bucket situations -Document @{ nodes = @() }
        $written | Should -BeLike '*situations.json'
        [System.IO.File]::ReadAllText($written) | Should -BeExactly "{`n  `"nodes`": []`n}`n"
    }

    It 'refuses a context that is invalid for writes, and writes nothing' {
        $p = script:New-Pack
        $bad = New-RSTopicContext -Manifest $p.Context.Manifest -DataRoot $p.Root -PackRoot $p.Root -ValidityProblem 'the pack manifest is broken'
        $file = Join-Path $p.Root 'taxonomy' 'data' 'steward-camp.json'
        $before = [System.IO.File]::ReadAllText($file)
        { Save-RSCampDocument -TopicContext $bad -Bucket steward -Document @{ nodes = @() } } | Should -Throw '*a write is refused*'
        [System.IO.File]::ReadAllText($file) | Should -BeExactly $before
    }

    It 'refuses without node, with no ConvertTo-Json fallback' {
        $p = script:New-Pack
        $file = Join-Path $p.Root 'taxonomy' 'data' 'steward-camp.json'
        $before = [System.IO.File]::ReadAllText($file)
        Mock -ModuleName RosettaStone Get-Command { } -ParameterFilter { $Name -eq 'node' }
        { Save-RSCampDocument -TopicContext $p.Context -Bucket steward -Document @{ nodes = @() } } | Should -Throw '*node is not on PATH*'
        [System.IO.File]::ReadAllText($file) | Should -BeExactly $before
    }
}

Describe 'Invoke-ProposalApply uses the platform path and writer (t/2075 step 4)' -Tag 'unit' {
    BeforeAll {
        . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
        $script:IsoRoot = Enter-IsolatedDataRoot
        Import-Module (Join-Path $script:Repo 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        Assert-DataRootIsolated -Root $script:IsoRoot
        $script:Tax = Join-Path $script:IsoRoot 'taxonomy' 'Origin'
        New-Item -ItemType Directory -Path $script:Tax -Force | Out-Null
        $script:File = Join-Path $script:Tax 'accelerationist.json'
        $script:Start = '{ "last_modified": "2026-01-01", "nodes": [ { "id": "acc-beliefs-001", "category": "Beliefs", "label": "Root", "description": "d", "parent_id": null, "children": [], "situation_refs": [] } ] }'
        $script:Relabel = { InModuleScope AITriad { Invoke-ProposalApply -Proposal ([pscustomobject]@{ action = 'RELABEL'; pov = 'accelerationist'; target_node_id = 'acc-beliefs-001'; label = 'Renamed'; description = 'e' }) -WarningAction SilentlyContinue } }
    }
    AfterAll {
        Remove-Module AITriad -Force -ErrorAction SilentlyContinue
        Exit-IsolatedDataRoot
    }
    BeforeEach {
        [System.IO.File]::WriteAllText($script:File, $script:Start)
        Mock -ModuleName AITriad Set-NodeAphorism { }
    }

    It 'asserts the data-tree guard on the very path it writes, before writing' {
        $global:RsGuard = @()
        Mock -ModuleName AITriad Assert-DataWriteAllowed { $global:RsGuard += , @($Path, [System.IO.File]::ReadAllText($Path)) }
        (& $script:Relabel).Success | Should -BeTrue
        $global:RsGuard.Count | Should -Be 1
        (Resolve-Path -LiteralPath $global:RsGuard[0][0]).Path | Should -Be (Resolve-Path -LiteralPath $script:File).Path
        $global:RsGuard[0][1] | Should -BeExactly $script:Start -Because 'the guard runs before the write'
        [System.IO.File]::ReadAllText($script:File) | Should -BeLike '*Renamed*'
        Remove-Variable RsGuard -Scope Global
    }

    It 'writes nothing when the guard refuses' {
        Mock -ModuleName AITriad Assert-DataWriteAllowed { throw 'guard says no' }
        $r = & $script:Relabel
        $r.Success | Should -BeFalse
        $r.Error | Should -BeLike '*guard says no*'
        [System.IO.File]::ReadAllText($script:File) | Should -BeExactly $script:Start
    }

    It 'refuses, and writes nothing, when the data configuration names another taxonomy folder than the topic' {
        $other = Join-Path $TestDrive 'other-tax'
        New-Item -ItemType Directory -Path $other -Force | Out-Null
        [System.IO.File]::WriteAllText((Join-Path $other 'accelerationist.json'), $script:Start)
        Mock -ModuleName AITriad Get-TaxonomyDir { $other }
        $r = & $script:Relabel
        $r.Success | Should -BeFalse
        $r.Error | Should -BeLike '*different files*'
        [System.IO.File]::ReadAllText($script:File) | Should -BeExactly $script:Start
        [System.IO.File]::ReadAllText((Join-Path $other 'accelerationist.json')) | Should -BeExactly $script:Start
    }

    It 'returns a failure, not a property error, when the platform apply returns nothing (p/374#373)' {
        # A function in the wrapper's own scope shadows the module command the qualified call would reach.
        $r = InModuleScope AITriad {
            function RosettaStone\Invoke-RSProposalApply { param($TopicContext, $Proposal, $Document, $Now, $ValidatePovTags, $Aphorism, $NewSituationNode) }
            Invoke-ProposalApply -Proposal ([pscustomobject]@{ action = 'RELABEL'; pov = 'accelerationist'; target_node_id = 'acc-beliefs-001'; label = 'x' }) -WarningAction SilentlyContinue
        }
        $r.Success | Should -BeFalse
        $r.Error | Should -BeLike '*returned no result*'
        [System.IO.File]::ReadAllText($script:File) | Should -BeExactly $script:Start
    }
}
