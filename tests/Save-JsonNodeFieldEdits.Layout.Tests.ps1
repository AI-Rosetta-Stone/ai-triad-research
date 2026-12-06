# Tag: ingestion (t/1421)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    An absent-key insert keeps the file in the canonical one-key-per-line layout (t/1421). The old splice wrote `{ "k": v,` on the node's
    first line, which made canonical(parse(file)) != file in all three POV files after Invoke-VernacularBatch (t/1417), the t/4836 shape.
#>

BeforeAll {
    Import-Module (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1') -Force -WarningAction SilentlyContinue
    $script:Canonical = "{`n  `"nodes`": [`n    {`n      `"id`": `"acc-beliefs-001`",`n      `"description`": `"A d.`"`n    },`n    {`n      `"id`": `"acc-beliefs-002`",`n      `"description`": `"B d.`",`n      `"plain_description`": null`n    }`n  ]`n}`n"
}

Describe 'Save-JsonNodeFieldEdits: inserting an absent key' -Tag 'ingestion' {
    BeforeEach { $script:F = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')) 'taxonomy' 'Origin' 'skeptic.json'; New-Item -ItemType Directory -Force -Path (Split-Path $script:F -Parent) | Out-Null }
    It 'puts the new keys on their own lines at the node key indent' {
        [System.IO.File]::WriteAllText($script:F, $script:Canonical)
        Save-JsonNodeFieldEdits -Path $script:F -Edits @(@{ NodeId = 'acc-beliefs-001'; Field = 'plain_description'; Value = 'Plain A.' }, @{ NodeId = 'acc-beliefs-001'; Field = 'plain_description_version'; Value = 'v1' }) | Out-Null
        $t = [System.IO.File]::ReadAllText($script:F)
        $t | Should -Match '(?m)^      "plain_description_version": "v1",\n      "plain_description": "Plain A\.",\n      "id": "acc-beliefs-001",$'
        $t | Should -Not -Match '\{ "'
    }
    It 'leaves the file byte-equal to the canonical writer (scripts/json-canonical.mjs) after the inserts' -Skip:(-not (Get-Command node -ErrorAction SilentlyContinue)) {
        [System.IO.File]::WriteAllText($script:F, $script:Canonical)
        Save-JsonNodeFieldEdits -Path $script:F -Edits @(@{ NodeId = 'acc-beliefs-001'; Field = 'plain_description'; Value = 'Plain "A" — em dash.' }, @{ NodeId = 'acc-beliefs-001'; Field = 'plain_description_version'; Value = 'flash-lite:v1' }, @{ NodeId = 'acc-beliefs-002'; Field = 'plain_description'; Value = 'Plain B.' }) | Out-Null
        $out = Join-Path $TestDrive ([guid]::NewGuid().ToString('N')) 'taxonomy' 'Origin' 'skeptic.json'
        New-Item -ItemType Directory -Force -Path (Split-Path $out -Parent) | Out-Null
        & node (Join-Path $PSScriptRoot '..' 'scripts' 'json-canonical.mjs') --in $script:F --out $out
        $LASTEXITCODE | Should -Be 0
        [System.IO.File]::ReadAllBytes($script:F) | Should -Be ([System.IO.File]::ReadAllBytes($out))
    }
    It 'handles a CRLF input: the layout is right, and the write funnel stores LF' {
        [System.IO.File]::WriteAllText($script:F, $script:Canonical.Replace("`n", "`r`n"))
        Save-JsonNodeFieldEdits -Path $script:F -Edits @(@{ NodeId = 'acc-beliefs-001'; Field = 'plain_description'; Value = 'P' }) | Out-Null
        $t = [System.IO.File]::ReadAllText($script:F)
        $t | Should -Match ('      "plain_description": "P",' + "`n" + '      "id": "acc-beliefs-001",' + "`n")   # explicit LF: this file is CRLF on a checkout (.gitattributes *.ps1 eol=crlf)
        $t | Should -Not -Match "`r"
    }
    It 'falls back to the inline insert for a one-line object, as before' {
        [System.IO.File]::WriteAllText($script:F, '{"nodes":[{"id":"x-1","description":"d"}]}')
        Save-JsonNodeFieldEdits -Path $script:F -Edits @(@{ NodeId = 'x-1'; Field = 'plain_description'; Value = 'P' }) | Out-Null
        [System.IO.File]::ReadAllText($script:F) | Should -Be '{"nodes":[{ "plain_description": "P","id":"x-1","description":"d"}]}'
    }
}
