# Tag: entities (t/587)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# Characterization tests (t/587): pin the current behaviour of the EntitySourceAttribution.ps1 functions that are being
# split to CC <= 10, so a behaviour-preserving refactor can show it changed nothing. These pass on the pre-refactor file.

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    # Calls Add-AttributionKeyPointParts in module scope and returns the parts it appended, as a plain string array.
    function script:KeyPointParts($Summary) {
        InModuleScope AITriad -Parameters @{ S = $Summary } {
            param($S)
            $parts = [System.Collections.Generic.List[string]]::new()
            Add-AttributionKeyPointParts -Summary $S -Parts $parts
            , $parts.ToArray()
        }
    }
}

Describe 'Add-AttributionKeyPointParts' {
    It 'appends nothing when the summary has no pov_summaries property' {
        $r = script:KeyPointParts ([pscustomobject]@{ other = 1 })
        $r.Count | Should -Be 0
    }

    It 'appends nothing when pov_summaries is null' {
        $r = script:KeyPointParts ([pscustomobject]@{ pov_summaries = $null })
        $r.Count | Should -Be 0
    }

    It 'appends nothing when pov_summaries is an empty string' {
        $r = script:KeyPointParts ([pscustomobject]@{ pov_summaries = '' })
        $r.Count | Should -Be 0
    }

    It 'appends point then verbatim for each key point, in order' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                safetyist = [pscustomobject]@{ key_points = @(
                        [pscustomobject]@{ point = 'p1'; verbatim = 'v1' },
                        [pscustomobject]@{ point = 'p2'; verbatim = 'v2' }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('p1', 'v1', 'p2', 'v2')
    }

    It 'walks every POV in property order' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                accelerationist = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'a-point'; verbatim = 'a-verb' }) }
                skeptic         = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 's-point' }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('a-point', 'a-verb', 's-point')
    }

    It 'skips a POV whose value is null' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = $null
                b = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'kept' }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('kept')
    }

    It 'skips a POV whose value has no key_points property' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = [pscustomobject]@{ summary = 'no key points here' }
                b = [pscustomobject]@{ key_points = @([pscustomobject]@{ verbatim = 'only-verbatim' }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('only-verbatim')
    }

    It 'skips a null key point inside the list' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = [pscustomobject]@{ key_points = @($null, [pscustomobject]@{ point = 'after-null' }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('after-null')
    }

    It 'skips a missing, null or empty field but keeps the other one' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = [pscustomobject]@{ key_points = @(
                        [pscustomobject]@{ point = ''; verbatim = 'v-only' },
                        [pscustomobject]@{ point = 'p-only'; verbatim = $null },
                        [pscustomobject]@{ verbatim = 'v-no-point' },
                        [pscustomobject]@{ other = 'ignored' }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('v-only', 'p-only', 'v-no-point')
    }

    It 'treats a single key-point object as a one-item list' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = [pscustomobject]@{ key_points = [pscustomobject]@{ point = 'solo'; verbatim = 'solo-v' } }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('solo', 'solo-v')
    }

    It 'casts a non-string value to its string form' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 42; verbatim = 7 }) }
            }
        }
        $r = script:KeyPointParts $s
        $r | Should -Be @('42', '7')
    }

    It 'appends to the parts already in the list' {
        $s = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                a = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'new' }) }
            }
        }
        $r = InModuleScope AITriad -Parameters @{ S = $s } {
            param($S)
            $parts = [System.Collections.Generic.List[string]]::new()
            $parts.Add('existing')
            Add-AttributionKeyPointParts -Summary $S -Parts $parts
            , $parts.ToArray()
        }
        $r | Should -Be @('existing', 'new')
    }

    It 'is reached by Get-AttributionSummaryText: key-point text first, then the factual claims, joined by newlines' {
        $r = InModuleScope AITriad {
            $summary = [pscustomobject]@{
                pov_summaries  = [pscustomobject]@{
                    a = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'kp-point'; verbatim = 'kp-verbatim' }) }
                }
                factual_claims = @([pscustomobject]@{ claim = 'a claim' })
            }
            Get-AttributionSummaryText -Summary $summary
        }
        $r | Should -Be "kp-point`nkp-verbatim`na claim"
    }

    It 'feeds the summary-mention recall step of Get-EntitySourceAttribution' {
        $r = InModuleScope AITriad {
            $summary = [pscustomobject]@{ pov_summaries = [pscustomobject]@{
                    a = [pscustomobject]@{ key_points = @([pscustomobject]@{ point = 'Acme Robotics shipped a new model'; verbatim = 'Acme Robotics said so' }) }
                }
            }
            $text = Get-AttributionSummaryText -Summary $summary
            Get-EntitySourceAttribution -Names @('Acme Robotics') -Quotes @() -Facts @() -CandidateDocs @('doc-s') `
                -GetSnapshotText { param($id) '' } -GetSummaryText { param($id) $text }.GetNewClosure()
        }
        $r.source_refs | Should -Be @('doc-s')
        $r.source_refs_basis['doc-s'] | Should -Be 'summary-mention'
    }
}
