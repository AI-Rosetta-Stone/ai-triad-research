# Tag: unit (t/1973 slice 26)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The camp display facts of the active topic (Color, ShortLabel, Glyph, PersonaPath, Label) and the console colour made from the manifest hex (t/1973 slice 26, PA t/1973#47 item 1).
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

Describe 'camp facts from the manifest (t/1973 slice 26)' -Tag 'unit' {
    It 'the built-in AI pack carries color, shortLabel, glyph and persona for each camp' {
        InModuleScope AITriad {
            $f = Get-TopicCampFact -Key 'skeptic'
            $f.Color | Should -BeExactly '#ca8a04'
            $f.ShortLabel | Should -BeExactly 'Skp'
            $f.Glyph | Should -BeExactly 'question'
            $f.PersonaPath | Should -BeExactly 'personas/skeptic.soul.json'
            $f.TaxonomyFile | Should -BeExactly 'skeptic.json'
            Get-TopicCampFact -Key 'situations' | Should -BeNullOrEmpty
            Get-TopicCampFact -Key 'nope' | Should -BeNullOrEmpty
        }
    }
    It 'the graph labels Export-TaxonomyToGraph used as literals equal the manifest labels (compared first, as the PA asked)' {
        InModuleScope AITriad {
            (Get-TopicCampFact -Key 'accelerationist').Label | Should -BeExactly 'Accelerationist'
            (Get-TopicCampFact -Key 'safetyist').Label | Should -BeExactly 'Safetyist'
            (Get-TopicCampFact -Key 'skeptic').Label | Should -BeExactly 'Skeptic'
        }
    }
    It 'Get-TopicCampAnsi: the manifest hex through $PSStyle.Foreground.FromRgb, magenta for situations, grey for anything else' {
        InModuleScope AITriad {
            Get-TopicCampAnsi -Key 'accelerationist' | Should -BeExactly $PSStyle.Foreground.FromRgb(0x16, 0xa3, 0x4a)
            Get-TopicCampAnsi -Key 'safetyist' | Should -BeExactly $PSStyle.Foreground.FromRgb(0xdc, 0x26, 0x26)
            Get-TopicCampAnsi -Key 'situations' | Should -BeExactly $PSStyle.Foreground.Magenta
            Get-TopicCampAnsi -Key 'nope' | Should -BeExactly $PSStyle.Foreground.BrightBlack
            Get-TopicCampAnsi -Key '' | Should -BeExactly $PSStyle.Foreground.BrightBlack
        }
    }
    It 'Get-CypherLabelSuffix quotes a label in backticks and doubles a backtick inside it (Export-TaxonomyToGraph; Quality t/1973 slice 26)' {
        InModuleScope AITriad {
            $bt = [string][char]96
            Get-CypherLabelSuffix -Label 'Accelerationist' | Should -BeExactly (':' + $bt + 'Accelerationist' + $bt)
            Get-CypherLabelSuffix -Label 'Red Camp' | Should -BeExactly (':' + $bt + 'Red Camp' + $bt)
            Get-CypherLabelSuffix -Label ('a' + $bt + 'b}') | Should -BeExactly (':' + $bt + 'a' + $bt + $bt + 'b}' + $bt)
            Get-CypherLabelSuffix -Label ($bt + $bt) | Should -BeExactly (':' + $bt + $bt + $bt + $bt + $bt + $bt)
        }
    }
    It 'a renamed topic: its camps and colours are used, the old key is grey, a malformed colour is grey' {
        Mock Get-TopicNodePrefixMap -ModuleName AITriad {
            @{ PovByGlob = [ordered]@{}; PrefixByPov = @{}; CampKeys = @('red', 'blue'); CampPrefixes = @('rd', 'bl')
               Camps = @([pscustomobject]@{ Key = 'red'; Prefix = 'rd'; Label = 'Red Camp'; ShortLabel = 'Rd'; Color = '#ff0000'; Glyph = 'g'; PersonaPath = 'p/red.json'; TaxonomyFile = 'red.json' },
                         [pscustomobject]@{ Key = 'blue'; Prefix = 'bl'; Label = 'Blue'; ShortLabel = 'Bl'; Color = 'blue'; Glyph = ''; PersonaPath = ''; TaxonomyFile = 'blue.json' }) }
        }
        InModuleScope AITriad {
            Get-TopicCampAnsi -Key 'red' | Should -BeExactly $PSStyle.Foreground.FromRgb(255, 0, 0)
            Get-TopicCampAnsi -Key 'blue' | Should -BeExactly $PSStyle.Foreground.BrightBlack -Because 'not a #rrggbb value'
            Get-TopicCampAnsi -Key 'skeptic' | Should -BeExactly $PSStyle.Foreground.BrightBlack
            (Get-TopicCampFact -Key 'red').Label | Should -BeExactly 'Red Camp'
        }
    }
}

Describe 'Camp-coloured console lines (t/2424)' {
    BeforeEach {
        Mock Get-TopicNodePrefixMap -ModuleName AITriad {
            @{ PovByGlob = [ordered]@{}; PrefixByPov = @{}; CampKeys = @('red'); CampPrefixes = @('rd')
               Camps = @([pscustomobject]@{ Key = 'red'; Prefix = 'rd'; Label = 'Red Camp'; ShortLabel = 'Rd'; Color = '#ff0000'; Glyph = 'g'; PersonaPath = 'p/red.json'; TaxonomyFile = 'red.json' }) }
        }
    }
    It 'Format-TopicCampText: a camp key gets its manifest colour and ends in the reset' {
        InModuleScope AITriad {
            $line = Format-TopicCampText -Key 'red' -Text '  [round] red: hello'
            $line | Should -BeExactly ($PSStyle.Foreground.FromRgb(255, 0, 0) + '  [round] red: hello' + $PSStyle.Reset)
        }
    }
    It 'Format-TopicCampText: a key that is no camp is dark grey and ends in the reset' {
        InModuleScope AITriad {
            $line = Format-TopicCampText -Key 'moderator' -Text '  [round] moderator: hi'
            $line | Should -BeExactly ($PSStyle.Foreground.BrightBlack + '  [round] moderator: hi' + $PSStyle.Reset)
        }
    }
    It 'Write-FscMemberLine: a member of a camp is in the camp colour, one with no pov is white, each ending in the reset' {
        $script:Heads = [System.Collections.Generic.List[string]]::new()
        Mock Write-Host -ModuleName AITriad { if ($PesterBoundParameters.ContainsKey('NoNewline')) { $script:Heads.Add([string]$Object) } }
        $members = @([pscustomobject]@{ pov = 'red'; id = 'rd-1'; label = 'One' }, [pscustomobject]@{ pov = $null; id = 'x-2'; label = 'Two' })
        InModuleScope AITriad -Parameters @{ m = $members } { param($m) Write-FscMemberLine -Members $m }
        $script:Heads.Count | Should -Be 2
        $esc = [string][char]27
        $script:Heads[0] | Should -BeExactly ("$esc[38;2;255;0;0m      [red]$esc[0m")
        $script:Heads[1] | Should -BeExactly ("$esc[37m      []$esc[0m")
    }
}