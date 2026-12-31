# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/3923: every request that carries a document's text marks it as data. Dot-sourced by AITriad and by AIEnrich.psm1
# (metadata extraction), so it uses nothing from either.

function Format-AITDocumentData {
    # The rule, then the text between start and end marks. The text can't write the end mark, so it can't close the block.
    [CmdletBinding()]
    [OutputType([string])]
    param([Parameter(Mandatory)][AllowEmptyString()][AllowNull()][string]$Text)
    $Rule = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '..' 'Prompts' 'document-data-rule.prompt')).Trim()
    $Safe = ([string]$Text) -replace '<(\s*)/(\s*)document-data', '<\/document-data'
    "$Rule`n<document-data>`n$Safe`n</document-data>"
}
