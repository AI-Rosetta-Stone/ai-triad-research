# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/2956: each scheduled wrapper writes a start-of-run marker to $env:LOCALAPPDATA\aitriad as soon as it is loaded or run, whatever -LogPath it is given, so a
# test that loads or runs one used to write into the REAL production logs. Dot-source this file in the root BeforeAll, call Enter-IsolatedLocalAppData FIRST,
# and Exit-IsolatedLocalAppData in the root AfterAll. Child processes inherit the variable. ScheduledTestIsolation.Tests.ps1 holds test files to this.

function Enter-IsolatedLocalAppData {
    $script:SavedLocalAppData = $env:LOCALAPPDATA
    $script:IsolatedLocalAppData = Join-Path ([IO.Path]::GetTempPath()) "isola-$([guid]::NewGuid().ToString('N').Substring(0, 12))"
    [void][IO.Directory]::CreateDirectory($script:IsolatedLocalAppData)
    $env:LOCALAPPDATA = $script:IsolatedLocalAppData
}

function Exit-IsolatedLocalAppData {
    $env:LOCALAPPDATA = $script:SavedLocalAppData   # $null removes the variable, as on a host that never had it
    if ($script:IsolatedLocalAppData -and (Test-Path -LiteralPath $script:IsolatedLocalAppData)) { Remove-Item -LiteralPath $script:IsolatedLocalAppData -Recurse -Force -ErrorAction SilentlyContinue }
}
