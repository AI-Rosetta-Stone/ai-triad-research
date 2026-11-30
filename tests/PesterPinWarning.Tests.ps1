# Copyright (c) 2026 Jeffrey Snover. All rights reserved.
# Licensed under the MIT License. See LICENSE file in the project root.

#Requires -Module Pester

# t/859 follow-up (Quality p/43#186, #188): Verify-Config's WARN must not say "not installed" when the pin
# is installed and the real cause is another Pester already loaded in the process.

BeforeAll {
    # The function lives inside Verify-Config.ps1 (a required-check script; a separate dot-sourced file would need
    # its own gate-file-change classification, t/543). Running that script runs every gate, so parse it and
    # define only this function.
    $scriptPath = Join-Path $PSScriptRoot '..' 'scripts' 'Verify-Config.ps1'
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$null, [ref]$null)
    $fnAst = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-PesterPinImportWarning' }, $true)
    if (-not $fnAst) { throw "Get-PesterPinImportWarning not found in $scriptPath" }
    . ([scriptblock]::Create($fnAst.Extent.Text))
}

Describe 'Get-PesterPinImportWarning' {
    It 'names the loaded version and the fresh-pwsh fix when the pin is installed but another Pester is loaded' {
        $m = Get-PesterPinImportWarning -Pin '5.7.1' -LoadedVersions @('6.2.0') -InstalledVersions @('6.2.0', '5.7.1') -ErrorMessage 'Assembly with same name is already loaded'
        $m | Should -Match 'is installed but could not load'
        $m | Should -Match 'Pester 6\.2\.0 is already loaded'
        $m | Should -Match 'fresh pwsh'
        $m | Should -Match 'Assembly with same name is already loaded'
        $m | Should -Not -Match 'not installed'
        $m | Should -Not -Match 'Install-Module'
    }

    It 'says not installed, with the Install-Module fix, when the pin is not on PSModulePath' {
        $m = Get-PesterPinImportWarning -Pin '5.7.1' -LoadedVersions @('6.2.0') -InstalledVersions @('6.2.0') -ErrorMessage 'not found'
        $m | Should -Match 'is not installed'
        $m | Should -Match 'Install-Module Pester -RequiredVersion 5\.7\.1'
    }

    It 'says not installed when nothing is installed or loaded' {
        Get-PesterPinImportWarning -Pin '5.7.1' | Should -Match 'is not installed'
    }

    It 'does not blame a loaded Pester that is the pin itself' {
        $m = Get-PesterPinImportWarning -Pin '5.7.1' -LoadedVersions @('5.7.1') -InstalledVersions @('5.7.1') -ErrorMessage 'boom'
        $m | Should -Match 'is installed but failed to import \(boom\)'
        $m | Should -Not -Match 'already loaded'
        $m | Should -Not -Match 'not installed'
    }
}
