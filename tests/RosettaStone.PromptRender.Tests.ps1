# Tag: unit (t/2744)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    Expand-RSPromptTemplate against the shared render vectors (lib/topic/__fixtures__/prompt-render-cases.json), which its TypeScript twin also runs (t/2787).
#>

BeforeDiscovery {
    $Path = Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'prompt-render-cases.json'
    $script:Doc = Get-Content -Raw -LiteralPath $Path -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
    $script:Cases = @($script:Doc['cases'] | ForEach-Object { @{ Case = $_; Name = $_['name'] } })
}

BeforeAll {
    Remove-Module AITriad -Force -ErrorAction SilentlyContinue
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'RosettaStone' 'RosettaStone.psd1') -Force
    $script:Doc = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'lib' 'topic' '__fixtures__' 'prompt-render-cases.json') -Encoding UTF8 | ConvertFrom-Json -AsHashtable -NoEnumerate -Depth 50
}

Describe 'Expand-RSPromptTemplate against the shared vectors' -Tag 'unit' {
    It 'the vector file has cases' { $script:Doc['cases'].Count | Should -BeGreaterThan 20 }

    It '<Name>' -ForEach $script:Cases {
        $Ctx = $script:Doc['context']; $Reg = $script:Doc['registry']
        if ($Case.ContainsKey('context')) {
            # A case may override top-level context keys (t/2826): each key it names replaces the shared one.
            $Ctx = @{} + $script:Doc['context']
            foreach ($K in $Case['context'].Keys) { $Ctx[$K] = $Case['context'][$K] }
        }
        $Rep = if ($Case.ContainsKey('replacements')) { $Case['replacements'] } else { @{} }
        $Args2 = @{ Text = $Case['template']; Context = $Ctx; Registry = $Reg; Replacements = $Rep }
        if ($Case.ContainsKey('errorCode')) {
            $Err = InModuleScope RosettaStone -Parameters @{ A = $Args2 } { param($A) try { Expand-RSPromptTemplate @A -WarningAction SilentlyContinue; $null } catch { $_.Exception.Data['TemplateCode'] } }
            $Err | Should -Be $Case['errorCode']
        } else {
            $R = InModuleScope RosettaStone -Parameters @{ A = $Args2 } { param($A)
                $W = $null
                $T = Expand-RSPromptTemplate @A -WarningVariable W -WarningAction SilentlyContinue
                @{ Text = $T; Warnings = @($W).Count }
            }
            $R['Text'] | Should -BeExactly $Case['expected']
            if ($Case.ContainsKey('warnings')) { $R['Warnings'] | Should -Be $Case['warnings'] }
        }
    }
}

Describe 'Expand-RSPromptTemplate refuses the reserved character U+E000 (t/2826)' -Tag 'unit' {
    It '<Where> that contains it is refused with template_reserved_character' -ForEach @(
        @{ Where = 'a topic name'; Patch = { param($C, $E) $C['name'] = "n$E" } }
        @{ Where = 'a camp description'; Patch = { param($C, $E) $C['camps'][0]['description'] = "d$E" } }
        @{ Where = 'a nested wording value'; Patch = { param($C, $E) $C['wording'] = @{ voice = @{ solar = @('a', "b$E") } } } }
    ) {
        $Ctx = @{ name = 'X'; domainPhrase = 'x'; camps = @(@{ key = 'solar'; label = 'Solar'; prefix = 'sol'; description = 'd' }) }
        & $Patch $Ctx ([string][char]0xE000)
        $Code = InModuleScope RosettaStone -Parameters @{ C = $Ctx } { param($C) try { Expand-RSPromptTemplate -Text 'plain' -Context $C; $null } catch { $_.Exception.Data['TemplateCode'] } }
        $Code | Should -Be 'template_reserved_character'
    }
    It 'a template that contains it is refused with template_reserved_character' {
        $Code = InModuleScope RosettaStone { try { Expand-RSPromptTemplate -Text ("a $([char]0xE000) b") -Context @{ name = 'X'; domainPhrase = 'x'; camps = @() }; $null } catch { $_.Exception.Data['TemplateCode'] } }
        $Code | Should -Be 'template_reserved_character'
    }
    It 'a caller value that contains it is refused with template_reserved_character' {
        $Code = InModuleScope RosettaStone { try { Expand-RSPromptTemplate -Text 'a {{V}} b' -Context @{ name = 'X'; domainPhrase = 'x'; camps = @() } -Replacements @{ V = "v$([char]0xE000)" }; $null } catch { $_.Exception.Data['TemplateCode'] } }
        $Code | Should -Be 'template_reserved_character'
    }
}

Describe 'Expand-RSPromptTemplate names a context with no camps (t/2826 review)' -Tag 'unit' {
    It 'refuses with a message that names camps, not a null-index error' {
        InModuleScope RosettaStone {
            { Expand-RSPromptTemplate -Text 'plain' -Context @{ name = 'X'; domainPhrase = 'x' } } | Should -Throw -ExpectedMessage "*no 'camps'*"
        }
    }
}
