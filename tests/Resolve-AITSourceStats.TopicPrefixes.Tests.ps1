# Tag: unit (t/1973 slice 24)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Resolve-AITSourceStats, ConvertTo-AITSourceClaimsByPov and Get-Situation count per camp of the ACTIVE topic by its manifest id prefixes, and keep their fixed AI-named
    output properties (PA ruling t/1973#47 item 2: the public output does not change).
#>

BeforeAll {
    . (Join-Path $PSScriptRoot 'DataRootIsolation.Helpers.ps1')
    $script:IsoRoot = Enter-IsolatedDataRoot
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    Assert-DataRootIsolated -Root $script:IsoRoot
}

AfterAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Exit-IsolatedDataRoot
}

Describe 'per-camp counts follow the topic manifest (t/1973 slice 24)' -Tag 'unit' {
    Context 'the built-in AI pack: output unchanged' {
        It 'counts acc-/saf-/skp-/sit- ids into the four fixed properties' {
            InModuleScope AITriad {
                $summary = [pscustomobject]@{ factual_claims = @(
                    [pscustomobject]@{ linked_taxonomy_nodes = @('acc-beliefs-001', 'acc-beliefs-002', 'sit-001') }
                    [pscustomobject]@{ linked_taxonomy_nodes = @('skp-beliefs-001', 'zzz-1') }
                    [pscustomobject]@{ claim = 'no links' } ) }
                $r = Resolve-AITSourceStats -Meta ([pscustomobject]@{ id = 'd' }) -Summary $summary
                $r.ClaimsByPov.Accelerationist | Should -Be 2
                $r.ClaimsByPov.Safetyist | Should -Be 0
                $r.ClaimsByPov.Skeptic | Should -Be 1
                $r.ClaimsByPov.Situations | Should -Be 1
                @($r.ClaimsByPov.PSObject.Properties.Name) -join ',' | Should -BeExactly 'Accelerationist,Safetyist,Skeptic,Situations'
            }
        }
    }
    Context 'a topic with the same camp keys and different id prefixes' {
        BeforeAll {
            Mock Get-TopicNodePrefixMap -ModuleName AITriad {
                @{ PovByGlob = [ordered]@{ 'xa-*' = 'accelerationist'; 'xs-*' = 'safetyist'; 'xk-*' = 'skeptic'; 'pl-*' = 'situations' }
                   PrefixByPov = @{ accelerationist = 'xa-'; safetyist = 'xs-'; skeptic = 'xk-' }
                   CampKeys = @('accelerationist', 'safetyist', 'skeptic'); CampPrefixes = @('xa', 'xs', 'xk') }
            }
        }
        It 'counts by the manifest prefixes: the old acc- ids no longer count, the new xa- ids do' {
            InModuleScope AITriad {
                $summary = [pscustomobject]@{ factual_claims = @(
                    [pscustomobject]@{ linked_taxonomy_nodes = @('xa-beliefs-001', 'acc-beliefs-002', 'xs-beliefs-001', 'pl-001') } ) }
                $r = Resolve-AITSourceStats -Meta ([pscustomobject]@{ id = 'd' }) -Summary $summary
                $r.ClaimsByPov.Accelerationist | Should -Be 1
                $r.ClaimsByPov.Safetyist | Should -Be 1
                $r.ClaimsByPov.Skeptic | Should -Be 0
                $r.ClaimsByPov.Situations | Should -Be 1
            }
        }
        It 'Get-Situation fills AccEvidence/SafEvidence/SkpEvidence from the manifest prefixes' {
            $tax = Join-Path $TestDrive 'taxonomy/Origin'
            New-Item -ItemType Directory -Path $tax -Force | Out-Null
            @{ nodes = @(@{ id = 'pl-001'; label = 'One'; linked_nodes = @('xa-1', 'xa-2', 'xk-1', 'acc-9') }) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $tax 'situations.json')
            $r = Get-Situation -RepoRoot $TestDrive -WarningAction SilentlyContinue
            $r.AccEvidence | Should -Be 2
            $r.SafEvidence | Should -Be 0
            $r.SkpEvidence | Should -Be 1
        }
    }
    Context 'a topic with other camp keys' {
        It 'has no property for a camp the fixed output does not name (and does not throw)' {
            Mock Get-TopicNodePrefixMap -ModuleName AITriad {
                @{ PovByGlob = [ordered]@{ 'rd-*' = 'red'; 'bl-*' = 'blue'; 'sit-*' = 'situations' }
                   PrefixByPov = @{ red = 'rd-'; blue = 'bl-' }; CampKeys = @('red', 'blue'); CampPrefixes = @('rd', 'bl') }
            }
            InModuleScope AITriad {
                $summary = [pscustomobject]@{ factual_claims = @([pscustomobject]@{ linked_taxonomy_nodes = @('rd-1', 'bl-1', 'sit-1') }) }
                $r = Resolve-AITSourceStats -Meta ([pscustomobject]@{ id = 'd' }) -Summary $summary
                $r.ClaimsByPov.Accelerationist | Should -Be 0
                $r.ClaimsByPov.Situations | Should -Be 1
            }
        }
    }
}
