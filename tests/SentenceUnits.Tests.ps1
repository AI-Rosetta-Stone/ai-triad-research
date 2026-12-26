# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

Describe 'Numbered sentences (t/3437)' -Tag 'unit', 'topic' {
    BeforeAll {
        Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
        function script:Get-Units([string]$Text) { InModuleScope AITriad -Parameters @{ T = $Text } { param($T) Get-SentenceUnit -Text $T } }

        # A hard-wrapped report with what PDF conversion leaves behind: a contents line, footnotes, a running header,
        # a page number, a sentence split across the page, and a table that lost its pipes.
        $script:Report = @'
Contents
Introduction ................................................................ 1

The Toll Question
Tolls raise money for roads, but collecting them costs far more than a fuel tax does in most
states, according to the department.1 See P.L. 105-178 and Smith v. Jones for the legal basis of
the charge. Drivers paid $2.35 million per mile in 2014.2 Revenue has grown since then, and the

1 Federal Highway Administration, Toll Facilities in the United States, 1991.
2 Ibid., p. 4.

7

Department expects the growth to continue for another decade at about the same pace as before.

Table 1. Toll Collection Costs

Facility

New Hampshire Turnpike

11.2%

Source: annual reports of the agencies named above, for the years shown in each report, page 2.

Rural Roads
Rural highways often do not have enough traffic to cover the cost of collecting tolls at all.
However, some urban roads do earn enough to pay for their own upkeep and improvement.
'@ -replace "`r", ''
    }

    It 'makes every piece an exact substring of the source' {
        $r = Get-Units $script:Report
        @($r.Units).Count | Should -BeGreaterThan 5
        foreach ($u in $r.Units) {
            $fromSource = @($u.Pieces | ForEach-Object { $script:Report.Substring($_.Start, $_.Length) }) -join ' '
            ($fromSource -replace '\s+', ' ') | Should -BeExactly $u.Text
        }
    }

    It 'keeps contents lines, footnotes, page headers and table cells out of the sentences' {
        $r = Get-Units $script:Report
        $all = @($r.Units.Text) -join ' | '
        foreach ($noise in 'Ibid', 'Federal Highway Administration, Toll Facilities', '\.{4}', 'Turnpike', 'Source:') {
            $all | Should -Not -Match $noise
        }
        $r.Tables | Should -Be 1
    }

    It 'does not split on abbreviations or decimals, and does split after a footnote number' {
        $texts = @((Get-Units $script:Report).Units.Text)
        $texts | Should -Contain 'See P.L. 105-178 and Smith v. Jones for the legal basis of the charge.'
        $texts | Should -Contain 'Drivers paid $2.35 million per mile in 2014.2'
    }

    It 'joins a sentence broken by a page into two pieces' {
        $u = @((Get-Units $script:Report).Units | Where-Object { $_.Text -like 'Revenue has grown*' })[0]
        $u.Text | Should -BeExactly 'Revenue has grown since then, and the Department expects the growth to continue for another decade at about the same pace as before.'
        @($u.Pieces).Count | Should -Be 2
        $u.Selectable | Should -BeTrue
    }

    It 'gives each sentence its section' {
        $u = @((Get-Units $script:Report).Units | Where-Object { $_.Text -like 'Rural highways*' })[0]
        $u.Section | Should -BeExactly 'Rural Roads'
    }

    It 'reads Markdown headings as a path and marks what cannot be quoted' {
        $r = Get-Units "# Effects`n`n## London`n`nIt fell. Traffic in the zone fell by about a fifth in the first year and stayed at that lower level for the two years that followed it`n"
        @($r.Units.Section) | Should -Be @('Effects > London', 'Effects > London')
        $r.Units[0].Reason | Should -Be 'a piece is too short to quote'
        $r.Units[1].Reason | Should -Be 'no end punctuation'
    }

    It 'adds the sentence a contrast or a pronoun ties to a chosen one' {
        $text = 'The scheme cut traffic in the centre. However, congestion returned to earlier levels within years. It was blamed on roadworks by the operator. Fares were not changed during the period. Critics, however, disputed the roadworks account.'
        $r = InModuleScope AITriad -Parameters @{ T = $text } { param($T)
            $units = (Get-SentenceUnit -Text $T).Units
            @{ One = Add-LinkedSentence -Units $units -Id 'S1'; Three = Add-LinkedSentence -Units $units -Id 'S3'; Four = Add-LinkedSentence -Units $units -Id 'S4' }
        }
        $r.One.Ids | Should -Be @('S1', 'S2')
        $r.One.Warned | Should -Be @('S5')
        $r.Three.Ids | Should -Be @('S2', 'S3')
        $r.Four.Ids | Should -Be @('S4', 'S5')
        $r.Four.Added | Should -Be @('S5')
    }

    It 'copies the lead-in of a chosen list item, and no lead-in for a list after a finished sentence' {
        $text = "The law requires that the public authority with jurisdiction over a toll facility must use toll revenues only for`n`n- debt service on the projects for which the tolls are authorized;`n- the costs of operating and maintaining the facility.`n`nThe report ends its list of uses there and moves on.`n`n- A separate item that stands on its own in the report.`n"
        $r = InModuleScope AITriad -Parameters @{ T = $text } { param($T)
            $units = (Get-SentenceUnit -Text $T).Units
            @{ Second = Add-LinkedSentence -Units $units -Id 'S3'; Alone = Add-LinkedSentence -Units $units -Id 'S5' }
        }
        $r.Second.Ids | Should -Be @('S1', 'S2', 'S3')
        $r.Alone.Ids | Should -Be @('S5')
    }

    It 'numbers nothing in the header an import writes on top of a saved document' {
        $text = InModuleScope AITriad { Add-SnapshotHeader -Markdown 'The charge cut traffic in the central zone during its first year.' -Title 'A Study' -SourceUrl 'https://example.org/a-long-address/study.pdf' -SourceType 'pdf' -CapturedAt '2026-12-01' }
        @((Get-Units $text).Units.Text) | Should -Be @('The charge cut traffic in the central zone during its first year.')
    }
}
