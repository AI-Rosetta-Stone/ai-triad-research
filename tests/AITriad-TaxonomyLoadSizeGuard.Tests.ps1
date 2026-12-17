# Tag: taxonomy (t/1714)
# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

<#
.SYNOPSIS
    The POV-load loop in AITriad.psm1 must not size-guard entity_embeddings.json (t/1714).
.DESCRIPTION
    The loop skips any taxonomy/*.json over 10 MB as "likely corrupted" unless the file is
    excluded first. entity_embeddings.json (underscore) is legitimately large (about 10 MB
    and growing with every approved entity) and is never a POV file, so it must be excluded
    before the size check, as embeddings-*.json / *-embeddings.json already are (t/1645).
    A stray non-POV file of the same size must still be warned about, so the guard keeps
    working. Each case runs in a child pwsh so the import-time loop sees a temp data root.
#>

BeforeAll {
    $script:Psm1 = (Resolve-Path (Join-Path $PSScriptRoot '..' 'scripts' 'AITriad' 'AITriad.psm1')).Path
    $script:Root = Join-Path ([System.IO.Path]::GetTempPath()) "taxload-t1714-$(Get-Random)"
    $script:Tax  = Join-Path $script:Root 'taxonomy/Origin'
    New-Item -ItemType Directory -Path $script:Tax -Force | Out-Null
    $pad = 'a' * (11MB)
    foreach ($n in 'entity_embeddings.json', 'source_index.json', 'zz-stray-large.json') {
        [System.IO.File]::WriteAllText((Join-Path $script:Tax $n), ('{"vectors":{},"pad":"' + $pad + '"}'))
    }
    $cmd = "`$env:AI_TRIAD_DATA_ROOT = '$($script:Root.Replace("'", "''"))'; " +
           "Import-Module '$($script:Psm1.Replace("'", "''"))' -Force 3>&1 | ForEach-Object { `"`$_`" }"
    $script:Warnings = @(& pwsh -NoProfile -Command $cmd 2>&1 | ForEach-Object { "$_" })
}

AfterAll {
    if ($script:Root -and (Test-Path $script:Root)) { Remove-Item $script:Root -Recurse -Force -ErrorAction SilentlyContinue }
}

Describe 'AITriad taxonomy load: size guard (t/1714)' {
    It 'does not warn about entity_embeddings.json being over 10 MB' {
        ($script:Warnings -join "`n") | Should -Not -Match 'skipping entity_embeddings\.json'
    }
    It 'does not warn about source_index.json being over 10 MB (t/2483)' {
        ($script:Warnings -join "`n") | Should -Not -Match 'skipping source_index\.json'
    }
    It 'still warns about a stray non-POV file over 10 MB (the guard is not removed)' {
        ($script:Warnings -join "`n") | Should -Match 'skipping zz-stray-large\.json'
    }
}
