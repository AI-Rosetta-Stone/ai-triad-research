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
    # Calls Test-AttributionLooseMention in module scope and returns its result as-is.
    function script:Loose([string]$TextKey, [string[]]$NameKeys) {
        InModuleScope AITriad -Parameters @{ T = $TextKey; N = $NameKeys } {
            param($T, $N)
            Test-AttributionLooseMention -TextKey $T -NameKeys $N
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

Describe 'Test-AttributionLooseMention' {
    It 'is false for an empty or null text key' {
        script:Loose '' @('open model weights') | Should -BeFalse
        script:Loose $null @('open model weights') | Should -BeFalse
        (script:Loose '' @('open model weights')) | Should -BeOfType ([bool])
    }

    It 'returns a real boolean' {
        (script:Loose 'open model weights' @('open model weights')) | Should -BeOfType ([bool])
        (script:Loose 'nothing here' @('open model weights')) | Should -BeOfType ([bool])
    }

    It 'is false when there are no name keys' {
        script:Loose 'open model weights' @() | Should -BeFalse
    }

    It 'is true when every content token of a name occurs in the text' {
        script:Loose 'policies for open model weights release were debated' @('open model weights') | Should -BeTrue
    }

    It 'is false when one content token of the name is missing' {
        script:Loose 'policies for open weights release were debated' @('open model weights') | Should -BeFalse
    }

    It 'is false for a name with fewer than 2 content tokens' {
        script:Loose 'open model weights' @('open') | Should -BeFalse
        script:Loose 'open model weights' @('') | Should -BeFalse
    }

    It 'ignores tokens of 3 characters or fewer when counting content tokens' {
        # "ai" and "act" are 3 or fewer: only "regulation" counts, so the name has fewer than 2 content tokens.
        script:Loose 'ai act regulation' @('ai act regulation') | Should -BeFalse
    }

    It 'counts a token of exactly 4 characters as content' {
        script:Loose 'open data' @('open data') | Should -BeTrue
    }

    It 'counts a repeated token once, so a name of one distinct token never matches' {
        script:Loose 'data data data' @('data data') | Should -BeFalse
    }

    It 'matches when the tokens sit at the edge of a 6-token window' {
        script:Loose 'open one two three four model' @('open model') | Should -BeTrue
    }

    It 'does not match when the tokens are 7 apart' {
        script:Loose 'open one two three four five model' @('open model') | Should -BeFalse
    }

    It 'finds a window that starts later in the text' {
        script:Loose 'aaa bbb ccc ddd eee fff ggg open model' @('open model') | Should -BeTrue
    }

    It 'matches in either word order' {
        script:Loose 'model then open' @('open model') | Should -BeTrue
    }

    It 'matches singular against plural in both directions' {
        script:Loose 'policies for releases' @('policy release') | Should -BeTrue
        script:Loose 'policy for release' @('policies releases') | Should -BeTrue
    }

    It 'folds es and ies endings' {
        script:Loose 'matches of companies' @('match company') | Should -BeTrue
        script:Loose 'match of company' @('matches companies') | Should -BeTrue
    }

    It 'does not fold a word ending in ss' {
        script:Loose 'glass wall' @('glas wall') | Should -BeFalse
    }

    It 'skips a name that is too short and tries the next one' {
        script:Loose 'open model weights' @('open', 'open model') | Should -BeTrue
    }

    It 'tries the next name when the first does not match' {
        script:Loose 'open model weights' @('closed source', 'open weights') | Should -BeTrue
    }

    It 'is false when no name matches' {
        script:Loose 'open model weights' @('closed source', 'solar panels') | Should -BeFalse
    }

    It 'handles a text shorter than the window' {
        script:Loose 'open model' @('open model') | Should -BeTrue
    }

    It 'handles a text with a single token' {
        script:Loose 'open' @('open model') | Should -BeFalse
    }

    It 'is reached by Get-EntitySourceAttribution as the first recall step (mention-verified-loose)' {
        $r = InModuleScope AITriad {
            Get-EntitySourceAttribution -Names @('Open Model Weights Policy') -Quotes @() -Facts @() -CandidateDocs @('doc-l') `
                -GetSnapshotText { param($id) 'Policies for open model weights release were debated at length.' }
        }
        $r.source_refs | Should -Be @('doc-l')
        $r.source_refs_basis['doc-l'] | Should -Be 'mention-verified-loose'
    }
}
