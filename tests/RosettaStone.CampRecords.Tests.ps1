# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# PowerShell's twin of lib/topic/campRecords.ts and the loader's built-in compat fallback (t/2773): one test per form, one with both present.

BeforeAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Dir = Join-Path $PSScriptRoot '..' 'lib' 'topic'
    $script:Load = { param($Name) Get-Content -Raw -LiteralPath (Join-Path $script:Dir $Name) -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50 }
    $script:Builtin = & $script:Load 'builtin-ai-manifest.json'
    $script:AiToday = & $script:Load '__fixtures__/ai-pack-topic.json'   # the AI pack's manifest as it is today: no compat entry
    $script:Plain = { $m = & $script:Load 'builtin-ai-manifest.json'; $m.Remove('compat'); $m['topic']['id'] = 'other-topic'; $m }
}

Describe 'Read-RSCampRecord / Write-RSCampRecord (t/2773)' -Tag 'unit' {
    Context 'organization.pov_alignment_derived with the AI pack entry (acc/saf/skp)' {
        It 'reads the listed names' {
            $R = Read-RSCampRecord -Manifest $script:Builtin -RecordId organization.pov_alignment_derived -Record @{ acc = 3; saf = 4; skp = 5; provenance = 'x' }
            $R.Form | Should -Be 'listed'; $R.Values['accelerationist'] | Should -Be 3; $R.Values['skeptic'] | Should -Be 5; $R.BothForms | Should -BeFalse
        }
        It 'falls back to the camp map when no listed name is present' {
            $R = Read-RSCampRecord -Manifest $script:Builtin -RecordId organization.pov_alignment_derived -Record @{ camps = @{ safetyist = 2 } }
            $R.Form | Should -Be 'camp-map'; $R.Values['safetyist'] | Should -Be 2
        }
        It 'reads the listed names and reports both forms when both are present' {
            $R = Read-RSCampRecord -Manifest $script:Builtin -RecordId organization.pov_alignment_derived -Record @{ acc = 3; camps = @{ accelerationist = 9 } }
            $R.Form | Should -Be 'listed'; $R.Values['accelerationist'] | Should -Be 3; $R.BothForms | Should -BeTrue
        }
        It 'writes the listed names, keeps provenance, never mutates the input' {
            $In = @{ acc = 1; provenance = 'p' }
            $Out = Write-RSCampRecord -Manifest $script:Builtin -RecordId organization.pov_alignment_derived -Record $In -Values @{ accelerationist = 7; safetyist = 8 }
            $Out['acc'] | Should -Be 7; $Out['saf'] | Should -Be 8; $Out['provenance'] | Should -Be 'p'; $Out.Contains('camps') | Should -BeFalse
            $In['acc'] | Should -Be 1; $In.Contains('saf') | Should -BeFalse
        }
    }

    Context 'a pack without an entry (the camp map)' {
        It 'reads the camp map' {
            $R = Read-RSCampRecord -Manifest (& $script:Plain) -RecordId organization.pov_alignment_derived -Record @{ camps = @{ accelerationist = 3 }; provenance = 'x' }
            $R.Form | Should -Be 'camp-map'; $R.Values['accelerationist'] | Should -Be 3
        }
        It 'does not read the AI names without an entry' {
            $R = Read-RSCampRecord -Manifest (& $script:Plain) -RecordId organization.pov_alignment_derived -Record @{ acc = 3 }
            $R.Form | Should -Be 'none'
        }
        It 'writes the camp map one level down and keeps provenance' {
            $Out = Write-RSCampRecord -Manifest (& $script:Plain) -RecordId organization.pov_alignment_derived -Record @{ provenance = 'p' } -Values @{ accelerationist = 7 }
            $Out['camps']['accelerationist'] | Should -Be 7; $Out['provenance'] | Should -Be 'p'
        }
        It 'a camp key outside the manifest is ignored and reported' {
            $R = Read-RSCampRecord -Manifest (& $script:Plain) -RecordId organization.pov_alignment_derived -Record @{ camps = @{ accelerationist = 3; nope = 1 } }
            $R.IgnoredKeys | Should -Contain 'nope'; $R.Values.Contains('nope') | Should -BeFalse
        }
        It 'node.steelman_vulnerability: the object itself is the camp map' {
            $Out = Write-RSCampRecord -Manifest (& $script:Plain) -RecordId node.steelman_vulnerability -Record @{ safetyist = 'a' } -Values @{ accelerationist = 'b' }
            $Out['accelerationist'] | Should -Be 'b'; $Out['safetyist'] | Should -Be 'a'
        }
        It 'summary.unmapped_concept: the camp map is under interpretations' {
            $Out = Write-RSCampRecord -Manifest (& $script:Plain) -RecordId summary.unmapped_concept -Record @{ label = 'L' } -Values @{ skeptic = 't' }
            $Out['interpretations']['skeptic'] | Should -Be 't'; $Out['label'] | Should -Be 'L'
        }
    }

    Context 'the built-in AI compat fallback' {
        BeforeEach { InModuleScope RosettaStone { $script:RSCompatFallbackWarned.Clear() } }
        It "the AI pack's manifest as it is today (no compat) reads acc/saf/skp, with one WARN per data root" {
            $W = $null
            $R1 = Read-RSCampRecord -Manifest $script:AiToday -RecordId organization.pov_alignment_derived -Record @{ acc = 3 } -DataRoot 'D:/one' -WarningVariable W -WarningAction SilentlyContinue
            $R2 = Read-RSCampRecord -Manifest $script:AiToday -RecordId organization.pov_alignment_derived -Record @{ saf = 4 } -DataRoot 'D:/one' -WarningVariable W2 -WarningAction SilentlyContinue
            $R1.Values['accelerationist'] | Should -Be 3; $R2.Values['safetyist'] | Should -Be 4
            @($W).Count | Should -Be 1; "$($W[0])" | Should -BeLike '*PACK_CONTENT_FALLBACK kind=compat topic=*'
            @($W2).Count | Should -Be 0
            $null = Read-RSCampRecord -Manifest $script:AiToday -RecordId organization.pov_alignment_derived -Record @{ acc = 3 } -DataRoot 'D:/two' -WarningVariable W3 -WarningAction SilentlyContinue
            @($W3).Count | Should -Be 1
        }
        It 'the same manifest with another topic id reads the camp map only, with no WARN' {
            $M = & $script:Load '__fixtures__/ai-pack-topic.json'; $M['topic']['id'] = 'other-topic'
            $W = $null
            $R = Read-RSCampRecord -Manifest $M -RecordId organization.pov_alignment_derived -Record @{ acc = 3 } -DataRoot 'D:/x' -WarningVariable W -WarningAction SilentlyContinue
            $R.Form | Should -Be 'none'; @($W).Count | Should -Be 0
        }
        It 'a manifest of the AI topic with other camp keys never gets the fallback' {
            $M = & $script:Load '__fixtures__/ai-pack-topic.json'; $M['camps'] = @($M['camps'][0..1])
            $W = $null
            $R = Read-RSCampRecord -Manifest $M -RecordId organization.pov_alignment_derived -Record @{ acc = 3 } -WarningVariable W -WarningAction SilentlyContinue
            $R.Form | Should -Be 'none'; @($W).Count | Should -Be 0
        }
        It 'a pack with its own entry is read as written, with no WARN' {
            $M = & $script:Load '__fixtures__/ai-pack-topic.json'
            $M['compat'] = @{ campFields = @{ 'organization.pov_alignment_derived' = [ordered]@{ accelerationist = 'A'; safetyist = 'S'; skeptic = 'K' } } }
            $W = $null
            $R = Read-RSCampRecord -Manifest $M -RecordId organization.pov_alignment_derived -Record @{ A = 1; acc = 9 } -WarningVariable W -WarningAction SilentlyContinue
            $R.Values['accelerationist'] | Should -Be 1; @($W).Count | Should -Be 0
        }
        It 'a record id the entry does not list reads the camp map only (no error)' {
            $M = & $script:Load '__fixtures__/ai-pack-topic.json'
            $M['compat'] = @{ campFields = @{ 'node.steelman_vulnerability' = [ordered]@{ accelerationist = 'A'; safetyist = 'S'; skeptic = 'K' } } }
            $R = Read-RSCampRecord -Manifest $M -RecordId organization.pov_alignment_derived -Record @{ acc = 3; camps = @{ safetyist = 2 } }
            $R.Form | Should -Be 'camp-map'; $R.Values['safetyist'] | Should -Be 2
        }
    }
}
