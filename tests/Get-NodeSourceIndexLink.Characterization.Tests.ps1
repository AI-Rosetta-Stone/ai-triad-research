# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.
#
# Characterization tests (t/587) for the key-point half of Get-NodeSourceIndexLink (Get-NodeSourceIndexKeyPointLink),
# written against the pre-refactor behaviour so a CC <= 10 split can show it changed nothing. Entry point:
# Get-NodeSourceIndexLink. Dot-sources ONLY this one Private file.

#Requires -Module Pester

BeforeAll {
    . "$PSScriptRoot\..\scripts\AITriad\Private\Get-NodeSourceIndexLink.ps1"

    function script:Live { param([string[]]$Ids) $h = [System.Collections.Generic.HashSet[string]]::new(); foreach ($i in $Ids) { [void]$h.Add($i) }; , $h }

    # Key-point links of a summary whose pov_summaries is $Povs, through the entry point.
    function script:KpLinks {
        param($Povs, [string[]]$LiveIds = @('n-1'), $ResolveMap = $null, [string]$SourceId = 'src')
        $summary = [pscustomobject]@{}
        if ($null -ne $Povs) { $summary | Add-Member -NotePropertyName pov_summaries -NotePropertyValue $Povs }
        $live = script:Live $LiveIds
        $all = if ($null -ne $ResolveMap) {
            @(Get-NodeSourceIndexLink -Summary $summary -SourceId $SourceId -Live $live -ResolveMap $ResolveMap)
        } else {
            @(Get-NodeSourceIndexLink -Summary $summary -SourceId $SourceId -Live $live)
        }
        , @($all | Where-Object { $_.field -eq 'key_point' })
    }

    function script:OneKp { param($Kp, [string[]]$LiveIds = @('n-1'))
        script:KpLinks ([pscustomobject]@{ acc = [pscustomobject]@{ key_points = @($Kp) } }) $LiveIds
    }
}

Describe 'Get-NodeSourceIndexKeyPointLink through Get-NodeSourceIndexLink' {
    It 'emits nothing when the summary has no pov_summaries' {
        (script:KpLinks $null).Count | Should -Be 0
    }

    It 'emits nothing when pov_summaries is null or empty' {
        (script:KpLinks ([pscustomobject]@{ x = 1 }) @('n-1')).Count | Should -Be 0
        $s = [pscustomobject]@{ pov_summaries = $null }
        @(Get-NodeSourceIndexLink -Summary $s -SourceId 's' -Live (script:Live @('n-1'))).Count | Should -Be 0
    }

    It 'skips a POV block without key_points' {
        $povs = [pscustomobject]@{
            a = [pscustomobject]@{ summary = 'no key points' }
            c = [pscustomobject]@{ key_points = @([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'V' }) }
        }
        $r = script:KpLinks $povs
        $r.Count | Should -Be 1
        $r[0].quote | Should -BeExactly 'V'
    }

    It 'throws on a null POV block (strict mode: no Properties on null)' {
        $povs = [pscustomobject]@{ b = $null }
        { script:KpLinks $povs } | Should -Throw '*Properties*'
    }

    It 'walks every POV and every key point in order' {
        $povs = [pscustomobject]@{
            a = [pscustomobject]@{ key_points = @(
                    [pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'a1' },
                    [pscustomobject]@{ taxonomy_node_id = 'n-2'; verbatim = 'a2' }) }
            b = [pscustomobject]@{ key_points = @([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'b1' }) }
        }
        $r = script:KpLinks $povs @('n-1', 'n-2')
        ($r | ForEach-Object { "$($_.node):$($_.quote)" }) | Should -Be @('n-1:a1', 'n-2:a2', 'n-1:b1')
    }

    It 'treats a single key-point object as a one-item list' {
        $r = script:KpLinks ([pscustomobject]@{ a = [pscustomobject]@{ key_points = [pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'solo' } } })
        $r.Count | Should -Be 1
        $r[0].quote | Should -BeExactly 'solo'
    }

    It 'skips a key point whose node is not live, missing or empty' {
        $kps = @(
            [pscustomobject]@{ taxonomy_node_id = 'dead'; verbatim = 'x' },
            [pscustomobject]@{ taxonomy_node_id = ''; verbatim = 'x' },
            [pscustomobject]@{ taxonomy_node_id = $null; verbatim = 'x' },
            [pscustomobject]@{ verbatim = 'x' },
            [pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'kept' })
        $r = script:KpLinks ([pscustomobject]@{ a = [pscustomobject]@{ key_points = $kps } })
        $r.Count | Should -Be 1
        $r[0].quote | Should -BeExactly 'kept'
    }

    It 'skips a null key point inside the list' {
        $r = script:KpLinks ([pscustomobject]@{ a = [pscustomobject]@{ key_points = @($null, [pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'after' }) } })
        $r.Count | Should -Be 1
    }

    It 'indexes a link under the survivor when the id is in the resolve map' {
        $map = [System.Collections.Generic.Dictionary[string, string]]::new()
        $map['old-1'] = 'n-1'
        $povs = [pscustomobject]@{ a = [pscustomobject]@{ key_points = @([pscustomobject]@{ taxonomy_node_id = 'old-1'; verbatim = 'via-map' }) } }
        $r = script:KpLinks $povs @('n-1') $map
        $r.Count | Should -Be 1
        $r[0].node | Should -Be 'n-1'
    }

    It 'keeps the written id when it is not in the resolve map' {
        $map = [System.Collections.Generic.Dictionary[string, string]]::new()
        $map['other'] = 'n-9'
        $povs = [pscustomobject]@{ a = [pscustomobject]@{ key_points = @([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'as-written' }) } }
        (script:KpLinks $povs @('n-1') $map)[0].node | Should -Be 'n-1'
    }

    It 'drops a link whose survivor is not live' {
        $map = [System.Collections.Generic.Dictionary[string, string]]::new()
        $map['n-1'] = 'gone'
        $povs = [pscustomobject]@{ a = [pscustomobject]@{ key_points = @([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'v' }) } }
        (script:KpLinks $povs @('n-1') $map).Count | Should -Be 0
    }

    It 'carries source_id, link_source, null positions and the confidence into the payload' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'V'; extraction_confidence = 0.75 })
        $r[0].field | Should -Be 'key_point'
        $r[0].payload.source_id | Should -Be 'src'
        $r[0].payload.link_source | Should -Be 'key_point'
        $r[0].payload.doc_position | Should -BeNullOrEmpty
        $r[0].payload.evidence_level | Should -BeNullOrEmpty
        $r[0].payload.extraction_confidence | Should -Be 0.75
    }

    It 'gives a null extraction_confidence when the key point has none' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'V' })
        $r[0].payload.extraction_confidence | Should -BeNullOrEmpty
    }

    It 'uses an empty quote and the point as the comparison text when there is no verbatim' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; point = 'THE POINT' })
        $r[0].quote | Should -BeExactly 'THE POINT'
        $r[0].payload.quote | Should -BeExactly ''
    }

    It 'uses an empty comparison text when there is neither verbatim nor a string point' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; point = 12 })
        $r[0].quote | Should -BeExactly ''
        $r[0].payload.quote | Should -BeExactly ''
    }

    It 'falls back to the point when the verbatim is whitespace only' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = '   '; point = 'PT' })
        $r[0].quote | Should -BeExactly 'PT'
        $r[0].payload.quote | Should -BeExactly '   '
    }

    It 'keeps a string verbatim as the quote in both places and ignores the point' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 'WORDS'; point = 'PT' })
        $r[0].quote | Should -BeExactly 'WORDS'
        $r[0].payload.quote | Should -BeExactly 'WORDS'
    }

    It 'casts a non-string, non-enumerable verbatim to its string form' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = 5; point = 'PT' })
        $r[0].quote | Should -BeExactly '5'
        $r[0].payload.quote | Should -BeExactly '5'
    }

    It 'joins two spans with one space for comparison and keeps them as an array in the payload' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @('One.', 'Two.'); point = 'PT' })
        $r[0].quote | Should -BeExactly 'One. Two.'
        ($r[0].payload.quote -is [array]) | Should -BeTrue
        $r[0].payload.quote | Should -Be @('One.', 'Two.')
    }

    It 'keeps three spans in order' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @('A', 'B', 'C') })
        $r[0].quote | Should -BeExactly 'A B C'
        $r[0].payload.quote | Should -Be @('A', 'B', 'C')
    }

    It 'stores a one-string-span array as that string' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @('ONLY'); point = 'PT' })
        $r[0].quote | Should -BeExactly 'ONLY'
        ($r[0].payload.quote -is [string]) | Should -BeTrue
        $r[0].payload.quote | Should -BeExactly 'ONLY'
    }

    It 'drops non-string spans from the payload and the comparison' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @('X', 7, 'Y') })
        $r[0].quote | Should -BeExactly 'X Y'
        $r[0].payload.quote | Should -Be @('X', 'Y')
    }

    It 'keeps a single string span next to non-string spans as a string' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @(7, 'LONE', 8) })
        $r[0].quote | Should -BeExactly 'LONE'
        ($r[0].payload.quote -is [string]) | Should -BeTrue
    }

    It 'gives an empty quote for an array verbatim with no string spans and falls back to the point' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @(1, 2); point = 'PT' })
        $r[0].quote | Should -BeExactly 'PT'
        $r[0].payload.quote | Should -BeExactly ''
    }

    It 'gives an empty quote and the point for an empty verbatim array' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @(); point = 'PT' })
        $r[0].quote | Should -BeExactly 'PT'
        $r[0].payload.quote | Should -BeExactly ''
    }

    It 'compares only the non-blank spans but keeps every string span in the payload' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @('A', '  ', 'B') })
        $r[0].quote | Should -BeExactly 'A B'
        $r[0].payload.quote | Should -Be @('A', '  ', 'B')
    }

    It 'falls back to the point when every span is blank' {
        $r = script:OneKp ([pscustomobject]@{ taxonomy_node_id = 'n-1'; verbatim = @(' ', ''); point = 'PT' })
        $r[0].quote | Should -BeExactly 'PT'
    }
}
