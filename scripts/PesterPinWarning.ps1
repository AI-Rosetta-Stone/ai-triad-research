# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

# t/859 follow-up (Quality p/43#186, #188): when `Import-Module Pester -RequiredVersion <pin>` fails,
# Verify-Config.ps1 used to say the pin "is not installed" for every cause. The common other cause is a
# different Pester that is already loaded in this process: Pester ships a .NET assembly, and a second
# version can't load next to it (assembly conflict). Reinstalling would not help there; a fresh pwsh would.
# Pure: the caller gathers the facts, so the message is testable without loading any Pester.

function Get-PesterPinImportWarning {
    [CmdletBinding()]
    [OutputType([string])]
    param(
        [Parameter(Mandatory)][string]$Pin,
        # Versions of Pester loaded in this process (Get-Module Pester).
        [AllowEmptyCollection()][string[]]$LoadedVersions = @(),
        # Versions of Pester on PSModulePath (Get-Module Pester -ListAvailable).
        [AllowEmptyCollection()][string[]]$InstalledVersions = @(),
        [string]$ErrorMessage = ''
    )

    $detail = if ($ErrorMessage) { " ($ErrorMessage)" } else { '' }
    $otherLoaded = @($LoadedVersions | Where-Object { $_ -and $_ -ne $Pin })
    $pinInstalled = @($InstalledVersions | Where-Object { $_ -eq $Pin }).Count -gt 0

    if ($pinInstalled -and $otherLoaded.Count -gt 0) {
        return ("verify:config: Pester $Pin (the ci.yml pin) is installed but could not load, because Pester " +
            "$($otherLoaded -join ', ') is already loaded in this process and its assembly conflicts$detail. " +
            "Running with the loaded Pester, which may report false failures on 6.x (t/859). " +
            "Fix: run verify:config in a fresh pwsh (npm run verify:config starts one), not in a session that has already imported Pester.")
    }
    if ($pinInstalled) {
        return ("verify:config: Pester $Pin (the ci.yml pin) is installed but failed to import$detail. " +
            "Running with the Pester that autoloads, which may report false failures on 6.x (t/859). " +
            "Fix: read the error above; try Import-Module Pester -RequiredVersion $Pin in a fresh pwsh.")
    }
    return ("verify:config: Pester $Pin (the ci.yml pin) is not installed$detail. " +
        "Running with the Pester that autoloads, which may report false failures on 6.x (t/859). " +
        "Fix: Install-Module Pester -RequiredVersion $Pin -Scope CurrentUser")
}
